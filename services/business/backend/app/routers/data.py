"""The dataset: who may read it, and uploads.

GET  /api/data/meta    which upload is active (file, date, rows, size); logged as "data_access"
GET  /api/data/rows    the rows (JSON array), from the shared in-memory cache (app/dataset.py)
POST /api/data/upload  a new dataset (the merged rows, built by the browser), streamed into the database

An upload is ~260 MB of JSON. It is never parsed here: the body is spooled to a temporary file as it
arrives, then streamed (gunzipped if the browser compressed it) into PostgreSQL with COPY — which checks
it is valid JSON — and, at the same time, into the compressors of the cache, so the new dataset is
ready to serve the moment it is committed. Only a few MB are in memory at any point.
"""
import asyncio
import json
import tempfile
import threading
import uuid
import zlib
from datetime import datetime
from typing import Optional
from urllib.parse import unquote

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import StreamingResponse

from app import dataset, db
from app.config import settings
from app.hub_auth import HubUser, client_ip, current_user

router = APIRouter()

_upload_lock = threading.Lock()
_READ = 1 << 20          # bytes read from the spooled body at a time
_OUT = 4 << 20           # most bytes one decompression step may produce
_COPY_ESCAPE = bytes.maketrans(b"\n\r\t", b"   ")


def _audit(c: psycopg.Connection, user: HubUser, action: str, details: dict, request: Request) -> None:
    c.execute(
        f"INSERT INTO {db.S}.audit_logs (id, user_id, action, details, ip_address, user_agent, created_at) "
        "VALUES (%s, %s, %s, %s::json, %s, %s, %s)",
        (str(uuid.uuid4()), user.nia_id, action, json.dumps(details), client_ip(request),
         (request.headers.get("user-agent") or "")[:500] or None, datetime.utcnow()))


# ── Reading ──────────────────────────────────────────────────────────────────
@router.get("/meta")
def meta(request: Request, user: HubUser = Depends(current_user)):
    row = dataset.active_session()
    if not row:
        dataset.refresh_in_background()
        return {"session_id": None, "file_name": "", "uploaded_at": None, "row_count": 0, "bytes": 0}
    sid, file_name, row_count, uploaded_at = row
    with db.conn() as c:
        _audit(c, user, "data_access",
               {"file_name": file_name, "row_count": row_count, "email": user.email, "via": "hub"}, request)
    dataset.refresh_in_background()
    snap = dataset.cache.snap
    return {
        "session_id": sid,
        "file_name": file_name,
        "uploaded_at": uploaded_at.isoformat() if uploaded_at else None,
        "row_count": row_count,
        "bytes": snap[3] if snap and snap[0] == sid else None,
    }


def _accepts(request: Request, encoding: str) -> bool:
    for part in (request.headers.get("accept-encoding") or "").lower().split(","):
        bits = [b.strip() for b in part.split(";")]
        if bits[0] != encoding:
            continue
        q = next((b[2:] for b in bits[1:] if b.startswith("q=")), "1")
        try:
            return float(q) > 0
        except ValueError:
            return False
    return False


def _etag_matches(request: Request, etag: str) -> bool:
    inm = request.headers.get("if-none-match")
    if not inm:
        return False
    tags = [t.strip() for t in inm.split(",")]
    return "*" in tags or any((t[2:] if t.startswith("W/") else t) == etag for t in tags)


@router.get("/rows")
async def rows(request: Request, user: HubUser = Depends(current_user)):
    try:
        sid, br, gz, size = await asyncio.to_thread(dataset.current)
    except Exception:
        raise HTTPException(503, "The dataset is still loading or unavailable — try again in a minute.")
    etag = f'"{sid or "none"}"'
    headers = {
        "ETag": etag,
        "Cache-Control": "private, no-cache",
        "Vary": "Accept-Encoding",
        "X-Rows-Bytes": str(size),
        "X-Session-Id": sid or "",
    }
    if _etag_matches(request, etag):
        return Response(status_code=304, headers=headers)
    if _accepts(request, "br"):
        return Response(br, media_type="application/json", headers={**headers, "Content-Encoding": "br"})
    if _accepts(request, "gzip"):
        return Response(gz, media_type="application/json", headers={**headers, "Content-Encoding": "gzip"})
    return StreamingResponse(dataset.iter_plain(gz), media_type="application/json", headers=headers)


