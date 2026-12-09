"""Per-provider daily API request/cost accounting used for quotas and budget limits.

Several sessions spend at once (API requests, a job, the sender), so a spend is one atomic statement:
INSERT ... ON CONFLICT (provider, day) DO UPDATE adding to the row, never a read-modify-write through an
ORM object (two sessions would both insert the day's first row, or write back totals from a stale copy).
Reads select the columns afresh for the same reason."""

from datetime import date

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session

from ..models import ApiUsage


def record(db: Session, provider: str, requests: int = 1, cost_usd: float = 0.0) -> None:
    """Add to today's count for a provider (in the caller's transaction)."""
    insert = pg_insert if db.get_bind().dialect.name == "postgresql" else sqlite_insert
    t = ApiUsage.__table__
    stmt = insert(t).values(provider=provider, day=date.today(), requests=requests, cost_usd=cost_usd)
    db.execute(stmt.on_conflict_do_update(index_elements=[t.c.provider, t.c.day],
                                          set_={"requests": t.c.requests + stmt.excluded.requests,
                                                "cost_usd": t.c.cost_usd + stmt.excluded.cost_usd}))


def today(db: Session, provider: str) -> tuple[int, float]:
    row = db.execute(select(ApiUsage.requests, ApiUsage.cost_usd)
                     .where(ApiUsage.provider == provider, ApiUsage.day == date.today())).first()
    return (row.requests, row.cost_usd) if row else (0, 0.0)


def within_limit(db: Session, provider: str, daily_request_limit: int) -> bool:
    return today(db, provider)[0] < daily_request_limit


def within_budget(db: Session, provider: str, daily_budget_usd: float) -> bool:
    return today(db, provider)[1] < daily_budget_usd
