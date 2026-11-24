"""Single entry point for writing a discovered record into the normalized schema.

Every connector produces RawProspect objects; ingest_prospect() resolves them to an existing
organization (strong identifiers first) or creates a new one, and writes field-level evidence.
"""

from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..enums import ArnStatus, PipelineStatus, SourceKey
from ..models import BusinessContact, BusinessLocation, DistributorRegistration, Organization, SourceEvidence
from . import contact_verification
from .cities import match_city
from .normalization import (
    extract_pincode,
    identity_domain,
    normalize_address,
    normalize_arn,
    normalize_email,
    normalize_name,
    normalize_phone,
    normalize_url,
)


@dataclass
class RawContactPerson:
    name: str
    designation: str | None = None


@dataclass
class RawProspect:
    name: str
    source_key: str
    source_url: str | None = None
    website: str | None = None
    phones: list[str] = field(default_factory=list)
    emails: list[str] = field(default_factory=list)
    address: str | None = None
    city: str | None = None
    state: str | None = None
    pincode: str | None = None
    google_place_id: str | None = None
    maps_url: str | None = None
    business_status: str | None = None
    claimed_arns: list[str] = field(default_factory=list)
    persons: list[RawContactPerson] = field(default_factory=list)
    category_hint: str | None = None
    excerpt: str | None = None
    # Places content may only be cached temporarily; set for google_places-derived values.
    content_ttl_days: int | None = None
    data_subject: str = "business"


@dataclass
class IngestResult:
    organization: Organization
    created: bool
    matched_on: str | None = None


def _find_existing(db: Session, rp: RawProspect, norm_name: str, domain: str | None,
                   phones: list[str], emails: list[str], city_id: int | None) -> tuple[Organization | None, str | None]:
    def live(q):
        return q.where(Organization.merged_into_id.is_(None))

    if rp.google_place_id:
        org = db.scalar(live(select(Organization).join(BusinessLocation).where(BusinessLocation.google_place_id == rp.google_place_id)))
        if org:
            return org, "google_place_id"
    for arn in rp.claimed_arns:
        reg = db.scalar(select(DistributorRegistration).where(DistributorRegistration.arn == arn))
        if reg and reg.organization_id:
            org = db.get(Organization, reg.organization_id)
            if org and org.merged_into_id is None:
                return org, "arn"
    if domain:
        org = db.scalar(live(select(Organization).where(Organization.domain == domain)).limit(1))
        if org:
            return org, "domain"
    for value, kind in [*((p, "phone") for p in phones), *((e, "email") for e in emails)]:
        org = db.scalar(live(select(Organization).join(BusinessContact).where(
            BusinessContact.contact_type == kind, BusinessContact.normalized_value == value)).limit(1))
        if org:
            return org, kind
    # Name + city is a safe match for firms, but not for individual ARN holders: common names
    # ("Sanjay Kumar", "Amit Sharma") belong to many different people in the same city.
    if norm_name and city_id and rp.data_subject != "individual_professional":
        org = db.scalar(live(select(Organization).where(Organization.normalized_name == norm_name, Organization.city_id == city_id)).limit(1))
        if org:
            return org, "name_city"
    return None, None


def next_prospect_code(db: Session) -> str:
    max_id = db.scalar(select(func.max(Organization.id))) or 0
    return f"NIV-{max_id + 1:06d}"


def add_evidence(db: Session, org_id: int | None, source_key: str, field_name: str, value: str | None,
                 source_url: str | None, excerpt: str | None = None, job_id: int | None = None,
                 expires_at: datetime | None = None, registration_id: int | None = None) -> None:
    if value in (None, ""):
        return
    db.add(SourceEvidence(
        organization_id=org_id, registration_id=registration_id, source_key=source_key, source_url=source_url,
        field_name=field_name, field_value=str(value)[:2000], excerpt=(excerpt or None) and excerpt[:2000],
        job_id=job_id, expires_at=expires_at,
    ))


def upsert_contact(db: Session, org: Organization, contact_type: str, value: str, normalized: str,
                   source_key: str, source_url: str | None, is_public: bool, job_id: int | None = None,
                   person_name: str | None = None, designation: str | None = None,
                   expires_at: datetime | None = None, data_subject: str = "business") -> tuple[BusinessContact, bool]:
    existing = next((c for c in org.contacts if c.contact_type == contact_type and c.normalized_value == normalized), None)
    created = existing is None
    if created:
        existing = BusinessContact(
            organization=org, contact_type=contact_type, value=value, normalized_value=normalized,
            person_name=person_name, designation=designation, is_public=is_public, source_key=source_key,
            source_url=source_url, expires_at=expires_at, data_subject=data_subject,
        )
        db.add(existing)
        db.flush()
    else:
        # A non-expiring source corroborates a Places-only contact and lifts the expiry.
        if existing.expires_at and not expires_at:
            existing.expires_at = None
            existing.source_key, existing.source_url = source_key, source_url
        existing.is_public = existing.is_public or is_public
        existing.person_name = existing.person_name or person_name
        existing.designation = existing.designation or designation
    add_evidence(db, org.id, source_key, f"contact_{contact_type}", value, source_url, job_id=job_id, expires_at=expires_at)
    status, detail = contact_verification.baseline_status(existing, check_mx=False)
    contact_verification.apply_status(db, existing, status, detail, method="ingest_provenance",
                                      evidence=f"Captured from {source_key}")
    return existing, created


