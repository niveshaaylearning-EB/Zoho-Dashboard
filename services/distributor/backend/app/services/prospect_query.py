"""Filtering, sorting and row-flattening shared by the prospect table and exports."""

from dataclasses import dataclass

from sqlalchemy import Select, and_, asc, desc, exists, func, or_, select
from sqlalchemy.orm import Session, selectinload

from ..enums import CONTACT_STATUS_RANK, ContactStatus
from ..models import BusinessContact, DistributorRegistration, Organization, ProductSpecialization, SourceEvidence, User
from ..schemas import ProspectRow


@dataclass
class ProspectFilters:
    q: str | None = None
    city_id: int | None = None  # 0 = "Rest of India" (outside the configured metros)
    state: str | None = None
    category: str | None = None
    arn_status: str | None = None
    contact_status: str | None = None
    priority: str | None = None
    pipeline_status: str | None = None
    review_status: str | None = None
    rm_id: int | None = None
    product: str | None = None
    source: str | None = None
    has_email: bool | None = None
    has_phone: bool | None = None
    min_score: int | None = None
    include_dnc: bool = True


SORTABLE = {
    "prospect_code": Organization.id, "name": Organization.normalized_name, "lead_score": Organization.lead_score,
    "city": Organization.city_name, "arn_status": Organization.arn_status, "pipeline_status": Organization.pipeline_status,
    "next_follow_up_at": Organization.next_follow_up_at, "last_contacted_at": Organization.last_contacted_at,
    "last_verified_at": Organization.last_verified_at, "created_at": Organization.created_at, "category": Organization.category,
}


def _has_contact(kind: str):
    return exists().where(BusinessContact.organization_id == Organization.id, BusinessContact.contact_type == kind,
                          BusinessContact.verification_status != ContactStatus.INVALID)


def review_queue_condition():
    """Records needing a human: flagged, or pending with open review reasons (pipeline = Verification Pending)."""
    from ..enums import PipelineStatus, ReviewStatus

    return or_(Organization.review_status == ReviewStatus.FLAGGED,
               and_(Organization.review_status == ReviewStatus.PENDING,
                    Organization.pipeline_status == PipelineStatus.VERIFICATION_PENDING))


def build_query(f: ProspectFilters) -> Select:
    q = select(Organization).where(Organization.merged_into_id.is_(None))
    if f.q:
        like = f"%{f.q.strip().lower()}%"
        q = q.where(or_(
            func.lower(Organization.name).like(like), func.lower(Organization.prospect_code).like(like),
            func.lower(Organization.domain).like(like),
            exists().where(DistributorRegistration.organization_id == Organization.id, func.lower(DistributorRegistration.arn).like(like)),
            exists().where(BusinessContact.organization_id == Organization.id, func.lower(BusinessContact.normalized_value).like(like)),
        ))
    if f.city_id == 0:
        q = q.where(Organization.city_id.is_(None))
    elif f.city_id:
        q = q.where(Organization.city_id == f.city_id)
    if f.state:
        q = q.where(func.upper(func.trim(Organization.state)) == f.state.strip().upper())
    if f.category:
        q = q.where(Organization.category == f.category)
    if f.arn_status:
        q = q.where(Organization.arn_status == f.arn_status)
    if f.contact_status:
        q = q.where(Organization.contact_status == f.contact_status)
    if f.priority:
        q = q.where(Organization.lead_priority == f.priority)
    if f.pipeline_status:
        q = q.where(Organization.pipeline_status == f.pipeline_status)
    if f.review_status:
        q = q.where(Organization.review_status == f.review_status)
    if f.rm_id:
        q = q.where(Organization.assigned_rm_id == f.rm_id)
    if f.product:
        q = q.where(exists().where(ProductSpecialization.organization_id == Organization.id, ProductSpecialization.product == f.product))
    if f.source:
        q = q.where(exists().where(SourceEvidence.organization_id == Organization.id, SourceEvidence.source_key == f.source))
    if f.has_email is not None:
        q = q.where(_has_contact("email") if f.has_email else ~_has_contact("email"))
    if f.has_phone is not None:
        q = q.where(_has_contact("phone") if f.has_phone else ~_has_contact("phone"))
    if f.min_score is not None:
        q = q.where(Organization.lead_score >= f.min_score)
    if not f.include_dnc:
        q = q.where(Organization.do_not_contact.is_(False))
    return q


