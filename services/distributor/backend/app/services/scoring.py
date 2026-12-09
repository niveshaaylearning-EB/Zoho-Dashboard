"""Deterministic, explainable 100-point lead score (spec section 7).

Each component is capped at its maximum; every point awarded is recorded in the rationale so
reviewers can see exactly why a prospect scored what it did.

A firm has one current LeadScore row (is_current), updated in place on every re-score. Older rows are
history from versions that added a row per re-score; they are kept but only read for the latest override.
"""

from datetime import date, datetime, timedelta, timezone

from sqlalchemy import select, update
from sqlalchemy.orm import Session

from ..enums import ArnStatus, ContactStatus, DistributorCategory, Priority, Product, ReviewStatus
from ..models import DistributorRegistration, LeadScore, Organization
from .org_batch import OrgBatch, load_evidence

MAX = {"products": 30, "identity": 25, "contact": 20, "activity": 15, "fit": 10}

PRODUCT_POINTS = {
    Product.MUTUAL_FUNDS: 10,
    Product.PMS: 8,
    Product.AIF: 8,
    Product.MULTI_PRODUCT: 6,
    Product.EQUITY_ADVISORY: 4,
    Product.BROKING: 2,
    Product.INSURANCE: 1,
}

HIGH_FIT_CATEGORIES = {
    DistributorCategory.PMS_DISTRIBUTOR, DistributorCategory.AIF_DISTRIBUTOR, DistributorCategory.WEALTH_MGMT,
    DistributorCategory.MULTI_PRODUCT, DistributorCategory.INDEPENDENT_WEALTH_ADVISOR,
}
MID_FIT_CATEGORIES = {DistributorCategory.MFD, DistributorCategory.IFA, DistributorCategory.PRODUCT_DISTRIBUTION}

PHONE_POINTS = {ContactStatus.MANUALLY_CONFIRMED: 8, ContactStatus.PUBLICLY_LISTED: 7, ContactStatus.FORMAT_VALIDATED: 3}
EMAIL_POINTS = {ContactStatus.MANUALLY_CONFIRMED: 8, ContactStatus.DELIVERABILITY_CHECKED: 8,
                ContactStatus.PUBLICLY_LISTED: 6, ContactStatus.FORMAT_VALIDATED: 2}


def priority_for(score: int | None) -> str | None:
    if score is None:
        return None
    if score >= 80:
        return Priority.HIGH
    if score >= 60:
        return Priority.MEDIUM
    return Priority.LOW


class _Acc:
    def __init__(self, cap: int):
        self.cap, self.points, self.lines = cap, 0, []

    def add(self, pts: int, why: str):
        if pts:
            self.points += pts
            self.lines.append(f"+{pts}: {why}")

    @property
    def total(self) -> int:
        return min(self.points, self.cap)