def ingest_prospect(db: Session, rp: RawProspect, job_id: int | None = None) -> IngestResult:
    norm_name = normalize_name(rp.name)
    website = normalize_url(rp.website)
    domain = identity_domain(website)
    phones = [p for p in (normalize_phone(x) for x in rp.phones) if p]
    emails = [e for e in (normalize_email(x) for x in rp.emails) if e]
    city = match_city(db, rp.city, rp.address)
    city_id = city.id if city else None
    expires_at = datetime.now(timezone.utc) + timedelta(days=rp.content_ttl_days) if rp.content_ttl_days else None
    claimed = [a for a in (normalize_arn(x) for x in rp.claimed_arns) if a]
    rp.claimed_arns = claimed

    org, matched_on = _find_existing(db, rp, norm_name, domain, phones, emails, city_id)
    created = org is None
    if created:
        org = Organization(
            name=rp.name.strip()[:300], normalized_name=norm_name, website=website, domain=domain,
            city_id=city_id, city_name=city.name if city else rp.city, state=(city.state if city else rp.state),
            primary_source=rp.source_key, first_job_id=job_id, pipeline_status=PipelineStatus.NEW,
            arn_status=ArnStatus.PENDING, categories=[], review_reasons=[],
        )
        db.add(org)
        db.flush()
        org.prospect_code = f"NIV-{org.id:06d}"
        add_evidence(db, org.id, rp.source_key, "name", rp.name, rp.source_url, rp.excerpt, job_id, expires_at)
    else:
        if not org.website and website:
            org.website, org.domain = website, domain
        if not org.city_id and city_id:
            org.city_id, org.city_name, org.state = city_id, city.name, city.state

    if website:
        add_evidence(db, org.id, rp.source_key, "website", website, rp.source_url, job_id=job_id, expires_at=expires_at)

    # Location
    if rp.address or rp.google_place_id:
        loc = None
        if rp.google_place_id:
            loc = db.scalar(select(BusinessLocation).where(BusinessLocation.google_place_id == rp.google_place_id))
        if loc is None and rp.address:
            na = normalize_address(rp.address)
            loc = next((l for l in org.locations if l.normalized_address == na), None)
        if loc is None:
            loc = BusinessLocation(organization=org, is_primary=not org.locations)
            db.add(loc)
        if rp.address:
            loc.address, loc.normalized_address = rp.address, normalize_address(rp.address)
            loc.pincode = rp.pincode or extract_pincode(rp.address)
        loc.city = city.name if city else (rp.city or loc.city)
        loc.state = (city.state if city else rp.state) or loc.state
        loc.google_place_id = rp.google_place_id or loc.google_place_id
        loc.maps_url = rp.maps_url or loc.maps_url
        loc.business_status = rp.business_status or loc.business_status
        if expires_at:
            loc.places_content_expires_at = expires_at
        elif rp.address:
            loc.places_content_expires_at = None
        db.flush()
        add_evidence(db, org.id, rp.source_key, "address", rp.address, rp.source_url, job_id=job_id, expires_at=expires_at)
        if rp.maps_url:
            add_evidence(db, org.id, rp.source_key, "maps_url", rp.maps_url, rp.source_url, job_id=job_id)
        if rp.business_status:
            add_evidence(db, org.id, rp.source_key, "business_status", rp.business_status, rp.source_url, job_id=job_id, expires_at=expires_at)

    for raw, norm in zip([x for x in rp.phones if normalize_phone(x)], phones):
        upsert_contact(db, org, "phone", raw, norm, rp.source_key, rp.source_url, True, job_id,
                       expires_at=expires_at, data_subject=rp.data_subject)
    for e in emails:
        upsert_contact(db, org, "email", e, e, rp.source_key, rp.source_url, True, job_id,
                       expires_at=expires_at, data_subject=rp.data_subject)
    for person in rp.persons:
        upsert_contact(db, org, "person", person.name, normalize_name(person.name), rp.source_key, rp.source_url, True,
                       job_id, person_name=person.name, designation=person.designation)
    for arn in claimed:
        add_evidence(db, org.id, rp.source_key, "claimed_arn", arn, rp.source_url, rp.excerpt, job_id)
        reg = db.scalar(select(DistributorRegistration).where(DistributorRegistration.arn == arn))
        if reg and reg.organization_id is None:
            reg.organization_id = org.id
    if rp.category_hint:
        add_evidence(db, org.id, rp.source_key, "category_hint", rp.category_hint, rp.source_url, job_id=job_id, expires_at=expires_at)

    contact_verification.refresh_org_contact_status(org)
    db.flush()
    return IngestResult(org, created, matched_on)
