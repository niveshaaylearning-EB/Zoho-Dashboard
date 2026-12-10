"""Where the Email tracker keeps its data.

Without DATABASE_URL: files in DATA_DIR (default ./data next to this code), exactly as before.

With DATABASE_URL (how the Niveshaay app runs this engine): everything that used to be a file under
DATA_DIR is kept in the shared PostgreSQL database instead, in schema DATABASE_SCHEMA, table `files`
(one row per whole-file write, plus one row per appended piece). Nothing is written to local disk.

  DATABASE_URL        postgresql://user:password@host:port/database
  DATABASE_SCHEMA     default hub_email_tracker (created if missing)
  DATABASE_CA_FILE    certificate list that verifies a remote server (default: the repo's
                      certs/aws-rds-global-bundle.pem). A remote server is always reached with
                      sslmode=verify-full; localhost needs no TLS.
  DATABASE_POOL_SIZE  most connections this engine opens at once (default 2; the server is shared)

DataPath stands in for pathlib.Path: it has the parts the tracker uses (/, read_text, write_text,
open, exists, glob, replace, ...), so the same code runs on a folder or on the database.

The mailbox sign-in (signin_cache.bin, the support mailbox's refresh token) is encrypted before it
is stored in the database: Fernet, with a key derived (HKDF-SHA256) from DASHBOARD_PASSWORD, the
engine secret the app passes. Changing that secret means signing in again (sorter.py --login --hub).
"""
from __future__ import annotations

import atexit
import base64
import fnmatch
import io
import logging
import os
import re
import threading
import urllib.parse
from pathlib import Path, PurePosixPath

HERE = Path(__file__).parent
DEFAULT_SCHEMA = "hub_email_tracker"
DEFAULT_CA_FILE = HERE.parent.parent / "certs" / "aws-rds-global-bundle.pem"
LOCAL_HOSTS = {"", "localhost", "127.0.0.1", "::1"}
SIGNIN_CACHE = "signin_cache.bin"
HUB_ENV_FILE = HERE.parent.parent / "apps" / "api" / ".env"

log = logging.getLogger("datastore")


# ---------- settings ----------

def db_mode() -> bool:
    """True when the data lives in the database (DATABASE_URL is set)."""
    return bool(os.environ.get("DATABASE_URL", "").strip())


class NotImported(RuntimeError):
    """The database holds no saved progress for this part of the engine (its data was never imported)."""


def check_may_start_fresh(what: str) -> None:
    """Called where the sorter or tracker would start from scratch (no saved progress at all). In database mode
    that almost always means the folder's data was never imported (or this is the wrong database), and starting
    over would lose the engine's place in the mailbox: the tracker would tag months of mail again (a Claude call
    per email) and the sorter would skip everything since its last checkpoint. Refuse unless START_FRESH=1 says
    it is deliberate."""
    if db_mode() and os.environ.get("START_FRESH", "").strip() != "1":
        raise NotImported(
            f"{what}: no saved progress in the database (schema {schema()}). If this engine's data was moved "
            "from a folder, run  python import_files_to_db.py --hub  first: starting over would lose its place in "
            "the mailbox (mail tagged again, or mail skipped). To start fresh on purpose, set START_FRESH=1 (in the app: EMAIL_TRACKER_ENV_START_FRESH=1).")


def schema() -> str:
    name = (os.environ.get("DATABASE_SCHEMA") or DEFAULT_SCHEMA).strip()
    if not re.fullmatch(r"[a-z_][a-z0-9_]{0,62}", name):
        raise RuntimeError(f"DATABASE_SCHEMA must be a plain lower-case name, not {name!r}")
    return name


def data_root():
    """DATA_DIR: the database (DATABASE_URL set) or a folder (default ./data next to this code)."""
    if db_mode():
        return DataPath("")
    return Path(os.environ.get("DATA_DIR", HERE / "data"))


