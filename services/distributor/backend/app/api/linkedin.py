"""LinkedIn people at a firm (via Apify, judged by Claude): status, the firm's page, and the people search.

Reading is open to every signed-in user; anything that spends money (an Apify run) or changes a firm's
LinkedIn page needs a manager (admins included). Every paid action is audit-logged with its cost.
"""

import threading
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from ..config import get_settings
from ..connectors import apify_linkedin
from ..connectors.apify_linkedin import ApifyError, BudgetExceeded, company_search_max_cost, employees_max_cost
from ..db import get_db
from ..enums import SourceKey
from ..models import Organization, User
from ..security import can_manage, current_user
from ..services import audit, governance
from ..services import linkedin_people as lp

router = APIRouter(prefix="/api")

# One LinkedIn action per firm at a time, so a double click can't pay twice.
_busy: set[int] = set()
_busy_lock = threading.Lock()
RECENT_DAYS = 7


class CompanyIn(BaseModel):
    url: str | None = Field(default=None, max_length=500)


class PeopleIn(BaseModel):
    groups: list[str] | None = Field(default=None, max_length=4)
    max_people: int | None = Field(default=None, ge=1, le=25)
    force: bool = False  # search again although this firm was searched in the last RECENT_DAYS days


def _org(db: Session, org_id: int) -> Organization:
    org = db.get(Organization, org_id)
    if not org:
        raise HTTPException(404, "Prospect not found")
    if org.merged_into_id:
        raise HTTPException(410, f"Merged into prospect {org.merged_into_id}")
    return org


def _ready(db: Session) -> apify_linkedin.ApifyLinkedIn:
    if not governance.source_enabled(db, SourceKey.LINKEDIN_APIFY):
        raise HTTPException(409, "LinkedIn via Apify is switched off in Settings → Data sources.")
    if not apify_linkedin.configured():
        raise HTTPException(503, "LinkedIn search isn't set up (APIFY_API_TOKEN is missing).")
    return apify_linkedin.get_client()


class _Hold:
    def __init__(self, org_id: int):
        self.org_id = org_id

    def __enter__(self):
        with _busy_lock:
            if self.org_id in _busy:
                raise HTTPException(409, "A LinkedIn search for this firm is already running. Wait for it to finish.")
            _busy.add(self.org_id)

    def __exit__(self, *exc):
        with _busy_lock:
            _busy.discard(self.org_id)


def _apify_failed(db: Session, user: User, org: Organization, action: str, e: ApifyError) -> HTTPException:
    """Keep the record of what a failed run cost, then report it."""
    audit.log(db, action, user.id, "organization", org.id, {"error": str(e)[:300], "cost_usd": round(e.cost_usd, 4)})
    db.commit()
    if isinstance(e, BudgetExceeded):
        return HTTPException(402, str(e))
    return HTTPException(502, f"LinkedIn search failed: {e}")


@router.get("/linkedin/status")
def status(db: Session = Depends(get_db), _: User = Depends(current_user)):
    s = get_settings()
    out = {
        "configured": apify_linkedin.configured(),
        "enabled": governance.source_enabled(db, SourceKey.LINKEDIN_APIFY),
        "claude": bool(s.anthropic_api_key),
        "groups": lp.groups_meta(),
        "people_per_firm": s.apify_people_per_firm,
        "max_people_limit": 25,
        "cost": {"company_search_max_usd": round(company_search_max_cost(5), 3),
                 "people_max_usd_per": {str(n): round(employees_max_cost(n), 3) for n in (5, 8, 10, 15, 20, 25)}},
        "budget": None,
        "budget_error": None,
    }
    if out["configured"]:
        db.commit()  # no connection held during the account read
        try:
            out["budget"] = apify_linkedin.get_client().budget()  # an account read; Apify doesn't charge for it
        except Exception as e:  # noqa: BLE001 — show the page anyway
            out["budget_error"] = str(e)[:200]
    return out


@router.post("/prospects/{org_id}/linkedin/company")
def set_company(org_id: int, body: CompanyIn, db: Session = Depends(get_db), user: User = Depends(can_manage)):
    """Choose (or paste) the firm's LinkedIn company page, or clear it. Free."""
    org = _org(db, org_id)
    try:
        lp.set_company(db, org, (body.url or "").strip() or None)
    except ValueError as e:
        raise HTTPException(400, str(e)) from e
    audit.log(db, "linkedin.company_set", user.id, "organization", org.id, {"url": org.linkedin_url})
    db.commit()
    db.refresh(org)
    return {"linkedin": lp.linkedin_block(org)}


@router.post("/prospects/{org_id}/linkedin/find-company")
def find_company(org_id: int, db: Session = Depends(get_db), user: User = Depends(can_manage)):
    """Search LinkedIn for the firm's page again (paid, a cent or so)."""
    org = _org(db, org_id)
    client = _ready(db)
    with _Hold(org.id):
        try:
            # Commits before the Apify run and the Claude call (idle), so the request holds no database
            # connection or lock while they run; the firm's page changes only once the search has answered.
            status_, cost = lp.find_company(db, org, client, idle=db.commit)
        except ApifyError as e:
            raise _apify_failed(db, user, org, "linkedin.find_company", e) from e
        audit.log(db, "linkedin.find_company", user.id, "organization", org.id,
                  {"status": status_, "url": org.linkedin_url, "cost_usd": round(cost, 4)})
        db.commit()
    db.refresh(org)
    return {"status": status_, "cost_usd": round(cost, 4), "linkedin": lp.linkedin_block(org)}


@router.post("/prospects/{org_id}/linkedin/people")
def find_people(org_id: int, body: PeopleIn, db: Session = Depends(get_db), user: User = Depends(can_manage)):
    """Find the firm's relevant people on LinkedIn (paid: finds the firm's page first if needed)."""
    org = _org(db, org_id)
    if org.linkedin_people_at and not body.force:
        at = org.linkedin_people_at if org.linkedin_people_at.tzinfo else org.linkedin_people_at.replace(tzinfo=timezone.utc)
        if datetime.now(timezone.utc) - at < timedelta(days=RECENT_DAYS):
            raise HTTPException(409, f"This firm was already searched on {at:%d %b %Y}. Search again anyway?")
    client = _ready(db)
    groups = lp.clean_groups(body.groups)
    with _Hold(org.id):
        try:
            res = lp.fetch_people(db, org, client, groups, body.max_people, idle=db.commit)
        except ApifyError as e:
            raise _apify_failed(db, user, org, "linkedin.people", e) from e
        audit.log(db, "linkedin.people", user.id, "organization", org.id,
                  {"status": res.status, "groups": groups, "max_people": body.max_people, "returned": res.returned,
                   "added": res.added, "updated": res.updated, "graded_by": res.graded_by, "cost_usd": round(res.cost_usd, 4)})
        db.commit()
    db.refresh(org)
    return {"result": {"status": res.status, "message": res.message, "cost_usd": round(res.cost_usd, 4), "returned": res.returned,
                       "added": res.added, "updated": res.updated, "not_relevant": res.not_relevant,
                       "other_company": res.other_company, "graded_by": res.graded_by},
            "linkedin": lp.linkedin_block(org)}
