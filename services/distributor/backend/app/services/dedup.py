"""Batch duplicate detection and merge.

Ingest already resolves exact matches (place id, ARN, domain, phone, email, name+city). This pass
finds the fuzzy remainder: near-identical names in the same metro, shared contacts across records,
and similar addresses. Candidates go to a review screen; nothing is merged automatically.
"""

from collections import defaultdict
from datetime import datetime, timezone

from rapidfuzz import fuzz
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from ..models import (
    BusinessContact,
    BusinessLocation,
    DistributorRegistration,
    DuplicateCandidate,
    LeadScore,
    Organization,
    ProductSpecialization,
    RMAssignment,
    SalesActivity,
    SourceEvidence,
    VerificationHistory,
)
from . import audit

NAME_THRESHOLD = 90
ADDRESS_THRESHOLD = 85


def _pair(a: int, b: int) -> tuple[int, int]:
    return (a, b) if a < b else (b, a)


def detect_duplicates(db: Session, city_id: int | None = None, progress=None) -> int:
    q = select(Organization).where(Organization.merged_into_id.is_(None))
    if city_id:
        q = q.where(Organization.city_id == city_id)
    orgs = list(db.scalars(q))
    by_id = {o.id: o for o in orgs}
    reasons: dict[tuple[int, int], list[str]] = defaultdict(list)
    scores: dict[tuple[int, int], float] = defaultdict(float)

    # 1. Shared phone/email/domain across distinct live orgs.
    contact_index: dict[tuple[str, str], set[int]] = defaultdict(set)
    for c in db.scalars(select(BusinessContact).where(BusinessContact.contact_type.in_(["phone", "email"]))):
        if c.organization_id in by_id:
            contact_index[(c.contact_type, c.normalized_value)].add(c.organization_id)
    for o in orgs:
        if o.domain:
            contact_index[("domain", o.domain)].add(o.id)
    for (kind, value), ids in contact_index.items():
        ids = sorted(ids)
        if 1 < len(ids) <= 20:  # very common values (e.g. a shared call-centre line) are not identity signals
            for i in range(len(ids)):
                for j in range(i + 1, len(ids)):
                    key = _pair(ids[i], ids[j])
                    reasons[key].append(f"Shared {kind}: {value}")
                    scores[key] = max(scores[key], 95.0)

    # Organizations holding different official ARNs are different registrants, however similar the names.
    org_arns: dict[int, set[str]] = defaultdict(set)
    for oid, arn in db.execute(select(DistributorRegistration.organization_id, DistributorRegistration.arn)
                               .where(DistributorRegistration.organization_id.is_not(None))):
        org_arns[oid].add(arn)

    # 2. Similar names within the same metro (blocked by city to keep this O(n^2) per city).
    by_city: dict[int | None, list[Organization]] = defaultdict(list)
    for o in orgs:
        by_city[o.city_id].append(o)
    addresses: dict[int, list[str]] = defaultdict(list)
    for loc in db.scalars(select(BusinessLocation)):
        if loc.normalized_address:
            addresses[loc.organization_id].append(loc.normalized_address)
    for group in by_city.values():
        # Blocking: only compare names that share a 3-letter prefix (of the raw name or of its sorted tokens),
        # so a 17k-record metro needs thousands of comparisons instead of ~150 million.
        blocks: dict[str, list[Organization]] = defaultdict(list)
        for o in group:
            if o.normalized_name:
                blocks["r:" + o.normalized_name.replace(" ", "")[:3]].append(o)
                blocks["s:" + "".join(sorted(o.normalized_name.split()))[:3]].append(o)
        compared: set[tuple[int, int]] = set()
        for block in blocks.values():
            for i in range(len(block)):
                a = block[i]
                for j in range(i + 1, len(block)):
                    b = block[j]
                    key = _pair(a.id, b.id)
                    if key in compared:
                        continue
                    compared.add(key)
                    if org_arns[a.id] and org_arns[b.id] and not (org_arns[a.id] & org_arns[b.id]):
                        continue
                    s = fuzz.token_sort_ratio(a.normalized_name, b.normalized_name)
                    if s >= NAME_THRESHOLD:
                        reasons[key].append(f"Similar name ({s:.0f}%) in same city")
                        scores[key] = max(scores[key], float(s))
                        best_addr = max((fuzz.token_set_ratio(x, y) for x in addresses[a.id] for y in addresses[b.id]), default=0)
                        if best_addr >= ADDRESS_THRESHOLD:
                            reasons[key].append(f"Similar address ({best_addr:.0f}%)")
                            scores[key] = min(100.0, scores[key] + 5)
        if progress:
            progress()

    existing = {(d.org_a_id, d.org_b_id) for d in db.scalars(select(DuplicateCandidate))}
    created = 0
    for key, rs in reasons.items():
        if key in existing:
            continue
        db.add(DuplicateCandidate(org_a_id=key[0], org_b_id=key[1], score=round(scores[key], 1), reasons=sorted(set(rs))))
        created += 1
    db.flush()
    return created


