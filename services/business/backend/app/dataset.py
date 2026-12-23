"""The active dataset, held ONCE in memory, already compressed, for every user.

The stored dataset is ~260 MB of JSON (237k rows). Fetching it from the shared database takes a minute
or more, and compressing it several seconds, so it is done once per upload (or at startup) and every
page load after that is served straight from memory: brotli for browsers (smallest), gzip otherwise,
plain JSON decompressed on the fly for anything that accepts neither.

Memory: the rows are never turned into Python objects here. Loading streams the array's elements out
of PostgreSQL in batches (json_array_elements over a server-side cursor) straight into the two
compressors; an upload streams the request body the same way (routers/data.py). What stays in memory
is only the compressed bytes (tens of MB).
"""
import logging
import threading
import time
import zlib
from typing import Iterator, Optional

import brotli

from app import db

log = logging.getLogger("uvicorn.error")

BROTLI_QUALITY = 5
GZIP_LEVEL = 6
BATCH = 2000
_SESSION_TTL = 5.0  # seconds a lookup of the active upload is reused


class Packer:
    """Feeds the same bytes to a brotli and a gzip compressor at once."""

    def __init__(self) -> None:
        self._br = brotli.Compressor(quality=BROTLI_QUALITY)
        self._gz = zlib.compressobj(GZIP_LEVEL, zlib.DEFLATED, 31)
        self._br_out: list[bytes] = []
        self._gz_out: list[bytes] = []
        self.size = 0

    def feed(self, data: bytes) -> None:
        if not data:
            return
        self.size += len(data)
        out = self._br.process(data)
        if out:
            self._br_out.append(out)
        out = self._gz.compress(data)
        if out:
            self._gz_out.append(out)

    def finish(self) -> tuple[bytes, bytes, int]:
        self._br_out.append(self._br.finish())
        self._gz_out.append(self._gz.flush())
        br, gz = b"".join(self._br_out), b"".join(self._gz_out)
        self._br_out, self._gz_out = [], []
        return br, gz, self.size


_empty = Packer()
_empty.feed(b"[]")
EMPTY_BR, EMPTY_GZ, _ = _empty.finish()


class _Cache:
    def __init__(self) -> None:
        # (session_id, brotli bytes, gzip bytes, JSON length), replaced as one so a reader never sees a
        # mix of two uploads. None until the first load.
        self.snap: Optional[tuple] = None
        self.state = "loading"          # loading | ready | empty | error
        self.build_lock = threading.Lock()
        self.building = False
        self.session_lookup: tuple[float, Optional[tuple]] = (0.0, None)
        self.lookup_lock = threading.Lock()


cache = _Cache()


def cached_session_id() -> Optional[str]:
    snap = cache.snap
    return snap[0] if snap else None


# ── The active upload ────────────────────────────────────────────────────────
def active_session(fresh: bool = False) -> Optional[tuple]:
    """(id, file_name, row_count, uploaded_at) of the active upload, or None. Reused for a few seconds."""
    now = time.monotonic()
    with cache.lookup_lock:
        at, value = cache.session_lookup
        if not fresh and at and now - at < _SESSION_TTL:
            return value
    with db.conn() as c:
        row = c.execute(
            f"SELECT id, file_name, row_count, uploaded_at FROM {db.S}.upload_sessions "
            "WHERE is_active ORDER BY uploaded_at DESC LIMIT 1").fetchone()
    with cache.lookup_lock:
        cache.session_lookup = (time.monotonic(), row)
    return row


def forget_session_lookup() -> None:
    with cache.lookup_lock:
        cache.session_lookup = (0.0, None)


# ── Building the cache ───────────────────────────────────────────────────────
def _load_from_db(session_id: str) -> tuple[bytes, bytes, int]:
    packer = Packer()
    with db.long_conn() as c:
        has = c.execute(f"SELECT 1 FROM {db.S}.upload_data WHERE session_id = %s", (session_id,)).fetchone()
        if not has:
            c.rollback()
            packer.feed(b"[]")
            return packer.finish()
        packer.feed(b"[")
        first = True
        with c.cursor(name="business_rows") as cur:
            cur.itersize = BATCH
            cur.execute(
                f"SELECT value::text FROM json_array_elements("
                f"(SELECT rows_json FROM {db.S}.upload_data WHERE session_id = %s))", (session_id,))
            while True:
                batch = cur.fetchmany(BATCH)
                if not batch:
                    break
                text = ",".join(r[0] for r in batch).encode("utf-8")
                packer.feed(text if first else b"," + text)
                first = False
        c.rollback()
        packer.feed(b"]")
    return packer.finish()


def ensure(session_id: Optional[str]) -> None:
    """Makes the cache hold `session_id`'s rows (None = no active upload). Blocking; one build at a time,
    and a caller arriving during a build waits for it rather than starting a second download."""
    if session_id is None:
        cache.snap, cache.state = (None, EMPTY_BR, EMPTY_GZ, 2), "empty"
        return
    if cached_session_id() == session_id:
        return
    with cache.build_lock:
        if cached_session_id() == session_id:
            return
        cache.building = True
        if cached_session_id() is None:
            cache.state = "loading"
        started = time.monotonic()
        try:
            br, gz, size = _load_from_db(session_id)
        except Exception:
            if cached_session_id() is None:
                cache.state = "error"
            log.exception("Loading the dataset failed")
            raise
        finally:
            cache.building = False
        cache.snap, cache.state = (session_id, br, gz, size), "ready"
        log.info("Dataset %s cached: %.0f MB of JSON -> %.1f MB brotli / %.1f MB gzip in %.1fs",
                 session_id[:8], size / 1e6, len(br) / 1e6, len(gz) / 1e6, time.monotonic() - started)


def install(session_id: str, br: bytes, gz: bytes, size: int) -> None:
    """Swaps in an upload's rows, compressed while it streamed in (called after its commit)."""
    with cache.build_lock:
        cache.snap, cache.state = (session_id, br, gz, size), "ready"
    forget_session_lookup()


def current() -> tuple:
    """Makes the cache match the active upload (waiting for a build if needed) and returns its snapshot
    (session_id, br, gz, size)."""
    row = active_session()
    ensure(row[0] if row else None)
    return cache.snap


def refresh_in_background() -> None:
    """Starts a build for the active upload if it isn't cached (startup, or another app uploaded)."""
    def run():
        try:
            row = active_session(fresh=True)
            ensure(row[0] if row else None)
        except Exception:
            pass  # logged in ensure(); the next request tries again

    if cache.building:
        return
    try:
        row = active_session()
    except Exception:
        threading.Thread(target=run, name="dataset-load", daemon=True).start()
        return
    if row is None:
        ensure(None)
    elif cached_session_id() != row[0]:
        threading.Thread(target=run, name="dataset-load", daemon=True).start()


def iter_plain(gz: bytes, chunk: int = 1 << 20) -> Iterator[bytes]:
    """The JSON decompressed bit by bit, for a client that accepts no compression."""
    d = zlib.decompressobj(31)
    for i in range(0, len(gz), 64 * 1024):
        out = d.decompress(gz[i:i + 64 * 1024])
        for j in range(0, len(out), chunk):
            yield out[j:j + chunk]
    tail = d.flush()
    if tail:
        yield tail


def rows_text() -> Optional[tuple[str, str]]:
    """(session_id, JSON text) of the active dataset — for the assistant only, which needs the rows."""
    sid, _br, gz, _size = current()
    if sid is None:
        return None
    return sid, zlib.decompress(gz, 31).decode("utf-8")
