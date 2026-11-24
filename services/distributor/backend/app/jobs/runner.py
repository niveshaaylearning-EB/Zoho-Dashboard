"""Job lifecycle: create, dispatch (Celery or local thread), pause/resume/stop with checkpoints."""

import logging
import threading
import traceback
from datetime import datetime, timezone

from sqlalchemy import select, update
from sqlalchemy.orm import Session

from ..config import get_settings
from ..db import SessionLocal
from ..enums import ACTIVE_JOB_STATUSES, JobStatus, JobType
from ..models import DiscoveryJob, JobEvent

log = logging.getLogger(__name__)


class JobInterrupted(Exception):
    pass


class JobContext:
    """Handed to handlers. Owns a DB session; commits after each unit so progress is durable."""

    def __init__(self, job_id: int):
        self.job_id = job_id
        self.db: Session = SessionLocal()
        self.job: DiscoveryJob = self.db.get(DiscoveryJob, job_id)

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

    def checkpoint_and_check(self) -> None:
        """Commit progress, then honour pause/stop requests. Raises JobInterrupted to unwind the handler."""
        self.commit()
        status = self.db.scalar(select(DiscoveryJob.status).where(DiscoveryJob.id == self.job_id))
        self.db.refresh(self.job)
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
    from .handlers import HANDLERS

    ctx = JobContext(job_id)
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
        ctx.db.rollback()
        ctx.job = ctx.db.get(DiscoveryJob, job_id)
        ctx.job.status = JobStatus.FAILED
        ctx.job.finished_at = datetime.now(timezone.utc)
        ctx.job.message = f"{type(e).__name__}: {e}"[:1000]
        ctx.event(traceback.format_exc()[-3500:], level="error")
        ctx.commit()
        log.exception("Job %s failed", job_id)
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
