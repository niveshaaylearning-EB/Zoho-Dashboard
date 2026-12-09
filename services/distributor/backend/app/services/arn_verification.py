"""ARN verification against official or licensed sources only.

Sources of truth, in order:
1. AMFI directory exports imported by an administrator (amfi_import.py)
2. A licensed ARN data feed, if the firm has contracted one (ARN_FEED_URL/ARN_FEED_TOKEN)
3. Manual verification by a reviewer who checked amfiindia.com and recorded evidence

An ARN mentioned on a firm's website is only a *claim* until one of the above confirms it.
"""

from datetime import date, datetime, timezone

import httpx
import pandas as pd
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import get_settings
from ..enums import ArnStatus, SourceKey
from ..models import DistributorRegistration, Organization, SourceEvidence, VerificationHistory
from . import usage
from .normalization import normalize_arn, normalize_name, guess_holder_type, parse_date
from .org_batch import OrgBatch

AMFI_URL = "https://www.amfiindia.com/locate-distributor"
STATUS_RANK = {ArnStatus.VERIFIED_ACTIVE: 5, ArnStatus.VERIFIED_EXPIRED: 4, ArnStatus.SUSPENDED: 3,
               ArnStatus.NOT_FOUND: 2, ArnStatus.PENDING: 1, ArnStatus.NOT_APPLICABLE: 0}


def _aware(dt: datetime) -> datetime:
    """SQLite returns naive datetimes for stored rows; treat them as UTC so they compare with fresh ones."""
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def status_from_validity(valid_till: date | None, raw_status: str | None = None) -> ArnStatus:
    s = (raw_status or "").lower()
    if any(k in s for k in ("suspend", "terminat", "cancel", "debar", "invalid")):
        return ArnStatus.SUSPENDED
    if "expir" in s:
        return ArnStatus.VERIFIED_EXPIRED
    if valid_till is not None:
        return ArnStatus.VERIFIED_ACTIVE if valid_till >= date.today() else ArnStatus.VERIFIED_EXPIRED
    if "active" in s or "valid" in s:
        return ArnStatus.VERIFIED_ACTIVE
    # Listed in the directory but no validity date: the AMFI lookup also lists lapsed ARNs, so don't claim active.
    return ArnStatus.PENDING


def set_registration_status(db: Session, reg: DistributorRegistration, status: str, method: str, evidence: str,
                            source_url: str | None, user_id: int | None = None) -> bool:
    prev = reg.arn_status
    reg.arn_status = status
    reg.last_verified_at = datetime.now(timezone.utc)
    reg.verification_evidence = evidence
    db.add(VerificationHistory(
        organization_id=reg.organization_id, entity_type="registration", entity_id=reg.id, kind="arn",
        status=status, previous_status=prev, method=method, evidence=evidence, source_url=source_url, verified_by_id=user_id,
    ))
    return prev != status


def claimed_arns(db: Session, org_id: int, batch: OrgBatch | None = None) -> list[str]:
    if batch is not None:
        return batch.claimed_arns(org_id)
    rows = db.scalars(select(SourceEvidence.field_value).where(
        SourceEvidence.organization_id == org_id, SourceEvidence.field_name == "claimed_arn")).all()
    return sorted({r for r in rows if r})


def _registration(db: Session, arn: str, batch: OrgBatch | None) -> DistributorRegistration | None:
    if batch is not None:
        return batch.registration(arn)
    return db.scalar(select(DistributorRegistration).where(DistributorRegistration.arn == arn))


def sync_org_status(db: Session, org: Organization, user_id: int | None = None, batch: OrgBatch | None = None) -> str:
    """Derive the organization's ARN status from its linked official registrations (from the batch, if given)."""
    if batch is not None:
        regs = batch.regs(org.id)
    else:
        regs = list(db.scalars(select(DistributorRegistration).where(DistributorRegistration.organization_id == org.id)
                               .order_by(DistributorRegistration.id)))
    prev = org.arn_status
    if regs:
        new = max((ArnStatus(r.arn_status) for r in regs), key=lambda s: STATUS_RANK[s])
        stamps = [_aware(r.last_verified_at) for r in regs if r.last_verified_at]
        org.last_verified_at = max(stamps) if stamps else org.last_verified_at
    elif org.arn_status in (ArnStatus.NOT_APPLICABLE, ArnStatus.NOT_FOUND):
        new = ArnStatus(org.arn_status)  # set deliberately by a reviewer or feed lookup
    else:
        new = ArnStatus.PENDING
    if new != prev:
        org.arn_status = new
        db.add(VerificationHistory(
            organization_id=org.id, entity_type="organization", entity_id=org.id, kind="arn", status=new,
            previous_status=prev, method="derived_from_registrations",
            evidence=", ".join(f"{r.arn}={r.arn_status}" for r in regs) or "No official registration linked",
            source_url=AMFI_URL, verified_by_id=user_id,
        ))
    return new


def link_claimed_arns(db: Session, org: Organization, batch: OrgBatch | None = None) -> int:
    linked = 0
    for arn in claimed_arns(db, org.id, batch):
        reg = _registration(db, arn, batch)
        if reg and reg.organization_id is None:
            reg.organization_id = org.id
            if batch is not None:
                batch.link_registration(org.id, reg)
            linked += 1
    return linked


