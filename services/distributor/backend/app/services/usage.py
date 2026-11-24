"""Per-provider daily API request/cost accounting used for quotas and budget limits."""

from datetime import date

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..models import ApiUsage


def _row(db: Session, provider: str) -> ApiUsage:
    today = date.today()
    row = db.scalar(select(ApiUsage).where(ApiUsage.provider == provider, ApiUsage.day == today))
    if row is None:
        row = ApiUsage(provider=provider, day=today, requests=0, cost_usd=0.0)
        db.add(row)
        db.flush()
    return row


def record(db: Session, provider: str, requests: int = 1, cost_usd: float = 0.0) -> None:
    row = _row(db, provider)
    row.requests += requests
    row.cost_usd += cost_usd


def today(db: Session, provider: str) -> tuple[int, float]:
    row = db.scalar(select(ApiUsage).where(ApiUsage.provider == provider, ApiUsage.day == date.today()))
    return (row.requests, row.cost_usd) if row else (0, 0.0)


def within_limit(db: Session, provider: str, daily_request_limit: int) -> bool:
    return today(db, provider)[0] < daily_request_limit


def within_budget(db: Session, provider: str, daily_budget_usd: float) -> bool:
    return today(db, provider)[1] < daily_budget_usd
