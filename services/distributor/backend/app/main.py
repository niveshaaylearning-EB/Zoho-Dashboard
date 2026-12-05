import logging
import threading
import time
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone

from alembic import command
from alembic.config import Config
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import select

from .api import admin, communications, linkedin, operations, prospects
from .config import BASE_DIR, get_settings
from .db import SessionLocal
from .enums import JobType
from .jobs import runner
from .models import DiscoveryJob
from .seed import seed

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
log = logging.getLogger("niveshaay")


def migrate() -> None:
    cfg = Config(str(BASE_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(BASE_DIR / "alembic"))
    cfg.set_main_option("sqlalchemy.url", get_settings().database_url)
    command.upgrade(cfg, "head")


MAINTENANCE = [(JobType.VERIFY_ARN, timedelta(days=1)), (JobType.PURGE_EXPIRED_PLACES, timedelta(days=1)),
               (JobType.RETENTION, timedelta(days=7))]


def _local_scheduler(stop: threading.Event) -> None:
    """Without Celery beat, create maintenance jobs when their interval has elapsed."""
    while not stop.wait(3600):
        try:
            with SessionLocal() as db:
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
            with SessionLocal() as db:
                counts = process_due(db)
                db.commit()
                if counts["processed"]:
                    log.info("Communications: %s", counts)
        except Exception:  # noqa: BLE001
            log.exception("Communication sender tick failed")


@asynccontextmanager
async def lifespan(app: FastAPI):
    s = get_settings()
    if s.is_sqlite:
        log.warning("Using SQLite (%s). Use PostgreSQL in production.", s.database_url)
    migrate()
    with SessionLocal() as db:
        seed(db)
        n = runner.recover_interrupted_jobs(db)
        if n:
            log.warning("%d interrupted jobs moved to paused", n)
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


@app.get("/api/health")
def health():
    return {"status": "ok", "time": time.time()}
