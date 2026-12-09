"""Job lifecycle: create, dispatch (Celery or local thread), pause/resume/stop with checkpoints."""

import logging
import threading
import traceback
from datetime import datetime, timezone

from sqlalchemy import update
from sqlalchemy.orm import Session

from ..config import get_settings
from ..db import JOB_CONNECTIONS, JobSessionLocal, SessionLocal
from ..enums import ACTIVE_JOB_STATUSES, JobStatus, JobType
from ..models import DiscoveryJob, JobEvent

log = logging.getLogger(__name__)


class JobInterrupted(Exception):
    pass


# Jobs run at most JOB_SLOTS at a time in this process: one per connection of the job pool (db.py), so a
# running job never waits for a connection another job holds. Further jobs stay queued until a slot is free.
JOB_SLOTS = JOB_CONNECTIONS
_slots = threading.BoundedSemaphore(JOB_SLOTS)


class JobContext:
    """Handed to handlers. Owns a DB session from the job pool; commits after each unit so progress is
    durable, and closes its transaction at every checkpoint and before network calls (idle())."""

    def __init__(self, job_id: int):
        self.job_id = job_id
        self.db: Session = JobSessionLocal()
        try:
            self.job: DiscoveryJob = self.db.get(DiscoveryJob, job_id)
        except Exception:
            self.db.close()
            raise

    @property
    def params(self) -> dict:
        return self.job.params or {}

    @property
    def checkpoint(self) -> dict:
        return dict(self.job.checkpoint or {})

    def save_checkpoint(self, **values) -> None:
        self.job.checkpoint = {**self.checkpoint, **values}

    def set_total(self, n: int) -> None:
        self.job.total_units = n

    def incr(self, **counters: int | float) -> None:
        for k, v in counters.items():
            setattr(self.job, k, (getattr(self.job, k) or 0) + v)

    def event(self, message: str, level: str = "info", source: str | None = None) -> None:
        self.db.add(JobEvent(job_id=self.job_id, level=level, source=source, message=message[:4000]))
        if level == "error":
            self.job.errors_count += 1

    def commit(self) -> None:
        self.job.heartbeat_at = datetime.now(timezone.utc)
        self.db.commit()

    def idle(self) -> None:
        """Before a slow network call (a website, Claude, Places, Apify): commit, so no transaction is held
        open (and no row locked) while waiting for it."""
        self.db.commit()

    def checkpoint_and_check(self) -> None:
        """Commit progress, then honour pause/stop requests. Raises JobInterrupted to unwind the handler.
        The status is read before the commit, so the transaction is closed afterwards."""
        self.job.heartbeat_at = datetime.now(timezone.utc)
        self.db.flush()
        self.db.refresh(self.job)  # one query: picks up a pause/stop asked for from the screens
        status = self.job.status
        self.db.commit()
        if status == JobStatus.PAUSE_REQUESTED:
            self.job.status = JobStatus.PAUSED
            self.event("Paused at checkpoint")
            self.commit()
            raise JobInterrupted
        if status == JobStatus.STOP_REQUESTED:
            self.job.status = JobStatus.STOPPED
            self.job.finished_at = datetime.now(timezone.utc)
            self.event("Stopped by user")
            self.commit()
            raise JobInterrupted

    def close(self) -> None:
        self.db.close()


def run_job(job_id: int) -> None:
    """Runs the job when a job slot is free (the job stays queued until then)."""
    with _slots:
        _run_job(job_id)


def _fail_without_connection(job_id: int, error: Exception) -> None:
    """The job could not get a database connection of its own: record that (through the API pool, for this
    one short write) rather than leaving the job queued for good."""
    msg = f"Could not get a database connection for the job: {type(error).__name__}: {error}"[:1000]
    log.error("Job %s: %s", job_id, msg)
    try:
        with SessionLocal() as db:
            job = db.get(DiscoveryJob, job_id)
            if job is None or job.status not in (JobStatus.QUEUED, JobStatus.RUNNING):
                return
            job.status, job.finished_at, job.message = JobStatus.FAILED, datetime.now(timezone.utc), msg
            job.errors_count = (job.errors_count or 0) + 1
            db.add(JobEvent(job_id=job_id, level="error", message=msg + " Resume it to try again."))
            db.commit()
    except Exception:  # noqa: BLE001 — the database itself is unreachable: nothing more to record
        log.exception("Job %s: could not record the failure either", job_id)