def apply_sort(q: Select, sort: str | None) -> Select:
    if not sort:
        return q.order_by(desc(Organization.lead_score).nulls_last(), Organization.id)
    direction = desc if sort.startswith("-") else asc
    col = SORTABLE.get(sort.lstrip("-"), Organization.id)
    return q.order_by(direction(col).nulls_last(), Organization.id)


def load_options():
    return (selectinload(Organization.contacts), selectinload(Organization.locations), selectinload(Organization.registrations),
            selectinload(Organization.products), selectinload(Organization.assigned_rm))


def _best(contacts: list[BusinessContact], kind: str) -> BusinessContact | None:
    cs = [c for c in contacts if c.contact_type == kind and c.verification_status != ContactStatus.INVALID]
    if kind == "phone":
        cs.sort(key=lambda c: ((c.verification_detail or {}).get("phone_kind") == "mobile",
                               CONTACT_STATUS_RANK[ContactStatus(c.verification_status)]), reverse=True)
    else:
        cs.sort(key=lambda c: CONTACT_STATUS_RANK[ContactStatus(c.verification_status)], reverse=True)
    return cs[0] if cs else None


def name_sources(db: Session, org_ids: list[int]) -> dict[int, tuple[str, str | None]]:
    out: dict[int, tuple[str, str | None]] = {}
    if not org_ids:
        return out
    # Chunked: SQLite rejects statements with more than ~32k bound parameters.
    for i in range(0, len(org_ids), 5000):
        rows = db.execute(select(SourceEvidence.organization_id, SourceEvidence.source_key, SourceEvidence.source_url)
                          .where(SourceEvidence.organization_id.in_(org_ids[i:i + 5000]), SourceEvidence.field_name == "name")
                          .order_by(SourceEvidence.captured_at)).all()
        for oid, key, url in rows:
            out.setdefault(oid, (key, url))
    return out


def to_row(org: Organization, src: tuple[str, str | None] | None) -> ProspectRow:
    person = next((c for c in org.contacts if c.contact_type == "person"), None)
    phone, email = _best(org.contacts, "phone"), _best(org.contacts, "email")
    loc = next((l for l in org.locations if l.is_primary), org.locations[0] if org.locations else None)
    reg = sorted(org.registrations, key=lambda r: r.arn_status != "Verified Active")[0] if org.registrations else None
    return ProspectRow(
        id=org.id, prospect_code=org.prospect_code, name=org.name, arn=reg.arn if reg else None, arn_status=org.arn_status,
        category=org.category, categories=org.categories or [], products=sorted(p.product for p in org.products),
        contact_person=person.person_name if person else None, designation=person.designation if person else None,
        business_mobile=phone.value if phone else None, business_email=email.value if email else None,
        website=org.website, city=org.city_name, state=org.state, address=loc.address if loc else None,
        source_name=(src[0] if src else org.primary_source), source_url=(src[1] if src else None),
        last_verified_at=org.last_verified_at, contact_status=org.contact_status, identity_status=org.identity_status,
        lead_score=org.lead_score, lead_priority=org.lead_priority, assigned_rm_id=org.assigned_rm_id,
        assigned_rm=org.assigned_rm.full_name if org.assigned_rm else None, pipeline_status=org.pipeline_status,
        last_contacted_at=org.last_contacted_at, next_follow_up_at=org.next_follow_up_at, remarks=org.remarks,
        review_status=org.review_status, do_not_contact=org.do_not_contact,
    )


def rows(db: Session, q: Select) -> list[ProspectRow]:
    orgs = list(db.scalars(q.options(*load_options())).unique())
    srcs = name_sources(db, [o.id for o in orgs])
    return [to_row(o, srcs.get(o.id)) for o in orgs]