def merge_organizations(db: Session, keep_id: int, merge_id: int, user_id: int | None) -> Organization:
    """Move everything from merge_id onto keep_id, keep the merged row as a tombstone (source history kept)."""
    if keep_id == merge_id:
        raise ValueError("Cannot merge an organization into itself")
    keep, gone = db.get(Organization, keep_id), db.get(Organization, merge_id)
    if not keep or not gone or keep.merged_into_id or gone.merged_into_id:
        raise ValueError("Both organizations must exist and be unmerged")

    existing_contacts = {(c.contact_type, c.normalized_value) for c in keep.contacts}
    for c in list(gone.contacts):
        if (c.contact_type, c.normalized_value) in existing_contacts:
            db.delete(c)
        else:
            c.organization_id = keep.id
    existing_products = {p.product for p in keep.products}
    for p in list(gone.products):
        if p.product in existing_products:
            db.delete(p)
        else:
            p.organization_id = keep.id
    for loc in list(gone.locations):
        loc.organization_id = keep.id
        loc.is_primary = False if keep.locations else loc.is_primary
    db.execute(update(DistributorRegistration).where(DistributorRegistration.organization_id == gone.id).values(organization_id=keep.id))
    db.execute(update(SourceEvidence).where(SourceEvidence.organization_id == gone.id).values(organization_id=keep.id, merged_from_org_id=gone.id))
    db.execute(update(VerificationHistory).where(VerificationHistory.organization_id == gone.id).values(organization_id=keep.id))
    db.execute(update(SalesActivity).where(SalesActivity.organization_id == gone.id).values(organization_id=keep.id))
    db.execute(update(RMAssignment).where(RMAssignment.organization_id == gone.id).values(organization_id=keep.id, is_active=False))
    db.execute(update(LeadScore).where(LeadScore.organization_id == gone.id).values(is_current=False))

    for attr in ("website", "domain", "city_id", "city_name", "state", "business_model", "remarks", "assigned_rm_id", "next_follow_up_at"):
        if getattr(keep, attr) in (None, "") and getattr(gone, attr) not in (None, ""):
            setattr(keep, attr, getattr(gone, attr))
    keep.categories = sorted(set(keep.categories or []) | set(gone.categories or []))
    keep.do_not_contact = keep.do_not_contact or gone.do_not_contact
    gone.merged_into_id = keep.id
    gone.domain = None  # free the identifier so lookups resolve to the surviving record

    db.execute(update(DuplicateCandidate).where(
        ((DuplicateCandidate.org_a_id == gone.id) | (DuplicateCandidate.org_b_id == gone.id)),
        DuplicateCandidate.status == "pending",
    ).values(status="merged", resolved_by_id=user_id, resolved_at=datetime.now(timezone.utc)))
    audit.log(db, "organization.merge", user_id, "organization", keep.id, {"merged_org_id": gone.id, "merged_code": gone.prospect_code})
    db.flush()
    db.expire(keep)
    return keep