def _run_job(job_id: int) -> None:
    from .handlers import HANDLERS

    try:
        ctx = JobContext(job_id)
    except Exception as e:  # noqa: BLE001 — no connection (pool timeout, database down)
        _fail_without_connection(job_id, e)
        return
    try:
        job = ctx.job
        if job is None or job.status not in (JobStatus.QUEUED,):
            return
        job.status = JobStatus.RUNNING
        job.started_at = job.started_at or datetime.now(timezone.utc)
        job.message = None
        ctx.event("Job started" if not job.checkpoint else f"Job resumed from checkpoint {job.checkpoint}")
        ctx.commit()
        handler = HANDLERS[JobType(job.job_type)]
        summary = handler(ctx)
        ctx.job.status = JobStatus.COMPLETED
        ctx.job.finished_at = datetime.now(timezone.utc)
        ctx.job.message = summary if isinstance(summary, str) else None
        ctx.event(f"Completed. {ctx.job.message or ''}".strip())
        ctx.commit()
    except JobInterrupted:
        pass
    except Exception as e:  # noqa: BLE001 — a job must never die silently
        log.exception("Job %s failed", job_id)
        try:
            ctx.db.rollback()
            ctx.job = ctx.db.get(DiscoveryJob, job_id)
            ctx.job.status = JobStatus.FAILED
            ctx.job.finished_at = datetime.now(timezone.utc)
            ctx.job.message = f"{type(e).__name__}: {e}"[:1000]
            ctx.event(traceback.format_exc()[-3500:], level="error")
            ctx.commit()
        except Exception as e2:  # noqa: BLE001 — its connection is gone too
            ctx.db.rollback()
            _fail_without_connection(job_id, e2)
    finally:
        ctx.close()


def dispatch(job_id: int) -> None:
    if get_settings().use_celery:
        from .celery_app import run_job_task

        run_job_task.delay(job_id)
    else:
        threading.Thread(target=run_job, args=(job_id,), daemon=True, name=f"job-{job_id}").start()


def create_job(db: Session, job_type: str, params: dict, user_id: int | None, start: bool = True) -> DiscoveryJob:
    job = DiscoveryJob(job_type=JobType(job_type), params=params, status=JobStatus.QUEUED, created_by_id=user_id, checkpoint={})
    db.add(job)
    db.commit()
    if start:
        dispatch(job.id)
    return job


def request_pause(db: Session, job: DiscoveryJob) -> None:
    if job.status in (JobStatus.RUNNING, JobStatus.QUEUED):
        job.status = JobStatus.PAUSE_REQUESTED if job.status == JobStatus.RUNNING else JobStatus.PAUSED
        db.commit()


def request_stop(db: Session, job: DiscoveryJob) -> None:
    if job.status == JobStatus.RUNNING or job.status == JobStatus.PAUSE_REQUESTED:
        job.status = JobStatus.STOP_REQUESTED
    elif job.status in (JobStatus.QUEUED, JobStatus.PAUSED):
        job.status = JobStatus.STOPPED
        job.finished_at = datetime.now(timezone.utc)
    db.commit()


def resume(db: Session, job: DiscoveryJob) -> None:
    if job.status in (JobStatus.PAUSED, JobStatus.FAILED):
        job.status = JobStatus.QUEUED
        db.commit()
        dispatch(job.id)


def recover_interrupted_jobs(db: Session) -> int:
    """In local-thread mode, jobs marked running when the process died are moved to paused."""
    if get_settings().use_celery:
        return 0
    res = db.execute(update(DiscoveryJob).where(DiscoveryJob.status.in_(list(ACTIVE_JOB_STATUSES))).values(
        status=JobStatus.PAUSED, message="Interrupted by server restart — resume to continue from checkpoint"))
    db.commit()
    return res.rowcount or 0
