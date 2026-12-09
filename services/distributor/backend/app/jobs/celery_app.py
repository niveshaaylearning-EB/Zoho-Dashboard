from celery import Celery
from celery.schedules import crontab
from celery.signals import beat_init, worker_init

from ..config import get_settings

settings = get_settings()
celery = Celery("niveshaay", broker=settings.redis_url, backend=settings.redis_url)
celery.conf.update(task_acks_late=True, worker_prefetch_multiplier=1, timezone="Asia/Kolkata")

# Periodic maintenance: ARN validity recheck, Places cache purge, retention.
celery.conf.beat_schedule = {
    "arn-recheck-daily": {"task": "niveshaay.scheduled_job", "schedule": crontab(hour=2, minute=0), "args": ("verify_arn", {})},
    "places-purge-daily": {"task": "niveshaay.scheduled_job", "schedule": crontab(hour=3, minute=0), "args": ("purge_expired_places", {})},
    "communications-every-minute": {"task": "niveshaay.process_communications", "schedule": 60.0},
    "retention-weekly": {"task": "niveshaay.scheduled_job", "schedule": crontab(hour=4, minute=0, day_of_week=0), "args": ("retention", {})},
}


@worker_init.connect
@beat_init.connect
def _refuse_with_postgresql(**_) -> None:
    """A worker or beat on PostgreSQL would go past the engine's connection budget (see main.check_deployment)."""
    from ..main import CELERY_REFUSED

    if not get_settings().is_sqlite:
        raise SystemExit(CELERY_REFUSED)


@celery.task(name="niveshaay.run_job")
def run_job_task(job_id: int) -> None:
    from .runner import run_job

    run_job(job_id)


@celery.task(name="niveshaay.process_communications")
def process_communications() -> dict:
    from ..services.communications import process_due

    return process_due()  # its own connection; one pass at a time across workers (PostgreSQL advisory lock)


@celery.task(name="niveshaay.scheduled_job")
def scheduled_job(job_type: str, params: dict) -> None:
    from ..db import BackgroundSessionLocal
    from .runner import create_job

    with BackgroundSessionLocal() as db:
        create_job(db, job_type, {**params, "scheduled": True}, user_id=None)
