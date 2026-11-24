from celery import Celery
from celery.schedules import crontab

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


@celery.task(name="niveshaay.run_job")
def run_job_task(job_id: int) -> None:
    from .runner import run_job

    run_job(job_id)


@celery.task(name="niveshaay.process_communications")
def process_communications() -> dict:
    from ..db import SessionLocal
    from ..services.communications import process_due

    with SessionLocal() as db:
        counts = process_due(db)
        db.commit()
        return counts


@celery.task(name="niveshaay.scheduled_job")
def scheduled_job(job_type: str, params: dict) -> None:
    from ..db import SessionLocal
    from .runner import create_job

    with SessionLocal() as db:
        create_job(db, job_type, {**params, "scheduled": True}, user_id=None)
