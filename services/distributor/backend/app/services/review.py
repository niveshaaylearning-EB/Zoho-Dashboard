"""Decides which prospects need a human in the Verification Queue, and why."""

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from ..enums import ArnStatus, ContactStatus, DistributorCategory, PipelineStatus, ReviewStatus
from ..models import DuplicateCandidate, Organization
from .org_batch import OrgBatch, load_evidence


def refresh_review_reasons(db: Session, org: Organization, batch: OrgBatch | None = None) -> list[str]:
    """With a batch (the batch jobs) the firm's evidence and duplicate candidates are read from it."""
    reasons: list[str] = []
    evidence = batch.evidence(org.id) if batch is not None else load_evidence(db, org.id)
    claimed = any(e.field_name == "claimed_arn" for e in evidence)
    if claimed and org.arn_status == ArnStatus.PENDING:
        reasons.append("ARN claimed on website but not yet confirmed by an official source")
    if org.arn_status == ArnStatus.VERIFIED_EXPIRED:
        reasons.append("ARN expired")
    if org.arn_status == ArnStatus.SUSPENDED:
        reasons.append("ARN suspended/terminated")
    if org.contact_status in (ContactStatus.UNVERIFIED, ContactStatus.INVALID):
        reasons.append("No usable business contact")
    if not org.categories or org.category == DistributorCategory.UNCLASSIFIED:
        reasons.append("Distributor category not determined")
    sources = {e.source_key for e in evidence}
    if len(sources) <= 1:
        reasons.append("Single-source record (identity not corroborated)")
    if any(c.data_subject == "individual_professional" for c in org.contacts):
        reasons.append("Contacts belong to an individual ARN holder — confirm business use before outreach")
    if batch is not None:
        dup = batch.has_pending_duplicate(org.id)
    else:
        dup = db.scalar(select(DuplicateCandidate.id).where(
            DuplicateCandidate.status == "pending",
            or_(DuplicateCandidate.org_a_id == org.id, DuplicateCandidate.org_b_id == org.id)).limit(1))
    if dup:
        reasons.append("Possible duplicate pending review")
    org.review_reasons = reasons

    if org.review_status == ReviewStatus.PENDING and org.pipeline_status in (PipelineStatus.NEW, PipelineStatus.VERIFICATION_PENDING):
        org.pipeline_status = PipelineStatus.VERIFICATION_PENDING if reasons else PipelineStatus.NEW
    return reasons
