"""Single entry point for writing a discovered record into the normalized schema.

Every connector produces RawProspect objects; ingest_prospect() resolves them to an existing
organization (strong identifiers first) or creates a new one, and writes field-level evidence.

Imports of many rows pass an IngestCache: everything the rows will look up (registrations, matching firms
with their contacts and locations, the cities) is fetched for a chunk of rows with a few queries, new rows
get their ids from the tables' sequences instead of a flush each, and nothing is flushed until the chunk
is done. Over a remote database that is the difference between ~15 round trips per row and well under one.
"""

from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone

from collections.abc import Iterable

from sqlalchemy import event, func, select, text
from sqlalchemy import inspect as sa_inspect
from sqlalchemy.orm import Session, selectinload

from ..enums import ArnStatus, PipelineStatus, SourceKey
from ..models import BusinessContact, BusinessLocation, City, DistributorRegistration, Organization, SourceEvidence
from . import contact_verification
from .cities import match_city, match_city_in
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


def _apply_defaults(obj) -> None:
    """Fill the Python-side column defaults a flush would (e.g. a new contact's status is read before the flush)."""
    mapper = sa_inspect(obj).mapper
    for prop in mapper.column_attrs:
        col = prop.columns[0]
        default = getattr(col, "default", None)
        if default is None or prop.key in obj.__dict__ or col.primary_key:
            continue
        if default.is_scalar:
            setattr(obj, prop.key, default.arg)
        elif default.is_callable:
            setattr(obj, prop.key, default.arg(None))


ORG_ID_LOCK = 0x4E49560001  # advisory lock "NIV" 1: new firm ids (prospect codes)


def lock_org_ids(db: Session) -> None:
    """PostgreSQL: take the new-firm-id lock for the rest of this transaction (once per transaction). Taken
    at the start of every ingest, before its writes, so ingests run one at a time as they did on SQLite (one
    writer) and two of them can never deadlock over it."""
    if db.get_bind().dialect.name != "postgresql":
        return
    tx = db.get_transaction()
    state = db.info.get("_org_ids")
    if state is not None and state[0] is tx:
        return
    with db.no_autoflush:
        db.execute(text("SELECT pg_advisory_xact_lock(:k)"), {"k": ORG_ID_LOCK})
        top = db.scalar(select(func.max(Organization.id))) or 0
    db.info["_org_ids"] = [db.get_transaction(), top]


def next_org_id(db: Session) -> int:
    """The next firm id, gap-free as before the move (SQLite gave max(id) + 1): the highest id plus one,
    under the lock above, so concurrent imports, jobs and manual adds never collide or skip a code."""
    lock_org_ids(db)
    state = db.info["_org_ids"]
    state[1] += 1
    return state[1]


@event.listens_for(Session, "before_flush")
def _assign_org_ids(session: Session, _ctx, _instances) -> None:
    """Every new firm on PostgreSQL gets its id from next_org_id (not the sequence, which leaves gaps)."""
    if session.get_bind().dialect.name != "postgresql":
        return
    for obj in session.new:
        if isinstance(obj, Organization) and obj.id is None:
            obj.id = next_org_id(session)
            if obj.prospect_code is None:
                obj.prospect_code = f"NIV-{obj.id:06d}"


class IdPool:
    """Ids for new rows taken from the tables' sequences (PostgreSQL) in blocks, so a new row's id is known
    without flushing it (one round trip per row). Disabled on SQLite, where callers flush as before.

    An organization's id is also its visible prospect code (NIV-000123), so firms do not take sequence
    blocks: they get max + 1 under a lock (next_org_id), gap-free as before the move."""

    BLOCK = 500

    def __init__(self, db: Session):
        self.db = db
        self.enabled = db.get_bind().dialect.name == "postgresql"
        self.free: dict[str, list[int]] = {}

    def assign(self, obj) -> bool:
        """Give a new object its id and its column defaults, as a flush would; False when the caller must flush."""
        if not self.enabled:
            return False
        _apply_defaults(obj)
        if obj.id is None:
            if isinstance(obj, Organization):
                obj.id = next_org_id(self.db)
                return True
            table = obj.__table__.name
            free = self.free.setdefault(table, [])
            if not free:
                free.extend(reversed(self.db.scalars(
                    text("SELECT nextval(pg_get_serial_sequence(:t, 'id')) FROM generate_series(1, :n)"),
                    {"t": table, "n": self.BLOCK}).all()))
            obj.id = free.pop()
        return True


