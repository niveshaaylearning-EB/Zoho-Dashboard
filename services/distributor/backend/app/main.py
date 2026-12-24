import asyncio
import logging
import os
import re
import threading
import time
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone

from alembic import command
from alembic.config import Config
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import select
from sqlalchemy.engine import make_url
from sqlalchemy.exc import InterfaceError, OperationalError

from .api import admin, communications, hub_assistant, linkedin, operations, prospects
from .config import BASE_DIR, Settings, get_settings, weak_secret_key
from .db import SchedulerSessionLocal, SessionLocal, engine
from .services import filestore
from .enums import JobType
from .jobs import runner
from .models import DiscoveryJob
from .seed import seed

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
log = logging.getLogger("niveshaay")


def migrate() -> None:
    cfg = Config(str(BASE_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(BASE_DIR / "alembic"))
    # ConfigParser interpolation: a literal % in the URL (e.g. an encoded password) must be doubled.
    cfg.set_main_option("sqlalchemy.url", get_settings().sqlalchemy_url.replace("%", "%%"))
    cfg.attributes["skip_logging"] = True  # keep the app's logging; alembic.ini's would replace the root logger's
    command.upgrade(cfg, "head")


def move_legacy_files(s: Settings) -> dict | None:
    """Files older versions kept on disk (STORAGE_DIR) are moved into the database, but only when STORAGE_DIR is
    set in the environment: the one-time move at cutover. On every start it would bring back files the app
    has since deleted, since a deleted file's key is no longer in stored_files."""
    if not os.environ.get("STORAGE_DIR"):
        return None
    with engine.begin() as conn:
        moved = filestore.import_storage_dir(conn, s.storage_dir)
    if moved["files"] or moved["references"]:
        log.info("Moved %d file(s) (%d bytes) from %s into the database; %d reference(s) updated, %d missing",
                 moved["files"], moved["bytes"], s.storage_dir, moved["references"], moved["missing"])
    return moved


MAINTENANCE = [(JobType.VERIFY_ARN, timedelta(days=1)), (JobType.PURGE_EXPIRED_PLACES, timedelta(days=1)),
               (JobType.RETENTION, timedelta(days=7))]


def _local_scheduler(stop: threading.Event) -> None:
    """Without Celery beat, create maintenance jobs when their interval has elapsed."""
    while not stop.wait(3600):
        try:
            with SchedulerSessionLocal() as db:
                for jt, every in MAINTENANCE:
                    last = db.scalar(select(DiscoveryJob.created_at).where(DiscoveryJob.job_type == jt).order_by(DiscoveryJob.id.desc()).limit(1))
                    if last is None or (last.replace(tzinfo=last.tzinfo or timezone.utc) < datetime.now(timezone.utc) - every):
                        runner.create_job(db, jt, {"scheduled": True}, None)
        except Exception:  # noqa: BLE001
            log.exception("Local scheduler tick failed")


def _comm_sender(stop: threading.Event) -> None:
    """Without Celery beat, send due Send Communication messages every minute."""
    from .services.communications import process_due

    while not stop.wait(60):
        try:
            counts = process_due()  # its own connection, one pass at a time (busy=True if one is running)
            if counts["processed"]:
                log.info("Communications: %s", counts)
        except Exception:  # noqa: BLE001
            log.exception("Communication sender tick failed")


def _prepare_database(s: Settings) -> None:
    migrate()
    move_legacy_files(s)
    with SessionLocal() as db:
        seed(db)
        n = runner.recover_interrupted_jobs(db)
        if n:
            log.warning("%d interrupted jobs moved to paused", n)


STARTUP_RETRY_MAX_SECONDS = 60
_UNREACHABLE = (OperationalError, InterfaceError)  # connection refused / timed out / dropped, DNS failure
# psycopg gives no SQLSTATE for errors while connecting, wrong password and unknown database included, so those
# are told apart by libpq's message: a setting that is wrong never fixes itself by waiting. Only TLS *settings*
# are permanent; a TLS connection that drops ("SSL SYSCALL error", "SSL connection has been closed
# unexpectedly", "SSL error: unexpected eof") is a network failure like any other.
_PERMANENT = re.compile(r"authentication fail|password|does not exist|pg_hba\.conf|permission denied|"
                        r"server does not support SSL|SSL was required|certificate|sslmode|sslrootcert|sslcert|sslkey|"
                        r"invalid (dsn|connection|integer)", re.I)
# Connection exceptions (08), the server shutting down, crashing or starting up (57P01-57P03), too many clients.
_TRANSIENT_STATES = ("57P01", "57P02", "57P03", "53300")


def database_unreachable(e: BaseException, sqlite: bool = False) -> bool:
    """True when the start should wait and try again: the PostgreSQL server can't be reached for now (refused,
    timed out, dropped, DNS, restarting: SQLSTATE none, class 08, 57P01-57P03, 53300). Wrong credentials, an
    unknown database, TLS settings (certificate, sslmode), any SQL error, and anything on SQLite are permanent."""
    if not isinstance(e, _UNREACHABLE) or sqlite:
        return False
    orig = getattr(e, "orig", None) or e
    state = getattr(orig, "sqlstate", None)
    if state is not None and not (state.startswith("08") or state in _TRANSIENT_STATES):
        return False
    return not _PERMANENT.search(str(orig))


async def prepare_database(s: Settings, sleep=asyncio.sleep) -> int:
    """Migrations, seed data and job recovery, waiting for the database while it can't be reached (the PC
    boots before its network is up, or the database server restarts): retried every 2, 4, 8 ... 60 seconds
    for as long as it takes, instead of exiting, which the hub's supervisor stops restarting after 5 exits
    in 10 minutes. Any other error (wrong password, unknown database, certificate, a broken migration) is logged
    and stops the start. Returns the attempts made."""
    delay, attempt = 2.0, 0
    while True:
        attempt += 1
        try:
            await asyncio.to_thread(_prepare_database, s)
            if attempt > 1:
                log.info("Database reachable again; started after %d attempts", attempt)
            return attempt
        except Exception as e:  # noqa: BLE001
            reason = (str(getattr(e, "orig", None) or e).strip().splitlines() or [type(e).__name__])[0][:200]
            if not database_unreachable(e, s.is_sqlite):
                log.error("Database start failed, not retrying (fix the setting and start again): %s", reason)
                raise
            log.warning("Database not reachable (attempt %d): %s. Retrying in %d s.", attempt, reason, delay)
            await sleep(delay)
            delay = min(delay * 2, STARTUP_RETRY_MAX_SECONDS)


CELERY_REFUSED = ("USE_CELERY=true is not supported with PostgreSQL: every Celery worker process opens its own job and "
                  "sender connections, which goes past this engine's 8-connection share of the database server. Set "
                  "USE_CELERY=false (jobs then run in threads inside the API process, within the connection budget).")


def check_deployment(s: Settings) -> None:
    """Refuse settings this deployment cannot run with, before anything connects."""
    if s.use_celery and not s.is_sqlite:
        log.error(CELERY_REFUSED)
        raise SystemExit(CELERY_REFUSED)


def _settle_direct_emails() -> None:
    """Emails still queued by "Email distributor" were lost with the previous run: mark them so."""
    from .db import SessionLocal
    from .services import direct_email
    try:
        with SessionLocal() as db:
            n = direct_email.settle_leftovers(db)
        if n:
            log.warning("Email distributor: %d queued emails were not sent before the restart (marked failed)", n)
    except Exception:  # noqa: BLE001 - never block start-up on this
        log.exception("Could not check for unsent Email distributor emails")


@asynccontextmanager
async def lifespan(app: FastAPI):
    s = get_settings()
    check_deployment(s)
    if s.is_sqlite:
        log.warning("Using SQLite (%s). Use PostgreSQL in production.", s.database_url)
    else:
        u = make_url(s.sqlalchemy_url)
        log.info("Using PostgreSQL %s:%s/%s, schema %s", u.host, u.port or 5432, u.database, s.database_schema or "(default)")
    if weak_secret_key(s.secret_key):
        msg = ("SECRET_KEY is missing, shorter than 32 characters or a placeholder. It signs sign-in tokens, codes "
               "and unsubscribe links, and the default is public: set a random one (python -c \"import secrets; "
               "print(secrets.token_urlsafe(32))\"; in the app: DISTRIBUTOR_ENV_SECRET_KEY).")
        if not s.is_sqlite:
            raise RuntimeError(msg)
        log.warning("%s Allowed only with SQLite (development).", msg)
    await prepare_database(s)
    _settle_direct_emails()
    stop = threading.Event()
    if not s.use_celery:
        threading.Thread(target=_local_scheduler, args=(stop,), daemon=True, name="scheduler").start()
        threading.Thread(target=_comm_sender, args=(stop,), daemon=True, name="comm-sender").start()
    yield
    stop.set()


app = FastAPI(title="Niveshaay Distributor Intelligence API", version="1.0.0", lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=[o.strip() for o in get_settings().cors_origins.split(",")],
                   allow_credentials=True, allow_methods=["*"], allow_headers=["*"])
app.include_router(admin.router)
app.include_router(prospects.router)
app.include_router(operations.router)
app.include_router(communications.router)
app.include_router(linkedin.router)
app.include_router(hub_assistant.router)


@app.get("/api/health")
def health():
    return {"status": "ok", "time": time.time()}