def tracker_root(default=None):
    """TRACKER_DATA, the tracker's record and dashboard files: 'tracker' in the database, otherwise the
    TRACKER_DATA folder (default: `default`, or DATA_DIR/tracker)."""
    if db_mode():
        return DataPath("tracker")
    if "TRACKER_DATA" in os.environ:
        return Path(os.environ["TRACKER_DATA"])
    return Path(default) if default is not None else data_root() / "tracker"


def read_env_file(path) -> dict:
    out = {}
    for line in Path(path).read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            key, value = line.split("=", 1)
            out[key.strip()] = value.strip().strip('"').strip("'")
    return out


def apply_hub_settings():
    """For commands run by hand (sorter.py --login, the import) where the Niveshaay app runs this engine:
    use the settings the app gives the engine. On the server they are in the environment
    (EMAIL_TRACKER_ENV_*, DATABASE_URL, EMAIL_TRACKER_SECRET); on the PC in apps/api/.env.
    Values already set are kept, except DATABASE_SCHEMA: in the app's own environment that is the app's."""
    prefix = "EMAIL_TRACKER_ENV_"
    for key, value in list(os.environ.items()):
        if key.startswith(prefix):
            os.environ.setdefault(key[len(prefix):], value)
    hub = read_env_file(HUB_ENV_FILE) if HUB_ENV_FILE.is_file() else {}
    for key in ("DATABASE_URL", "DATABASE_CA_FILE", "EMAIL_TRACKER_SECRET", "EMAIL_TRACKER_DATA_DIR"):
        if not os.environ.get(key) and hub.get(key):
            os.environ[key] = hub[key]
    if os.environ.get("EMAIL_TRACKER_SECRET"):
        # The engine's DASHBOARD_PASSWORD is the app's EMAIL_TRACKER_SECRET: same key for the sign-in
        os.environ["DASHBOARD_PASSWORD"] = os.environ["EMAIL_TRACKER_SECRET"]
    os.environ["DATABASE_SCHEMA"] = os.environ.get(prefix + "DATABASE_SCHEMA") or DEFAULT_SCHEMA
    if not db_mode() and os.environ.get("EMAIL_TRACKER_DATA_DIR"):
        os.environ["DATA_DIR"] = os.environ["EMAIL_TRACKER_DATA_DIR"]


# ---------- connection ----------

_pool = None
_pool_lock = threading.Lock()


def connect_args():
    """(conninfo, keyword arguments) for psycopg. A remote server must prove who it is (verify-full)."""
    url = os.environ["DATABASE_URL"].strip()
    url = re.sub(r"^postgres(?:ql)?(?:\+\w+)?://", "postgresql://", url)
    host = (urllib.parse.urlsplit(url).hostname or "").lower()
    kwargs = {"connect_timeout": 10, "application_name": "email-tracker"}
    if host not in LOCAL_HOSTS and not host.startswith("/"):
        ca = os.environ.get("DATABASE_CA_FILE") or str(DEFAULT_CA_FILE)
        if not Path(ca).is_file():
            raise RuntimeError(f"DATABASE_CA_FILE {ca} not found: it is needed to verify the database server")
        kwargs.update(sslmode="verify-full", sslrootcert=ca)
    return url, kwargs


def _pool_or_open():
    global _pool
    if _pool is None:
        with _pool_lock:
            if _pool is None:
                from psycopg_pool import ConnectionPool

                url, kwargs = connect_args()
                size = max(1, int(os.environ.get("DATABASE_POOL_SIZE") or 2))
                pool = ConnectionPool(url, kwargs=kwargs, min_size=0, max_size=size, open=True, timeout=30,
                                      max_idle=120, max_lifetime=1800, check=ConnectionPool.check_connection,
                                      name="email-tracker")
                try:
                    _create_table(pool)
                except Exception:
                    pool.close()
                    raise
                atexit.register(close)
                _pool = pool
    return _pool


def close():
    """Close the database connections (scripts call this at the end; the engine never needs to)."""
    global _pool
    with _pool_lock:
        pool, _pool = _pool, None
    if pool is not None:
        pool.close()


