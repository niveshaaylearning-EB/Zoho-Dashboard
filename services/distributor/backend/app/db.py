import logging
from collections.abc import Iterator
from contextlib import contextmanager
from itertools import chain

from sqlalchemy import JSON, String, create_engine, event, inspect, text
from sqlalchemy.engine import URL, Connection, Engine, make_url
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from .config import Settings, get_settings

# Plain JSON on every database: PostgreSQL stores it as written, keys in their order, as SQLite did
# (migration 0009; JSONB would re-order them).
JSONType = JSON()
LOCAL_HOSTS = {"", "localhost", "127.0.0.1", "::1"}


log = logging.getLogger(__name__)


class Base(DeclarativeBase):
    pass


# Text columns are TEXT (migration 0008), so PostgreSQL stores any length, as SQLite did. A last-resort guard
# only: should a String(n) column ever be added, a value too long for it is cut (with a warning naming the
# column, never the value) instead of failing the whole flush. With no such column it does nothing.
_string_limits: dict[type, list[tuple[str, int, str]]] = {}


def _limits(cls: type) -> list[tuple[str, int, str]]:
    found = _string_limits.get(cls)
    if found is None:
        found = []
        for prop in inspect(cls).column_attrs:
            col = prop.columns[0]
            length = getattr(col.type, "length", None)
            if isinstance(col.type, String) and length:
                found.append((prop.key, length, f"{cls.__tablename__}.{col.name}"))
        _string_limits[cls] = found
    return found


@event.listens_for(Session, "before_flush")
def _cut_overlong_strings(session: Session, _flush_context, _instances) -> None:
    for obj in chain(session.new, session.dirty):
        if not isinstance(obj, Base):
            continue
        loaded = obj.__dict__
        for key, length, where in _limits(type(obj)):
            value = loaded.get(key)
            if isinstance(value, str) and len(value) > length:
                log.warning("%s: %d characters cut to the column's %d", where, len(value), length)
                setattr(obj, key, value[:length])


# Connections to PostgreSQL, in four pools so no kind of work can take the connections another needs:
#   API requests          DATABASE_POOL_SIZE (3), give up after 30 s;
#   background jobs       DATABASE_JOB_CONNECTIONS (3), shared by every running job (all jobs run at once, as
#                         before; each holds a connection only while it talks to the database, and waits up to
#                         BACKGROUND_WAIT seconds for one);
#   communication sender  SENDER_CONNECTIONS (1), held for a pass (one pass at a time);
#   hourly scheduler      1 of its own, so a long sending pass never holds it up.
# Default total: 8, this engine's share of the shared server (80 connections, about 42 used by other apps).
SENDER_CONNECTIONS = 1
SCHEDULER_CONNECTIONS = 1
BACKGROUND_WAIT = 900


def pg_connect_args(s: Settings, url: URL, name: str = "hub-distributor") -> dict:
    """psycopg connection settings: this engine's schema first on the search path, UTC session time,
    a name the database admin can recognise, and a verified TLS connection to any server not on this machine."""
    # TCP keepalives on both ends (about a minute to notice a dead peer, instead of the OS's ~2 hours): this
    # side gives up on a dropped connection, and the server ends a session whose client vanished, releasing
    # its locks (the sender's one-pass-at-a-time lock included).
    options = ["-c timezone=UTC", "-c tcp_keepalives_idle=30", "-c tcp_keepalives_interval=10", "-c tcp_keepalives_count=3"]
    if s.database_schema:
        options.insert(0, f"-c search_path={s.database_schema}")
    args: dict = {"connect_timeout": 15, "application_name": name, "options": " ".join(options),
                  "keepalives": 1, "keepalives_idle": 30, "keepalives_interval": 10, "keepalives_count": 3}
    if (url.host or "") not in LOCAL_HOSTS:
        if not s.ca_file.is_file():
            raise RuntimeError(f"DATABASE_CA_FILE not found: {s.ca_file} (needed to verify the database server)")
        args.update(sslmode="verify-full", sslrootcert=str(s.ca_file))
    return args


