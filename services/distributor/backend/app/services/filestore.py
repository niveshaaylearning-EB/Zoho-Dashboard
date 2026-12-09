"""Files the engine keeps — communication attachments, archived AMFI uploads, exports and reports — stored in
the database (table stored_files) so the database holds all of the Distributor's data and nothing is on disk.

Other rows point at a file by its key (CommStep.attachment_path, ExportJob.file_path), e.g.
"comm_attachments/step3_20261207101500_factsheet.pdf" or "exports/prospects_all_20261207_101500.xlsx".
"""

import mimetypes
import re
from datetime import datetime, timezone
from pathlib import Path, PureWindowsPath
from urllib.parse import quote

import sqlalchemy as sa
from fastapi import Response
from sqlalchemy import select
from sqlalchemy.engine import Connection
from sqlalchemy.orm import Session, undefer

from ..models import StoredFile

FOLDERS = ("comm_attachments", "uploads", "exports")


def content_type_for(name: str) -> str:
    return mimetypes.guess_type(name)[0] or "application/octet-stream"


def safe_name(name: str | None, default: str = "file") -> str:
    """A file name without folders or unusual characters (works for Windows and POSIX names)."""
    return re.sub(r"[^\w.\- ]", "_", PureWindowsPath(name or "").name or default)[:150]


def put(db: Session, key: str, content: bytes, name: str | None = None, content_type: str | None = None) -> str:
    """Store (or replace) a file under `key`; returns the key. Part of the caller's transaction."""
    name = name or key.rsplit("/", 1)[-1]
    row = db.scalar(select(StoredFile).where(StoredFile.key == key))
    if row is None:
        row = StoredFile(key=key)
        db.add(row)
    row.name, row.content_type, row.size, row.content = name, content_type or content_type_for(name), len(content), content
    row.created_at = datetime.now(timezone.utc)
    db.flush()
    return key


def get(db: Session, key: str | None) -> StoredFile | None:
    """The stored file with its content, or None."""
    if not key:
        return None
    return db.scalar(select(StoredFile).where(StoredFile.key == key).options(undefer(StoredFile.content)))


def exists(db: Session, key: str | None) -> bool:
    return bool(key) and db.scalar(select(StoredFile.id).where(StoredFile.key == key)) is not None


def download(f: StoredFile, filename: str | None = None) -> Response:
    """The file as a download, with the same Content-Disposition Starlette's FileResponse sends."""
    filename = filename or f.name
    quoted = quote(filename)
    disposition = f"attachment; filename*=utf-8''{quoted}" if quoted != filename else f'attachment; filename="{filename}"'
    return Response(content=f.content, media_type=f.content_type, headers={"Content-Disposition": disposition})


# ---------------------------------------------------------------- files older versions kept on disk

_files = sa.table("stored_files", sa.column("key", sa.String), sa.column("name", sa.String), sa.column("content_type", sa.String),
                  sa.column("size", sa.Integer), sa.column("content", sa.LargeBinary), sa.column("created_at", sa.DateTime(timezone=True)))
_steps = sa.table("comm_steps", sa.column("id", sa.Integer), sa.column("attachment_path", sa.String), sa.column("attachment_name", sa.String))
_exports = sa.table("export_jobs", sa.column("id", sa.Integer), sa.column("file_path", sa.String))


def _basename(value: str) -> str:
    return PureWindowsPath(value).name  # splits on both \ and /


def _locate(value: str, storage_dir: Path, folder: str) -> Path | None:
    """The file a stored path refers to: the path itself if it still exists, else the same name in the folder."""
    try:
        p = Path(value)
        if p.is_absolute() and p.is_file():
            return p
    except OSError:
        pass
    candidate = storage_dir / folder / _basename(value)
    return candidate if candidate.is_file() else None


def import_storage_dir(conn: Connection, storage_dir: Path | None) -> dict:
    """Move files older versions wrote to disk into stored_files, and point attachment/export rows at them.

    Idempotent (a key already stored is skipped) and leaves the files on disk untouched. Runs from
    scripts/copy_sqlite_to_postgres.py, and at startup only when STORAGE_DIR is set in the environment
    (main.move_legacy_files). Returns counts: files, bytes, references, missing."""
    stats = {"files": 0, "bytes": 0, "references": 0, "missing": 0}
    storage_dir = Path(storage_dir) if storage_dir else Path("__no_storage_dir__")
    stored = set(conn.execute(select(_files.c.key)).scalars())

    def store(path: Path | None, key: str, name: str) -> bool:
        if key in stored:
            return True
        if path is None:
            return False
        data = path.read_bytes()
        conn.execute(_files.insert().values(key=key, name=name, content_type=content_type_for(name), size=len(data), content=data,
                                            created_at=datetime.fromtimestamp(path.stat().st_mtime, timezone.utc)))
        stored.add(key)
        stats["files"] += 1
        stats["bytes"] += len(data)
        return True

    for sid, value, name in conn.execute(select(_steps.c.id, _steps.c.attachment_path, _steps.c.attachment_name)
                                         .where(_steps.c.attachment_path.is_not(None))).all():
        if value in stored:
            continue
        key = f"comm_attachments/{_basename(value)}"
        if store(_locate(value, storage_dir, "comm_attachments"), key, name or _basename(value)):
            conn.execute(_steps.update().where(_steps.c.id == sid).values(attachment_path=key))
            stats["references"] += 1
        else:
            stats["missing"] += 1
    for eid, value in conn.execute(select(_exports.c.id, _exports.c.file_path).where(_exports.c.file_path.is_not(None))).all():
        if value in stored:
            continue
        key = f"exports/{_basename(value)}"
        if store(_locate(value, storage_dir, "exports"), key, _basename(value)):
            conn.execute(_exports.update().where(_exports.c.id == eid).values(file_path=key))
            stats["references"] += 1
        else:
            stats["missing"] += 1
    # Everything else still in the folder: archived AMFI uploads, data-quality reports, replaced attachments.
    for folder in FOLDERS:
        d = storage_dir / folder
        if d.is_dir():
            for p in sorted(d.iterdir()):
                if p.is_file():
                    store(p, f"{folder}/{p.name}", p.name)
    return stats