def _first(org: Organization | None, other: Organization) -> Organization:
    """The match an unordered `LIMIT 1` would pick, made stable: the lowest id."""
    return other if org is None or other.id < org.id else org


class IngestCache:
    """What ingest_prospect looks up for a chunk of rows, fetched with a few queries (see the module docstring).
    Kept current as rows create firms, contacts and registrations, so later rows of the chunk match them."""

    def __init__(self, db: Session):
        self.db = db
        self.ids = IdPool(db)
        self.cities: list[City] = list(db.scalars(select(City).where(City.is_active.is_(True)).order_by(City.id)))
        self.regs: dict[str, DistributorRegistration | None] = {}
        self.orgs: dict[int, Organization] = {}
        self.by_place: dict[str, BusinessLocation] = {}
        self.by_domain: dict[str, Organization] = {}
        self.by_contact: dict[tuple[str, str], Organization] = {}
        self.by_name_city: dict[tuple[str, int], Organization] = {}

    # ---- loading
    def prefetch(self, prospects: Iterable[RawProspect] = (), arns: Iterable[str] = (), org_ids: Iterable[int] = ()) -> None:
        """Load what these rows (and these ARNs and firms) will look up. Call once per chunk, after flushing the last."""
        db, live = self.db, Organization.merged_into_id.is_(None)
        rps = list(prospects)
        want_arns = {a for a in arns if a} | {a for rp in rps for a in (normalize_arn(x) for x in rp.claimed_arns) if a}
        places = {rp.google_place_id for rp in rps if rp.google_place_id}
        domains = {d for d in (identity_domain(normalize_url(rp.website)) for rp in rps) if d}
        contacts = {("phone", p) for rp in rps for p in (normalize_phone(x) for x in rp.phones) if p}
        contacts |= {("email", e) for rp in rps for e in (normalize_email(x) for x in rp.emails) if e}
        names = {normalize_name(rp.name) for rp in rps if rp.data_subject != "individual_professional"} - {""}

        new_arns = sorted(want_arns - self.regs.keys())
        for i in range(0, len(new_arns), 5000):
            chunk = new_arns[i:i + 5000]
            found = {r.arn: r for r in db.scalars(select(DistributorRegistration).where(DistributorRegistration.arn.in_(chunk)))}
            for a in chunk:
                self.regs[a] = found.get(a)
        org_ids = set(org_ids) | {r.organization_id for r in self.regs.values() if r is not None and r.organization_id}
        if places:
            for loc in db.scalars(select(BusinessLocation).where(BusinessLocation.google_place_id.in_(sorted(places)))):
                self.by_place[loc.google_place_id] = loc
                org_ids.add(loc.organization_id)
        hits: list[tuple[str, object, int]] = []
        if domains:
            hits += [("domain", d, oid) for oid, d in db.execute(
                select(Organization.id, Organization.domain).where(Organization.domain.in_(sorted(domains)), live))]
        if contacts:
            hits += [("contact", (kind, value), oid) for oid, kind, value in db.execute(
                select(BusinessContact.organization_id, BusinessContact.contact_type, BusinessContact.normalized_value)
                .join(Organization, Organization.id == BusinessContact.organization_id)
                .where(BusinessContact.normalized_value.in_(sorted({v for _, v in contacts})),
                       BusinessContact.contact_type.in_(("phone", "email")), live))
                if (kind, value) in contacts]
        if names:
            hits += [("name_city", (n, cid), oid) for oid, n, cid in db.execute(
                select(Organization.id, Organization.normalized_name, Organization.city_id)
                .where(Organization.normalized_name.in_(sorted(names)), Organization.city_id.is_not(None), live))]
        org_ids |= {oid for _, _, oid in hits}
        missing = sorted(org_ids - self.orgs.keys())
        for i in range(0, len(missing), 5000):
            for org in db.scalars(select(Organization).where(Organization.id.in_(missing[i:i + 5000]))
                                  .options(selectinload(Organization.contacts), selectinload(Organization.locations))):
                self.orgs[org.id] = org
        for kind, key, oid in hits:
            org = self.orgs.get(oid)
            if org is None or org.merged_into_id is not None:
                continue
            target = {"domain": self.by_domain, "contact": self.by_contact, "name_city": self.by_name_city}[kind]
            target[key] = _first(target.get(key), org)

    # ---- lookups
    def registration(self, arn: str) -> DistributorRegistration | None:
        if arn not in self.regs:
            self.regs[arn] = self.db.scalar(select(DistributorRegistration).where(DistributorRegistration.arn == arn))
        return self.regs[arn]

    def live_org(self, org_id: int | None) -> Organization | None:
        if not org_id:
            return None
        org = self.orgs.get(org_id)
        if org is None:
            org = self.orgs[org_id] = self.db.get(Organization, org_id)
        return org if org is not None and org.merged_into_id is None else None

    def match_city(self, *texts: str | None) -> City | None:
        return match_city_in(self.cities, *texts)

    # ---- keeping it current
    def add_registration(self, reg: DistributorRegistration) -> None:
        self.regs[reg.arn] = reg

    def add_org(self, org: Organization) -> None:
        self.orgs[org.id] = org
        self.note_org(org)

    def note_org(self, org: Organization) -> None:
        if org.domain:
            self.by_domain[org.domain] = _first(self.by_domain.get(org.domain), org)
        if org.normalized_name and org.city_id:
            key = (org.normalized_name, org.city_id)
            self.by_name_city[key] = _first(self.by_name_city.get(key), org)

    def note_contact(self, org: Organization, kind: str, normalized: str) -> None:
        if kind in ("phone", "email"):
            self.by_contact[(kind, normalized)] = _first(self.by_contact.get((kind, normalized)), org)

    def note_location(self, loc: BusinessLocation) -> None:
        if loc.google_place_id:
            self.by_place[loc.google_place_id] = loc


