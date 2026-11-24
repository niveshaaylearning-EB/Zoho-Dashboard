"""Compliance and data-governance helpers: suppression, Places cache expiry, retention, settings."""

from datetime import datetime, timedelta, timezone

from sqlalchemy import delete, or_, select
from sqlalchemy.orm import Session

from ..enums import PipelineStatus, ReviewStatus, SourceKey
from ..models import AppSetting, BusinessContact, BusinessLocation, DataSource, JobEvent, Organization, SourceEvidence, SuppressionRecord
from . import audit
from .normalization import normalize_arn, normalize_email, normalize_phone, registered_domain

DEFAULT_SETTINGS: dict[str, dict] = {
    "outreach": {"bulk_outreach_enabled": False, "approved_by": None, "approved_at": None,
                 "note": "Bulk outreach requires compliance approval. Individual RM outreach is logged per prospect."},
    "retention": {"rejected_record_days": 90, "unengaged_record_days": 730, "job_event_days": 180},
    "verification": {"require_review_before_outreach": True, "auto_queue_low_confidence": True},
}


def get_setting(db: Session, key: str) -> dict:
    row = db.get(AppSetting, key)
    return {**DEFAULT_SETTINGS.get(key, {}), **(row.value if row else {})}


def put_setting(db: Session, key: str, value: dict, user_id: int) -> dict:
    row = db.get(AppSetting, key)
    merged = {**get_setting(db, key), **value}
    if row is None:
        db.add(AppSetting(key=key, value=merged, updated_by_id=user_id))
    else:
        row.value, row.updated_by_id = merged, user_id
    audit.log(db, "settings.update", user_id, "setting", key, value)
    return merged


def normalize_suppression(kind: str, value: str) -> str | None:
    if kind == "email":
        return normalize_email(value)
    if kind == "phone":
        return normalize_phone(value)
    if kind == "domain":
        return registered_domain(value)
    if kind == "arn":
        return normalize_arn(value)
    if kind == "organization":
        return value.strip() if value.strip().isdigit() else None
    return None


def is_suppressed(db: Session, org: Organization) -> list[str]:
    """Reasons this organization must not be contacted (empty list = not suppressed)."""
    reasons = []
    if org.do_not_contact:
        reasons.append("Marked Do Not Contact")
    checks = [("organization", str(org.id))]
    if org.domain:
        checks.append(("domain", org.domain))
    for c in org.contacts:
        if c.contact_type in ("email", "phone"):
            checks.append((c.contact_type, c.normalized_value))
    for r in org.registrations:
        checks.append(("arn", r.arn))
    if not checks:
        return reasons
    rows = db.scalars(select(SuppressionRecord).where(or_(*[
        (SuppressionRecord.kind == k) & (SuppressionRecord.value == v) for k, v in checks]))).all()
    reasons += [f"Suppression list ({r.kind}: {r.value}) — {r.reason}" for r in rows]
    return reasons


def suppressed_ids(db: Session, orgs: list[Organization]) -> set[int]:
    """Bulk form of is_suppressed for exports: one query for the suppression list instead of one per organization."""
    entries = set(db.execute(select(SuppressionRecord.kind, SuppressionRecord.value)).tuples())
    out = set()
    for org in orgs:
        checks = {("organization", str(org.id)), ("domain", org.domain)}
        checks |= {(c.contact_type, c.normalized_value) for c in org.contacts if c.contact_type in ("email", "phone")}
        checks |= {("arn", r.arn) for r in org.registrations}
        if org.do_not_contact or checks & entries:
            out.add(org.id)
    return out


def apply_suppression_to_matches(db: Session, rec: SuppressionRecord) -> int:
    """Flag all organizations matching a new suppression entry as Do Not Contact."""
    q = select(Organization).where(Organization.merged_into_id.is_(None))
    if rec.kind == "organization":
        q = q.where(Organization.id == int(rec.value))
    elif rec.kind == "domain":
        q = q.where(Organization.domain == rec.value)
    elif rec.kind in ("email", "phone"):
        q = q.join(BusinessContact).where(BusinessContact.contact_type == rec.kind, BusinessContact.normalized_value == rec.value)
    elif rec.kind == "arn":
        from ..models import DistributorRegistration
        q = q.join(DistributorRegistration).where(DistributorRegistration.arn == rec.value)
    n = 0
    for org in db.scalars(q).unique():
        org.do_not_contact = True
        org.pipeline_status = PipelineStatus.DO_NOT_CONTACT
        n += 1
    return n


def purge_expired_places_content(db: Session) -> dict:
    """Remove Places-derived content past its cache window unless corroborated by another source.
    Place IDs and Maps URLs are retained (permitted indefinitely) so content can be re-fetched."""
    now = datetime.now(timezone.utc)
    stats = {"contacts_removed": 0, "addresses_cleared": 0, "evidence_removed": 0}
    for c in db.scalars(select(BusinessContact).where(BusinessContact.expires_at.is_not(None), BusinessContact.expires_at < now)):
        db.delete(c)
        stats["contacts_removed"] += 1
    for loc in db.scalars(select(BusinessLocation).where(
            BusinessLocation.places_content_expires_at.is_not(None), BusinessLocation.places_content_expires_at < now)):
        loc.address = loc.normalized_address = None
        loc.business_status = None
        loc.places_content_expires_at = None
        stats["addresses_cleared"] += 1
    res = db.execute(delete(SourceEvidence).where(
        SourceEvidence.source_key == SourceKey.GOOGLE_PLACES, SourceEvidence.expires_at.is_not(None),
        SourceEvidence.expires_at < now, SourceEvidence.field_name != "name"))
    stats["evidence_removed"] = res.rowcount or 0
    audit.log(db, "governance.places_purge", None, details=stats)
    return stats


def apply_retention(db: Session) -> dict:
    """Delete rejected records past retention, and stale unengaged records never contacted."""
    cfg = get_setting(db, "retention")
    now = datetime.now(timezone.utc)
    stats = {"rejected_deleted": 0, "unengaged_deleted": 0, "job_events_deleted": 0}
    rejected_cutoff = now - timedelta(days=int(cfg["rejected_record_days"]))
    unengaged_cutoff = now - timedelta(days=int(cfg["unengaged_record_days"]))
    for org in db.scalars(select(Organization).where(Organization.review_status == ReviewStatus.REJECTED,
                                                     Organization.updated_at < rejected_cutoff)):
        db.delete(org)
        stats["rejected_deleted"] += 1
    for org in db.scalars(select(Organization).where(
            Organization.pipeline_status.in_([PipelineStatus.NEW, PipelineStatus.VERIFICATION_PENDING]),
            Organization.last_contacted_at.is_(None), Organization.updated_at < unengaged_cutoff)):
        db.delete(org)
        stats["unengaged_deleted"] += 1
    res = db.execute(delete(JobEvent).where(JobEvent.created_at < now - timedelta(days=int(cfg["job_event_days"]))))
    stats["job_events_deleted"] = res.rowcount or 0
    audit.log(db, "governance.retention", None, details={**stats, "policy": cfg})
    return stats


def source_enabled(db: Session, key: str) -> bool:
    row = db.scalar(select(DataSource).where(DataSource.key == key))
    return row is None or row.is_enabled