# ── Upload ───────────────────────────────────────────────────────────────────
def _store(body, gzipped: bool, file_name: str, user: HubUser, request: Request) -> dict:
    """Streams the spooled body into the database and the cache. Blocking — runs in a worker thread."""
    packer = dataset.Packer()
    inflater = zlib.decompressobj(31) if gzipped else None
    limit = settings.max_upload_bytes
    session_id = str(uuid.uuid4())

    def chunks():
        while True:
            raw = body.read(_READ)
            if not raw:
                break
            if inflater is None:
                yield raw
                continue
            data = inflater.decompress(raw, _OUT)
            while True:
                if data:
                    yield data
                if not inflater.unconsumed_tail:
                    break
                data = inflater.decompress(inflater.unconsumed_tail, _OUT)
        if inflater is not None:
            tail = inflater.flush()
            if tail:
                yield tail
            if not inflater.eof:
                raise HTTPException(400, "The upload was incomplete — please try again.")

    with db.long_conn() as c:
        c.execute("CREATE TEMP TABLE business_upload (data json) ON COMMIT DROP")
        try:
            with c.cursor().copy("COPY business_upload (data) FROM STDIN") as cp:
                for data in chunks():
                    if packer.size + len(data) > limit:
                        raise HTTPException(413, "The upload is too large.")
                    packer.feed(data)
                    # COPY text format: one row, one field. JSON has no raw newlines/tabs except as
                    # whitespace between tokens, so those become spaces; backslashes are doubled.
                    cp.write(data.replace(b"\\", b"\\\\").translate(_COPY_ESCAPE))
                cp.write(b"\n")
        except zlib.error:
            raise HTTPException(400, "The upload could not be decompressed — please try again.")
        except psycopg.DataError:
            raise HTTPException(400, "The upload is not valid JSON.")

        kind, n = c.execute(
            "SELECT json_typeof(data), CASE WHEN json_typeof(data) = 'array' THEN json_array_length(data) END "
            "FROM business_upload").fetchone()
        if kind != "array":
            raise HTTPException(400, "The upload must be a list of rows.")
        if n == 0:
            raise HTTPException(400, "No rows provided")
        if n > settings.max_rows:
            raise HTTPException(400, f"Row limit exceeded (max {settings.max_rows:,} rows)")
        bad = c.execute(
            "SELECT EXISTS (SELECT 1 FROM business_upload, json_array_elements(data) e "
            "WHERE json_typeof(e) <> 'object')").fetchone()[0]
        if bad:
            raise HTTPException(400, "Every row must be a set of column values.")

        now = datetime.utcnow()
        c.execute(f"UPDATE {db.S}.upload_sessions SET is_active = FALSE WHERE is_active")
        c.execute(
            f"INSERT INTO {db.S}.upload_sessions (id, user_id, file_name, row_count, is_active, uploaded_at) "
            "VALUES (%s, %s, %s, %s, TRUE, %s)", (session_id, user.nia_id, file_name, n, now))
        c.execute(
            f"INSERT INTO {db.S}.upload_data (id, session_id, rows_json, created_at) "
            "SELECT %s, %s, data, %s FROM business_upload", (str(uuid.uuid4()), session_id, now))
        _audit(c, user, "data_upload", {"file_name": file_name, "row_count": n, "email": user.email, "via": "hub"},
               request)
        c.commit()

        # Keep the full dataset copy only for the latest uploads (each holds ~260 MB); the small session
        # records stay, so the upload history is kept — as in the Analyser app.
        try:
            c.execute(
                f"DELETE FROM {db.S}.upload_data WHERE session_id NOT IN "
                f"(SELECT id FROM {db.S}.upload_sessions ORDER BY uploaded_at DESC LIMIT %s)",
                (settings.keep_uploads,))
            c.commit()
        except psycopg.Error:
            c.rollback()

    br, gz, size = packer.finish()
    dataset.install(session_id, br, gz, size)
    return {"session_id": session_id, "row_count": n, "message": "Data uploaded successfully"}


@router.post("/upload")
async def upload(request: Request, user: HubUser = Depends(current_user)):
    if not user.can_upload:
        raise HTTPException(403, "Insufficient permissions")
    if not user.nia_id:
        raise HTTPException(403, "Your email has no Equity Business Dashboard account to upload under — ask the admin.")
    try:
        file_name = unquote(request.headers.get("x-file-name") or "", errors="strict").strip()
    except UnicodeDecodeError:
        file_name = ""
    if not file_name or len(file_name) > 500:
        raise HTTPException(400, "The file name is missing or too long.")
    encoding = (request.headers.get("content-encoding") or "identity").strip().lower()
    if encoding not in ("identity", "gzip"):
        raise HTTPException(415, "Unsupported content encoding.")
    if not _upload_lock.acquire(blocking=False):
        raise HTTPException(409, "Another upload is in progress — please wait for it to finish.")
    body: Optional[tempfile.SpooledTemporaryFile] = None
    try:
        # On disk, not in memory: the body may be hundreds of MB.
        body = tempfile.TemporaryFile()
        received = 0
        async for chunk in request.stream():
            received += len(chunk)
            if received > settings.max_upload_bytes:
                raise HTTPException(413, "The upload is too large.")
            body.write(chunk)
        body.seek(0)
        return await asyncio.to_thread(_store, body, encoding == "gzip", file_name, user, request)
    finally:
        if body is not None:
            body.close()
        _upload_lock.release()