def _table():
    from psycopg import sql
    return sql.Identifier(schema(), "files")


def _sql(text):
    from psycopg import sql
    return sql.SQL(text).format(t=_table())


def _create_table(pool):
    from psycopg import sql
    with pool.connection() as conn:
        if conn.execute("SELECT to_regclass(%s)", (f"{schema()}.files",)).fetchone()[0]:
            return
        if not conn.execute("SELECT 1 FROM pg_namespace WHERE nspname = %s", (schema(),)).fetchone():
            conn.execute(sql.SQL("CREATE SCHEMA IF NOT EXISTS {}").format(sql.Identifier(schema())))
        conn.execute(_sql("""CREATE TABLE IF NOT EXISTS {t} (
            id         bigserial   PRIMARY KEY,
            path       text        NOT NULL,
            content    bytea       NOT NULL,
            created_at timestamptz NOT NULL DEFAULT now())"""))
        conn.execute(sql.SQL("CREATE INDEX IF NOT EXISTS files_path_id ON {} (path, id)").format(_table()))
        conn.execute(_sql("COMMENT ON TABLE {t} IS 'Email tracker data: what used to be files in its DATA_DIR. "
                          "A file is the content of all rows with its path, in id order.'"))


def _lock(conn, rel):
    """Writers of the same file take turns (for this transaction)."""
    conn.execute("SELECT pg_advisory_xact_lock(hashtext(%s), hashtext(%s))", (schema(), rel))


# ---------- file operations (paths are relative to DATA_DIR, with /) ----------

def norm(rel) -> str:
    parts = [p for p in str(rel).replace("\\", "/").split("/") if p not in ("", ".")]
    if ".." in parts:
        raise ValueError(f"path outside the data folder: {rel!r}")
    return "/".join(parts)


def _like_under(rel) -> str:
    esc = rel.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return f"{esc}/%" if rel else "%"


def read_file(rel) -> bytes:
    with _pool_or_open().connection() as conn:
        rows = conn.execute(_sql("SELECT content FROM {t} WHERE path = %s ORDER BY id"), (rel,)).fetchall()
    if not rows:
        raise FileNotFoundError(f"{rel} (in the database)")
    return b"".join(bytes(r[0]) for r in rows)


def write_file(rel, data: bytes):
    """Replace the whole file, in one transaction (never half-written)."""
    with _pool_or_open().connection() as conn:
        _lock(conn, rel)
        conn.execute(_sql("DELETE FROM {t} WHERE path = %s"), (rel,))
        conn.execute(_sql("INSERT INTO {t} (path, content) VALUES (%s, %s)"), (rel, data))


def append_file(rel, data: bytes):
    """Add to the end of the file: one new row, the rest of the file is not touched."""
    with _pool_or_open().connection() as conn:
        _lock(conn, rel)
        if data:
            conn.execute(_sql("INSERT INTO {t} (path, content) VALUES (%s, %s)"), (rel, data))
        else:   # like open(..., "a") on disk: the file exists afterwards
            conn.execute(_sql("INSERT INTO {t} (path, content) SELECT %s, ''::bytea "
                              "WHERE NOT EXISTS (SELECT 1 FROM {t} WHERE path = %s)"), (rel, rel))


def write_files(items):
    """Replace several whole files in one transaction (the import). items: [(path, bytes), ...]"""
    if not items:
        return
    with _pool_or_open().connection() as conn:
        conn.execute(_sql("LOCK TABLE {t} IN SHARE ROW EXCLUSIVE MODE"))   # the engine's writes wait
        with conn.cursor() as cur:
            cur.execute(_sql("DELETE FROM {t} WHERE path = ANY(%s)"), ([rel for rel, _ in items],))
            cur.executemany(_sql("INSERT INTO {t} (path, content) VALUES (%s, %s)"), items)


