"""The shared PostgreSQL database (DATABASE_URL), schema ANALYSER_SCHEMA (default nia_analyser).

A database on another machine is reached over TLS with its certificate checked against
DATABASE_CA_FILE (default: the repo's certs/aws-rds-global-bundle.pem), as the CRM does. Requests use a
small pool; the two big jobs (loading the dataset, an upload) take their own connection for as long as
they need it and give it back.
"""
import os
import re
from contextlib import contextmanager
from pathlib import Path
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

import psycopg
from psycopg_pool import ConnectionPool

from app.config import settings

S = settings.schema  # validated as a plain identifier in config.py
DEFAULT_CA_FILE = Path(__file__).resolve().parents[4] / "certs" / "aws-rds-global-bundle.pem"


def _conninfo() -> tuple[str, dict]:
    url = settings.database_url
    if not url:
        raise RuntimeError("DATABASE_URL is not set")
    url = re.sub(r"^postgres(ql)?(\+\w+)?://", "postgresql://", url)
    parts = urlsplit(url)
    # Our own TLS and search_path settings replace any in the address.
    query = [(k, v) for k, v in parse_qsl(parts.query) if k not in ("sslmode", "sslrootcert", "options")]
    url = urlunsplit(parts._replace(query=urlencode(query)))
    kwargs = {"connect_timeout": 15, "options": f"-c search_path={S}"}
    if (parts.hostname or "localhost") not in ("localhost", "127.0.0.1", "::1"):
        ca = settings.database_ca_file or str(DEFAULT_CA_FILE)
        if not os.path.exists(ca):
            raise RuntimeError(f"Database certificate list not found at {ca}: set DATABASE_CA_FILE")
        kwargs.update(sslmode="verify-full", sslrootcert=ca)
    return url, kwargs


_pool: ConnectionPool | None = None


def _configure(conn: psycopg.Connection) -> None:
    # Ordinary requests are quick; a stuck one must not hold a connection of the shared server.
    conn.execute("SET statement_timeout = 60000")
    conn.commit()


def pool() -> ConnectionPool:
    global _pool
    if _pool is None:
        url, kwargs = _conninfo()
        _pool = ConnectionPool(url, kwargs=kwargs, min_size=1, max_size=settings.pool_size,
                               configure=_configure, open=True, timeout=30)
    return _pool


@contextmanager
def conn():
    """A pooled connection; commits on success, rolls back on error."""
    with pool().connection() as c:
        yield c


@contextmanager
def long_conn():
    """A connection of its own for a long job (no statement timeout)."""
    url, kwargs = _conninfo()
    c = psycopg.connect(url, **kwargs)
    try:
        c.execute("SET statement_timeout = 0")
        yield c
    finally:
        c.close()


def close() -> None:
    global _pool
    if _pool is not None:
        _pool.close()
        _pool = None


# The Analyser app's tables, as its SQLAlchemy models created them. Only used when ANALYSER_INIT_SCHEMA=1
# (a fresh local database); in production the tables exist and this engine never changes them.
DDL = f"""
CREATE SCHEMA IF NOT EXISTS {S};
CREATE TABLE IF NOT EXISTS {S}.users (
    id VARCHAR(36) PRIMARY KEY,
    username VARCHAR(50) NOT NULL UNIQUE,
    email VARCHAR(255) UNIQUE,
    full_name VARCHAR(255),
    hashed_password VARCHAR(255) NOT NULL,
    role VARCHAR(20) NOT NULL,
    is_active BOOLEAN NOT NULL,
    created_at TIMESTAMP NOT NULL,
    last_login TIMESTAMP,
    mobile VARCHAR(15),
    whatsapp_phone VARCHAR(20),
    failed_login_count INTEGER NOT NULL,
    locked_until TIMESTAMP
);
CREATE TABLE IF NOT EXISTS {S}.upload_sessions (
    id VARCHAR(36) PRIMARY KEY,
    user_id VARCHAR(36) NOT NULL REFERENCES {S}.users(id),
    file_name VARCHAR(500) NOT NULL,
    row_count INTEGER NOT NULL,
    is_active BOOLEAN NOT NULL,
    uploaded_at TIMESTAMP NOT NULL
);
CREATE TABLE IF NOT EXISTS {S}.upload_data (
    id VARCHAR(36) PRIMARY KEY,
    session_id VARCHAR(36) NOT NULL UNIQUE REFERENCES {S}.upload_sessions(id),
    rows_json JSON NOT NULL,
    created_at TIMESTAMP NOT NULL
);
CREATE TABLE IF NOT EXISTS {S}.audit_logs (
    id VARCHAR(36) PRIMARY KEY,
    user_id VARCHAR(36) REFERENCES {S}.users(id),
    action VARCHAR(100) NOT NULL,
    details JSON,
    ip_address VARCHAR(50),
    user_agent VARCHAR(500),
    created_at TIMESTAMP NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_audit_logs_action ON {S}.audit_logs (action);
CREATE INDEX IF NOT EXISTS ix_audit_logs_created_at ON {S}.audit_logs (created_at);
"""


def ensure_schema() -> None:
    if not settings.init_schema:
        return
    with conn() as c:
        c.execute(DDL)