def feed_lookup(db: Session, arn: str) -> DistributorRegistration | None:
    """Query a licensed ARN feed. Expected JSON: {arn, name, status, valid_from, valid_till, city, state}.
    Returns None if no feed is configured. Records NOT_FOUND only when the feed answers authoritatively."""
    s = get_settings()
    if not s.arn_feed_url or not s.arn_feed_token:
        return None
    resp = httpx.get(s.arn_feed_url, params={"arn": arn}, headers={"Authorization": f"Bearer {s.arn_feed_token}"}, timeout=20)
    usage.record(db, "arn_feed", 1, 0.0)
    if resp.status_code == 404:
        return None
    resp.raise_for_status()
    data = resp.json()
    reg = db.scalar(select(DistributorRegistration).where(DistributorRegistration.arn == arn))
    if reg is None:
        reg = DistributorRegistration(arn=arn, registered_name=data.get("name") or arn,
                                      normalized_name=normalize_name(data.get("name")),
                                      holder_type=guess_holder_type(data.get("name") or ""))
        db.add(reg)
        db.flush()
    reg.valid_till = parse_date(data.get("valid_till"))
    reg.valid_from = parse_date(data.get("valid_from"))
    reg.city, reg.state = data.get("city") or reg.city, data.get("state") or reg.state
    reg.verification_source = f"Licensed ARN feed ({s.arn_feed_url})"
    set_registration_status(db, reg, status_from_validity(reg.valid_till, data.get("status")), "licensed_feed",
                            f"Feed response status={data.get('status')} valid_till={data.get('valid_till')}", s.arn_feed_url)
    db.add(SourceEvidence(registration_id=reg.id, source_key=SourceKey.ARN_FEED, source_url=s.arn_feed_url,
                          field_name="arn_record", field_value=str(data)[:2000]))
    return reg


def recheck_expiry(db: Session) -> int:
    """Periodic recheck: registrations whose validity date has passed become Verified Expired."""
    changed = 0
    for reg in db.scalars(select(DistributorRegistration).where(
            DistributorRegistration.arn_status == ArnStatus.VERIFIED_ACTIVE,
            DistributorRegistration.valid_till.is_not(None),
            DistributorRegistration.valid_till < date.today())):
        set_registration_status(db, reg, ArnStatus.VERIFIED_EXPIRED, "validity_date_recheck",
                                f"Validity date {reg.valid_till} has passed", reg.verification_source)
        changed += 1
    return changed


def verify_org(db: Session, org: Organization, batch: OrgBatch | None = None) -> str:
    """Link the firm's claimed ARNs to official registrations, then derive its ARN status. With a batch
    (the batch jobs) everything is read from it and nothing is flushed here."""
    link_claimed_arns(db, org, batch)
    for arn in claimed_arns(db, org.id, batch):
        reg = _registration(db, arn, batch)
        if reg is None:
            reg = feed_lookup(db, arn)  # None unless a licensed ARN feed is configured
            if reg is not None:
                if batch is not None:
                    batch.add_registration(reg)
                if reg.organization_id is None:
                    reg.organization_id = org.id
                    if batch is not None:
                        batch.link_registration(org.id, reg)
    if batch is None:
        db.flush()
    return sync_org_status(db, org, batch=batch)


def manual_verify(db: Session, org: Organization, arn: str | None, status: str, evidence: str,
                  source_url: str | None, user_id: int, registered_name: str | None = None,
                  valid_till: date | None = None) -> None:
    """Reviewer checked an official source by hand and records the result with evidence."""
    status = ArnStatus(status)
    if arn:
        arn = normalize_arn(arn)
        if not arn:
            raise ValueError("Invalid ARN format")
        reg = db.scalar(select(DistributorRegistration).where(DistributorRegistration.arn == arn))
        if reg is None:
            if status in (ArnStatus.NOT_FOUND, ArnStatus.NOT_APPLICABLE):
                reg = None
            else:
                name = registered_name or org.name
                reg = DistributorRegistration(arn=arn, registered_name=name, normalized_name=normalize_name(name),
                                              holder_type=guess_holder_type(name), organization_id=org.id)
                db.add(reg)
                db.flush()
        if reg is not None:
            reg.organization_id = reg.organization_id or org.id
            if valid_till:
                reg.valid_till = valid_till
            reg.verification_source = f"Manual verification ({source_url or AMFI_URL})"
            set_registration_status(db, reg, status, "manual", evidence, source_url or AMFI_URL, user_id)
    if status in (ArnStatus.NOT_FOUND, ArnStatus.NOT_APPLICABLE) and not db.scalar(
            select(DistributorRegistration.id).where(DistributorRegistration.organization_id == org.id)):
        prev = org.arn_status
        org.arn_status = status
        org.last_verified_at = datetime.now(timezone.utc)
        db.add(VerificationHistory(organization_id=org.id, entity_type="organization", entity_id=org.id, kind="arn",
                                   status=status, previous_status=prev, method="manual", evidence=evidence,
                                   source_url=source_url or AMFI_URL, verified_by_id=user_id))
    else:
        sync_org_status(db, org, user_id)
    db.flush()