def file_exists(rel) -> bool:
    with _pool_or_open().connection() as conn:
        return conn.execute(_sql("SELECT EXISTS (SELECT 1 FROM {t} WHERE path = %s)"), (rel,)).fetchone()[0]


def path_exists(rel) -> bool:
    """A file, or a folder that holds files."""
    with _pool_or_open().connection() as conn:
        return conn.execute(_sql("SELECT EXISTS (SELECT 1 FROM {t} WHERE path = %s OR path LIKE %s)"),
                            (rel, _like_under(rel))).fetchone()[0]


def paths_under(rel) -> list:
    """Every file below a folder ('' = all), sorted."""
    with _pool_or_open().connection() as conn:
        rows = conn.execute(_sql("SELECT DISTINCT path FROM {t} WHERE path LIKE %s ORDER BY path"),
                            (_like_under(rel),)).fetchall()
    return [r[0] for r in rows]


def delete_file(rel) -> bool:
    with _pool_or_open().connection() as conn:
        _lock(conn, rel)
        return conn.execute(_sql("DELETE FROM {t} WHERE path = %s"), (rel,)).rowcount > 0


def rename_file(src, dst):
    """Like Path.replace: dst is overwritten; src must exist."""
    with _pool_or_open().connection() as conn:
        for rel in sorted({src, dst}):
            _lock(conn, rel)
        if not conn.execute(_sql("SELECT EXISTS (SELECT 1 FROM {t} WHERE path = %s)"), (src,)).fetchone()[0]:
            raise FileNotFoundError(f"{src} (in the database)")
        if src != dst:
            conn.execute(_sql("DELETE FROM {t} WHERE path = %s"), (dst,))
            conn.execute(_sql("UPDATE {t} SET path = %s WHERE path = %s"), (dst, src))


def file_stats() -> dict:
    """path -> (rows, bytes, sha256 hex) for every file, without downloading any content."""
    with _pool_or_open().connection() as conn:
        rows = conn.execute(_sql("SELECT path, count(*), coalesce(sum(length(content)), 0), "
                                 "encode(sha256(string_agg(content, ''::bytea ORDER BY id)), 'hex') "
                                 "FROM {t} GROUP BY path")).fetchall()
    return {r[0]: (r[1], int(r[2]), r[3]) for r in rows}


_cache = {}


def read_file_cached(rel) -> bytes:
    """read_file, but a file that hasn't changed since the last read isn't downloaded again (for the
    dashboard's big JSON files). Every write or append adds rows with new ids, so (last id, rows)
    identifies the version."""
    with _pool_or_open().connection() as conn:
        version = tuple(conn.execute(_sql("SELECT max(id), count(*) FROM {t} WHERE path = %s"), (rel,)).fetchone())
    if not version[1]:
        raise FileNotFoundError(f"{rel} (in the database)")
    hit = _cache.get(rel)
    if hit and hit[0] == version:
        return hit[1]
    data = read_file(rel)
    _cache[rel] = (version, data)
    return data


# ---------- DataPath: a pathlib.Path stand-in for the database ----------