def make_engine(s: Settings | None = None, url: str | None = None, poolclass=None, *, pool_size: int | None = None,
                pool_timeout: float = 30, name: str = "hub-distributor") -> Engine:
    s = s or get_settings()
    url = url or s.sqlalchemy_url
    if url.startswith("sqlite"):
        engine = create_engine(url, connect_args={"check_same_thread": False, "timeout": 30},
                               **({"poolclass": poolclass} if poolclass else {}))

        @event.listens_for(engine, "connect")
        def _sqlite_pragmas(dbapi_conn, _):
            cur = dbapi_conn.cursor()
            cur.execute("PRAGMA foreign_keys=ON")
            cur.execute("PRAGMA journal_mode=WAL")
            cur.close()

        return engine
    u = make_url(url)
    pool = {"poolclass": poolclass} if poolclass else {
        "pool_size": pool_size or s.database_pool_size, "max_overflow": 0, "pool_recycle": 1800, "pool_timeout": pool_timeout}
    engine = create_engine(u, pool_pre_ping=True, connect_args=pg_connect_args(s, u, name), **pool)
    event.listen(engine, "before_cursor_execute", _sqlite_like_lookups, retval=True)
    return engine


INT4_MIN, INT4_MAX = -2**31, 2**31 - 1


def _sqlite_value(v):
    if isinstance(v, str) and "\x00" in v:
        return v.replace("\x00", "")
    if isinstance(v, int) and not isinstance(v, bool) and not INT4_MIN <= v <= INT4_MAX:
        return INT4_MAX if v > 0 else INT4_MIN
    return v


def _sqlite_like_lookups(conn, cursor, statement, parameters, context, executemany):
    """Look-ups answer as they did on SQLite, instead of failing on PostgreSQL. A NUL character in a search
    (?q=%00) is dropped, and a number beyond PostgreSQL's integer range (?city_id=2**40, /prospects/2**40) is
    held at the range's end: every integer column here is 32-bit, so no stored value lies beyond it and the
    query matches exactly the rows it did before ("not found", an empty list, or everything). Reads only."""
    if executemany or not statement.lstrip()[:6].upper().startswith(("SELECT", "WITH")):
        return statement, parameters
    if "advisory" in statement:  # lock keys are 64-bit on purpose; never touch them
        return statement, parameters
    if isinstance(parameters, dict):
        parameters = {k: _sqlite_value(v) for k, v in parameters.items()}
    elif isinstance(parameters, (list, tuple)):
        parameters = type(parameters)(_sqlite_value(v) for v in parameters)
    return statement, parameters


def sqlite_limit(n: int | None, cap: int | None = None) -> int | None:
    """LIMIT as SQLite read it: a negative limit means no limit (PostgreSQL refuses it); else min(n, cap)."""
    if n is None or n < 0:
        return None
    return min(n, cap) if cap is not None else n


def sqlite_offset(n: int) -> int:
    """OFFSET as SQLite read it: a negative offset counts as 0 (PostgreSQL refuses it)."""
    return max(0, n)


def ensure_schema(conn: Connection, schema: str | None) -> None:
    """Create this engine's schema on first use (only the existence check runs after that, so a login
    that may not create schemas still works once it exists)."""
    if not schema or conn.dialect.name != "postgresql":
        return
    if conn.scalar(text("SELECT 1 FROM pg_namespace WHERE nspname = :s"), {"s": schema}) is None:
        conn.execute(text(f'CREATE SCHEMA "{schema}"'))
    conn.execute(text(f'SET search_path TO "{schema}"'))


engine = make_engine()
SessionLocal = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)
_sqlite = engine.dialect.name == "sqlite"  # SQLite: one engine for everything, as before
JOB_CONNECTIONS = max(1, get_settings().database_job_connections)
job_engine = engine if _sqlite else make_engine(pool_size=JOB_CONNECTIONS, pool_timeout=BACKGROUND_WAIT,
                                                name="hub-distributor-jobs")
JobSessionLocal = sessionmaker(bind=job_engine, autoflush=False, expire_on_commit=False)
# The communication sender.
background_engine = engine if _sqlite else make_engine(pool_size=SENDER_CONNECTIONS, pool_timeout=BACKGROUND_WAIT,
                                                       name="hub-distributor-sender")
BackgroundSessionLocal = sessionmaker(bind=background_engine, autoflush=False, expire_on_commit=False)
# The hourly maintenance scheduler.
scheduler_engine = engine if _sqlite else make_engine(pool_size=SCHEDULER_CONNECTIONS, pool_timeout=BACKGROUND_WAIT,
                                                      name="hub-distributor-scheduler")
SchedulerSessionLocal = sessionmaker(bind=scheduler_engine, autoflush=False, expire_on_commit=False)


def get_db() -> Iterator[Session]:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


@contextmanager
def session_scope() -> Iterator[Session]:
    db = SessionLocal()
    try:
        yield db
        db.commit()
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()