def _find_existing(db: Session, rp: RawProspect, norm_name: str, domain: str | None,
                   phones: list[str], emails: list[str], city_id: int | None,
                   cache: IngestCache | None = None) -> tuple[Organization | None, str | None]:
    if cache is not None:
        return _find_cached(cache, rp, norm_name, domain, phones, emails, city_id)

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
        org = db.scalar(live(select(Organization).where(Organization.domain == domain)).order_by(Organization.id).limit(1))
        if org:
            return org, "domain"
    for value, kind in [*((p, "phone") for p in phones), *((e, "email") for e in emails)]:
        org = db.scalar(live(select(Organization).join(BusinessContact).where(
            BusinessContact.contact_type == kind, BusinessContact.normalized_value == value)).order_by(Organization.id).limit(1))
        if org:
            return org, kind
    # Name + city is a safe match for firms, but not for individual ARN holders: common names
    # ("Sanjay Kumar", "Amit Sharma") belong to many different people in the same city.
    if norm_name and city_id and rp.data_subject != "individual_professional":
        org = db.scalar(live(select(Organization).where(Organization.normalized_name == norm_name, Organization.city_id == city_id))
                        .order_by(Organization.id).limit(1))
        if org:
            return org, "name_city"
    return None, None


def _find_cached(cache: IngestCache, rp: RawProspect, norm_name: str, domain: str | None,
                 phones: list[str], emails: list[str], city_id: int | None) -> tuple[Organization | None, str | None]:
    """_find_existing from the cache: the same identifiers in the same order."""
    if rp.google_place_id:
        loc = cache.by_place.get(rp.google_place_id)
        org = loc.organization if loc is not None else None  # also a location added earlier in this chunk
        if org is not None and org.merged_into_id is None:
            return org, "google_place_id"
    for arn in rp.claimed_arns:
        reg = cache.registration(arn)
        if reg is not None and reg.organization_id:
            org = cache.live_org(reg.organization_id)
            if org:
                return org, "arn"
    if domain and (org := cache.by_domain.get(domain)):
        return org, "domain"
    for value, kind in [*((p, "phone") for p in phones), *((e, "email") for e in emails)]:
        if org := cache.by_contact.get((kind, value)):
            return org, kind
    if norm_name and city_id and rp.data_subject != "individual_professional":
        if org := cache.by_name_city.get((norm_name, city_id)):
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
                   expires_at: datetime | None = None, data_subject: str = "business",
                   cache: IngestCache | None = None) -> tuple[BusinessContact, bool]:
    existing = next((c for c in org.contacts if c.contact_type == contact_type and c.normalized_value == normalized), None)
    created = existing is None
    if created:
        existing = BusinessContact(
            organization=org, contact_type=contact_type, value=value, normalized_value=normalized,
            person_name=person_name, designation=designation, is_public=is_public, source_key=source_key,
            source_url=source_url, expires_at=expires_at, data_subject=data_subject,
        )
        db.add(existing)
        if not (cache is not None and cache.ids.assign(existing)):
            db.flush()
        if cache is not None:
            existing.organization_id = org.id
            cache.note_contact(org, contact_type, normalized)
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