class DataPath:
    """A file or folder of DATA_DIR kept in the database. Folders exist through the files in them."""

    __slots__ = ("rel",)

    def __init__(self, rel=""):
        self.rel = norm(rel)

    def __truediv__(self, other):
        other = norm(other)
        return DataPath(f"{self.rel}/{other}" if self.rel and other else self.rel or other)

    def __str__(self):
        return f"database:{os.environ.get('DATABASE_SCHEMA') or DEFAULT_SCHEMA}/{self.rel}"

    def __repr__(self):
        return f"DataPath({self.rel!r})"

    def __eq__(self, other):
        return isinstance(other, DataPath) and other.rel == self.rel

    def __lt__(self, other):
        return self.rel < other.rel

    def __hash__(self):
        return hash(("DataPath", self.rel))

    @property
    def name(self):
        return PurePosixPath(self.rel).name if self.rel else ""

    @property
    def stem(self):
        return PurePosixPath(self.rel).stem if self.rel else ""

    @property
    def suffix(self):
        return PurePosixPath(self.rel).suffix if self.rel else ""

    @property
    def parent(self):
        return DataPath(self.rel.rsplit("/", 1)[0] if "/" in self.rel else "")

    def with_name(self, name):
        return DataPath(str(PurePosixPath(self.rel).with_name(name)))

    def with_suffix(self, suffix):
        return DataPath(str(PurePosixPath(self.rel).with_suffix(suffix)))

    # Folders need no creating, and access is the database's
    def mkdir(self, mode=0o777, parents=False, exist_ok=False):
        return None

    def chmod(self, mode):
        return None

    def exists(self):
        return path_exists(self.rel)

    def is_file(self):
        return bool(self.rel) and file_exists(self.rel)

    def is_dir(self):
        return not self.rel or any(True for _ in paths_under(self.rel))

    def iterdir(self):
        prefix = f"{self.rel}/" if self.rel else ""
        names = {p[len(prefix):].split("/", 1)[0] for p in paths_under(self.rel)}
        return [self / n for n in sorted(names)]

    def glob(self, pattern):
        """Files directly in this folder whose name matches (one level only, e.g. '*.jsonl')."""
        if "/" in pattern or "\\" in pattern or "**" in pattern:
            raise NotImplementedError("DataPath.glob looks in one folder only")
        prefix = f"{self.rel}/" if self.rel else ""
        return [DataPath(p) for p in paths_under(self.rel)
                if "/" not in p[len(prefix):] and fnmatch.fnmatchcase(p[len(prefix):], pattern)]

    def read_bytes(self):
        return read_file(self.rel)

    def read_text(self, encoding="utf-8", errors="strict"):
        # Like Path.read_text: \r\n and \r come back as \n
        return io.TextIOWrapper(io.BytesIO(self.read_bytes()), encoding=encoding or "utf-8", errors=errors,
                                newline=None).read()

    def write_bytes(self, data):
        data = bytes(data)
        write_file(self.rel, data)
        return len(data)

    def write_text(self, data, encoding="utf-8", errors="strict", newline=None):
        if not isinstance(data, str):
            raise TypeError(f"data must be str, not {type(data).__name__}")
        text = _translate_newlines(data, newline)
        write_file(self.rel, text.encode(encoding or "utf-8", errors or "strict"))
        return len(data)

    def open(self, mode="r", buffering=-1, encoding=None, errors=None, newline=None):
        kind, binary = mode.replace("b", "").replace("t", "").replace("+", ""), "b" in mode
        if "+" in mode or kind not in ("r", "w", "a", "x"):
            raise ValueError(f"DataPath.open does not support mode {mode!r}")
        if kind == "r":
            data = self.read_bytes()
            if binary:
                return io.BytesIO(data)
            return io.TextIOWrapper(io.BytesIO(data), encoding=encoding or "utf-8", errors=errors, newline=newline)
        if kind == "x" and self.is_file():
            raise FileExistsError(f"{self.rel} (in the database)")
        return _Writer(self, kind == "a", binary, encoding or "utf-8", errors or "strict", newline)

    def replace(self, target):
        target = target if isinstance(target, DataPath) else DataPath(target)
        rename_file(self.rel, target.rel)
        return target

    rename = replace

    def unlink(self, missing_ok=False):
        if not delete_file(self.rel) and not missing_ok:
            raise FileNotFoundError(f"{self.rel} (in the database)")


def _translate_newlines(text, newline):
    """What a text-mode file on disk does when writing: with newline=None, \\n becomes os.linesep (\\r\\n on
    Windows), so the stored bytes are the same as the files written before the move to the database;
    newline="" or "\\n" leaves the text as it is; any other value replaces \\n with it."""
    if newline is None:
        newline = os.linesep
    return text.replace("\n", newline) if newline not in ("", "\n") else text