def compute(db: Session, org: Organization, batch: OrgBatch | None = None) -> LeadScore:
    """Score the firm and store it on its current LeadScore row (in place; a row is added only when the firm has
    none). With a batch (the batch jobs) everything is read from it and nothing is flushed: the job's commit
    writes it. Without one, the firm's data is queried and the result flushed."""
    if batch is not None:
        evidence, regs = batch.evidence(org.id), batch.regs(org.id)
    else:
        evidence = load_evidence(db, org.id)
        regs = list(db.scalars(select(DistributorRegistration).where(DistributorRegistration.organization_id == org.id)
                               .order_by(DistributorRegistration.id)))

    products = _Acc(MAX["products"])
    for p in sorted(org.products, key=lambda x: -PRODUCT_POINTS.get(Product(x.product), 0)):
        if p.confidence >= 0.5:
            products.add(PRODUCT_POINTS.get(Product(p.product), 0), f"Sells {p.product} ({p.method} evidence)")
    if not products.lines:
        products.lines.append("0: No product evidence yet — run website enrichment/classification")

    identity = _Acc(MAX["identity"])
    arn = ArnStatus(org.arn_status)
    if arn == ArnStatus.VERIFIED_ACTIVE:
        identity.add(12, "ARN verified active against official source")
    elif arn == ArnStatus.VERIFIED_EXPIRED:
        identity.add(4, "ARN found in official source but expired")
    elif arn == ArnStatus.NOT_APPLICABLE:
        identity.add(4, "ARN not applicable to business model")
    if org.domain and any(e.field_name == "website" for e in evidence):
        identity.add(5, f"Own business website ({org.domain})")
    if any(l.google_place_id for l in org.locations):
        identity.add(4, "Google Maps business listing")
    sources = {e.source_key for e in evidence if e.field_name in ("name", "website", "claimed_arn", "address")}
    if len(sources) >= 2:
        identity.add(4, f"Identity corroborated by {len(sources)} independent sources")
    if org.review_status == ReviewStatus.APPROVED:
        identity.add(4, "Identity approved by a reviewer")

    contact = _Acc(MAX["contact"])
    phone_best = max((PHONE_POINTS.get(ContactStatus(c.verification_status), 0) for c in org.contacts if c.contact_type == "phone"), default=0)
    contact.add(phone_best, "Business phone (best verification level)")
    email_best = 0
    for c in org.contacts:
        if c.contact_type == "email":
            pts = EMAIL_POINTS.get(ContactStatus(c.verification_status), 0)
            if (c.verification_detail or {}).get("free_mail"):
                pts = max(0, pts - 1)
            email_best = max(email_best, pts)
    contact.add(email_best, "Business email (best verification level)")
    if any(c.contact_type == "person" and c.designation for c in org.contacts):
        contact.add(4, "Named contact person with designation")
    if not contact.lines:
        contact.lines.append("0: No verified business contact")

    activity = _Acc(MAX["activity"])
    today = date.today()
    if any(r.arn_status == ArnStatus.VERIFIED_ACTIVE and (r.valid_till is None or r.valid_till >= today) for r in regs):
        activity.add(5, "Registration currently valid")
    if any((l.business_status or "").upper() == "OPERATIONAL" for l in org.locations):
        activity.add(4, "Listing marked operational")
    recent = datetime.now(timezone.utc) - timedelta(days=180)
    if any(e.field_name == "website_reachable" and _aware(e.captured_at) >= recent for e in evidence):
        activity.add(4, "Website reachable within last 180 days")
    if org.activity_status == "active":
        activity.add(2, "Content indicates active operations")
    elif org.activity_status == "likely_active":
        activity.add(1, "Content suggests likely active operations")

    fit = _Acc(MAX["fit"])
    if org.city_id:
        fit.add(3, f"Located in target metro ({org.city_name})")
    cats = {DistributorCategory(c) for c in (org.categories or []) if c in DistributorCategory._value2member_map_}
    if cats & HIGH_FIT_CATEGORIES:
        fit.add(4, "Category aligned with PMS/AIF/wealth distribution")
    elif cats & MID_FIT_CATEGORIES:
        fit.add(3, "Mutual fund / IFA distribution category")
    if org.relevance == "high":
        fit.add(3, "Classified as high relevance for Niveshaay")
    elif org.relevance == "medium":
        fit.add(2, "Classified as medium relevance for Niveshaay")

    if batch is not None:
        current_rows, latest_override = batch.current_scores(org.id), batch.latest_override(org.id)
    else:
        current_rows = list(db.scalars(select(LeadScore).where(LeadScore.organization_id == org.id, LeadScore.is_current.is_(True))
                                       .order_by(LeadScore.id)))
        latest_override = db.scalar(select(LeadScore).where(LeadScore.organization_id == org.id, LeadScore.override_score.is_not(None))
                                    .order_by(LeadScore.id.desc()).limit(1))
    for stale in current_rows[:-1]:  # one current row per firm (older versions could leave two)
        stale.is_current = False
    score = current_rows[-1] if current_rows else None
    if score is None:
        score = LeadScore(organization_id=org.id, is_current=True)
        db.add(score)
        if batch is not None:
            batch.set_current_score(org.id, score)
    total = products.total + identity.total + contact.total + activity.total + fit.total
    score.total, score.products_score, score.identity_score = total, products.total, identity.total
    score.contact_score, score.activity_score, score.fit_score = contact.total, activity.total, fit.total
    score.rationale = [
        {"component": "Relevant financial products", "score": products.total, "max": MAX["products"], "details": products.lines},
        {"component": "Identity & registration verification", "score": identity.total, "max": MAX["identity"], "details": identity.lines},
        {"component": "Contact information quality", "score": contact.total, "max": MAX["contact"], "details": contact.lines},
        {"component": "Active business evidence", "score": activity.total, "max": MAX["activity"], "details": activity.lines},
        {"component": "Strategic fit", "score": fit.total, "max": MAX["fit"], "details": fit.lines},
    ]
    score.computed_at = datetime.now(timezone.utc)
    # Overrides survive recomputation until an admin clears them: the score carries the latest override on
    # record (normally already its own; set_override(None) clears them on every row).
    if latest_override is not None and latest_override is not score:
        score.override_score = latest_override.override_score
        score.override_reason = latest_override.override_reason
        score.overridden_by_id = latest_override.overridden_by_id
        score.overridden_at = latest_override.overridden_at
    effective = score.override_score if score.override_score is not None else total
    org.lead_score = effective
    org.lead_priority = priority_for(effective)
    _refresh_identity_status(org, identity.total)
    if batch is None:
        db.flush()
    return score


def _refresh_identity_status(org: Organization, identity_points: int) -> None:
    from ..enums import IdentityStatus

    if org.arn_status == ArnStatus.VERIFIED_ACTIVE or org.review_status == ReviewStatus.APPROVED or identity_points >= 15:
        org.identity_status = IdentityStatus.VERIFIED
    elif identity_points >= 5:
        org.identity_status = IdentityStatus.PARTIALLY_VERIFIED
    else:
        org.identity_status = IdentityStatus.UNVERIFIED


def _aware(dt: datetime) -> datetime:
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def set_override(db: Session, org: Organization, score: int | None, reason: str, user_id: int) -> LeadScore:
    current = db.scalar(select(LeadScore).where(LeadScore.organization_id == org.id, LeadScore.is_current.is_(True))
                        .order_by(LeadScore.id.desc()).limit(1))
    if current is None:
        current = compute(db, org)
    current.override_score = score
    current.override_reason = reason if score is not None else None
    current.overridden_by_id = user_id if score is not None else None
    current.overridden_at = datetime.now(timezone.utc) if score is not None else None
    if score is None:
        # Clearing: drop overrides from history so recompute won't resurrect them.
        db.execute(update(LeadScore).where(LeadScore.organization_id == org.id).values(override_score=None))
    effective = score if score is not None else current.total
    org.lead_score = effective
    org.lead_priority = priority_for(effective)
    db.flush()
    return current