def ingest_prospect(db: Session, rp: RawProspect, job_id: int | None = None, cache: IngestCache | None = None) -> IngestResult:
    """With a cache (prefetched for this row's chunk), nothing is queried or flushed per row on PostgreSQL;
    the caller flushes after the chunk."""
    lock_org_ids(db)  # before any write of this ingest (see lock_org_ids)
    norm_name = normalize_name(rp.name)
    website = normalize_url(rp.website)
    domain = identity_domain(website)
    phones = [p for p in (normalize_phone(x) for x in rp.phones) if p]
    emails = [e for e in (normalize_email(x) for x in rp.emails) if e]
    city = cache.match_city(rp.city, rp.address) if cache is not None else match_city(db, rp.city, rp.address)
    city_id = city.id if city else None
    expires_at = datetime.now(timezone.utc) + timedelta(days=rp.content_ttl_days) if rp.content_ttl_days else None
    claimed = [a for a in (normalize_arn(x) for x in rp.claimed_arns) if a]
    rp.claimed_arns = claimed

    org, matched_on = _find_existing(db, rp, norm_name, domain, phones, emails, city_id, cache)
    created = org is None
    if created:
        org = Organization(
            name=rp.name.strip()[:300], normalized_name=norm_name, website=website, domain=domain,
            city_id=city_id, city_name=city.name if city else rp.city, state=(city.state if city else rp.state),
            primary_source=rp.source_key, first_job_id=job_id, pipeline_status=PipelineStatus.NEW,
            arn_status=ArnStatus.PENDING, categories=[], review_reasons=[],
        )
        db.add(org)
        if not (cache is not None and cache.ids.assign(org)):
            db.flush()
        org.prospect_code = f"NIV-{org.id:06d}"
        if cache is not None:
            cache.add_org(org)
        add_evidence(db, org.id, rp.source_key, "name", rp.name, rp.source_url, rp.excerpt, job_id, expires_at)
    else:
        if not org.website and website:
            org.website, org.domain = website, domain
        if not org.city_id and city_id:
            org.city_id, org.city_name, org.state = city_id, city.name, city.state
        if cache is not None:
            cache.note_org(org)

    if website:
        add_evidence(db, org.id, rp.source_key, "website", website, rp.source_url, job_id=job_id, expires_at=expires_at)

    # Location
    if rp.address or rp.google_place_id:
        loc = None
        if rp.google_place_id:
            loc = (cache.by_place.get(rp.google_place_id) if cache is not None
                   else db.scalar(select(BusinessLocation).where(BusinessLocation.google_place_id == rp.google_place_id)))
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
        if cache is not None:
            cache.note_location(loc)
        else:
            db.flush()
        add_evidence(db, org.id, rp.source_key, "address", rp.address, rp.source_url, job_id=job_id, expires_at=expires_at)
        if rp.maps_url:
            add_evidence(db, org.id, rp.source_key, "maps_url", rp.maps_url, rp.source_url, job_id=job_id)
        if rp.business_status:
            add_evidence(db, org.id, rp.source_key, "business_status", rp.business_status, rp.source_url, job_id=job_id, expires_at=expires_at)

    for raw, norm in zip([x for x in rp.phones if normalize_phone(x)], phones):
        upsert_contact(db, org, "phone", raw, norm, rp.source_key, rp.source_url, True, job_id,
                       expires_at=expires_at, data_subject=rp.data_subject, cache=cache)
    for e in emails:
        upsert_contact(db, org, "email", e, e, rp.source_key, rp.source_url, True, job_id,
                       expires_at=expires_at, data_subject=rp.data_subject, cache=cache)
    for person in rp.persons:
        upsert_contact(db, org, "person", person.name, normalize_name(person.name), rp.source_key, rp.source_url, True,
                       job_id, person_name=person.name, designation=person.designation, cache=cache)
    for arn in claimed:
        add_evidence(db, org.id, rp.source_key, "claimed_arn", arn, rp.source_url, rp.excerpt, job_id)
        reg = (cache.registration(arn) if cache is not None
               else db.scalar(select(DistributorRegistration).where(DistributorRegistration.arn == arn)))
        if reg and reg.organization_id is None:
            reg.organization_id = org.id
    if rp.category_hint:
        add_evidence(db, org.id, rp.source_key, "category_hint", rp.category_hint, rp.source_url, job_id=job_id, expires_at=expires_at)

    contact_verification.refresh_org_contact_status(org)
    if cache is None:
        db.flush()
    return IngestResult(org, created, matched_on)