class _Writer:
    """What DataPath.open('w'/'a') returns: keeps what is written and stores it when closed, as one
    whole-file write or one appended piece. If the with-block fails, nothing is stored."""

    def __init__(self, path, append, binary, encoding, errors, newline):
        self._path, self._append, self._binary = path, append, binary
        self._encoding, self._errors, self._newline = encoding, errors, newline
        self._parts = []
        self.closed = False

    def write(self, s):
        if self.closed:
            raise ValueError("I/O operation on closed file")
        if self._binary:
            self._parts.append(bytes(s))
            return len(s)
        if not isinstance(s, str):
            raise TypeError(f"write() argument must be str, not {type(s).__name__}")
        self._parts.append(_translate_newlines(s, self._newline))
        return len(s)

    def writelines(self, lines):
        for line in lines:
            self.write(line)

    def flush(self):
        pass

    def writable(self):
        return True

    def readable(self):
        return False

    def seekable(self):
        return False

    def close(self):
        if self.closed:
            return
        self.closed = True
        if self._binary:
            data = b"".join(self._parts)
        else:
            encoding = self._encoding
            # Appending to an existing file never repeats the byte-order mark (as on disk)
            if self._append and encoding.lower().replace("_", "-") == "utf-8-sig" and self._path.is_file():
                encoding = "utf-8"
            data = "".join(self._parts).encode(encoding, self._errors)
        self._parts = []
        (append_file if self._append else write_file)(self._path.rel, data)

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb):
        if exc_type is not None:
            self._parts, self.closed = [], True
            return False
        self.close()
        return False


# ---------- helpers used by the tracker ----------

def write_atomic(path, text, tmp=None, encoding="utf-8"):
    """Write a small whole file (a progress state) so a crash never leaves it half-written:
    one transaction in the database, or write-then-rename via `tmp` on disk."""
    if isinstance(path, DataPath):
        path.write_text(text, encoding=encoding)
        return
    tmp = tmp or path.with_name(path.name + ".tmp")
    tmp.write_text(text, encoding=encoding)
    tmp.replace(path)


def read_bytes_cached(path) -> bytes:
    return read_file_cached(path.rel) if isinstance(path, DataPath) else path.read_bytes()


def _fernet():
    secret = os.environ.get("DASHBOARD_PASSWORD", "")
    if not secret:
        return None
    from cryptography.fernet import Fernet
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.kdf.hkdf import HKDF

    key = HKDF(algorithm=hashes.SHA256(), length=32, salt=b"niveshaay-email-tracker",
               info=b"mailbox sign-in cache v1").derive(secret.encode("utf-8"))
    return Fernet(base64.urlsafe_b64encode(key))


def encrypt_signin(text: str) -> bytes:
    f = _fernet()
    if f is None:
        raise RuntimeError("DASHBOARD_PASSWORD must be set to keep the mailbox sign-in in the database")
    return f.encrypt(text.encode("utf-8"))


def decrypt_signin(blob: bytes):
    """The sign-in text, or None if it can't be decrypted with this engine's secret."""
    from cryptography.fernet import InvalidToken

    f = _fernet()
    if f is None:
        return None
    try:
        return f.decrypt(bytes(blob)).decode("utf-8")
    except (InvalidToken, ValueError):
        return None


def load_signin_cache(path):
    """The saved mailbox sign-in (MSAL token cache text), or None: then the mailbox needs a sign-in."""
    if not isinstance(path, DataPath):
        return path.read_text() if path.exists() else None
    try:
        blob = path.read_bytes()
    except FileNotFoundError:
        return None
    text = decrypt_signin(blob)
    if text is None:
        log.error("The saved mailbox sign-in can't be decrypted (DASHBOARD_PASSWORD missing, or EMAIL_TRACKER_SECRET "
                  "changed): sign in again with  python sorter.py --login --hub")
    return text


def save_signin_cache(path, text: str):
    if isinstance(path, DataPath):
        path.write_bytes(encrypt_signin(text))
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)
    try:
        path.chmod(0o600)
    except OSError:
        pass
