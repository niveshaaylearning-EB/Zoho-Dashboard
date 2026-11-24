from sqlalchemy import select

from app.enums import ContactStatus, SourceKey
from app.models import DuplicateCandidate, Organization, SourceEvidence
from app.services import dedup
from app.services.ingest import RawProspect, ingest_prospect


def rp(**kw) -> RawProspect:
    base = dict(source_key=SourceKey.MANUAL, source_url="https://evidence.example/1")
    base.update(kw)
    return RawProspect(**base)


def test_place_id_and_domain_resolve_to_same_org(db):
    a = ingest_prospect(db, rp(name="Kavya Investments", google_place_id="place-kavya-1", city="Bengaluru",
                               source_key=SourceKey.GOOGLE_PLACES, content_ttl_days=30, phones=["080 4123 4567"]))
    assert a.created and a.organization.city_name == "Bengaluru"
    b = ingest_prospect(db, rp(name="Kavya Investments (Koramangala)", google_place_id="place-kavya-1"))
    assert not b.created and b.matched_on == "google_place_id"

    ingest_prospect(db, rp(name="Kavya Investments", website="https://www.kavyainvest.in", google_place_id="place-kavya-1"))
    c = ingest_prospect(db, rp(name="KAVYA INVESTMENTS PVT LTD", website="kavyainvest.in/contact"))
    assert not c.created and c.matched_on == "domain"


def test_phone_match_and_places_expiry_lifted_by_corroboration(db):
    a = ingest_prospect(db, rp(name="Sigma Finserv", phones=["+91 98330 11111"], source_key=SourceKey.GOOGLE_PLACES,
                               content_ttl_days=30, city="Thane"))
    phone = next(c for c in a.organization.contacts if c.contact_type == "phone")
    assert phone.expires_at is not None
    assert a.organization.city_name == "Mumbai and Navi Mumbai"  # suburb alias maps to metro

    b = ingest_prospect(db, rp(name="Sigma Financial Services", phones=["098330 11111"], source_key=SourceKey.WEBSITE))
    assert not b.created and b.matched_on == "phone"
    assert phone.expires_at is None  # a non-expiring source corroborated it
    assert phone.verification_status == ContactStatus.PUBLICLY_LISTED


def test_name_and_city_match(db):
    a = ingest_prospect(db, rp(name="Orion Wealth Partners LLP", city="Hyderabad"))
    b = ingest_prospect(db, rp(name="Orion Wealth Partners", address="Banjara Hills, Hyderabad 500034"))
    assert not b.created and b.matched_on == "name_city" and b.organization.id == a.organization.id


def test_fuzzy_duplicate_detection_and_merge(db):
    a = ingest_prospect(db, rp(name="Lakshmi Wealth Management", city="Chennai", address="12 Anna Salai, Chennai 600002",
                               emails=["info@lakshmiwealth.in"])).organization
    b = ingest_prospect(db, rp(name="Lakshmi Wealth Managment", city="Chennai", address="12, Anna Salai, Chennai - 600002",
                               emails=["contact@lakshmiwealth.co"])).organization
    assert a.id != b.id
    db.flush()
    created = dedup.detect_duplicates(db)
    assert created >= 1
    cand = db.scalar(select(DuplicateCandidate).where(DuplicateCandidate.org_a_id == min(a.id, b.id), DuplicateCandidate.org_b_id == max(a.id, b.id)))
    assert cand is not None and any("Similar name" in r for r in cand.reasons)

    keep = dedup.merge_organizations(db, a.id, b.id, user_id=None)
    gone = db.get(Organization, b.id)
    assert gone.merged_into_id == a.id
    emails = {c.normalized_value for c in keep.contacts if c.contact_type == "email"}
    assert emails == {"info@lakshmiwealth.in", "contact@lakshmiwealth.co"}
    moved = db.scalars(select(SourceEvidence).where(SourceEvidence.merged_from_org_id == b.id)).all()
    assert moved and all(e.organization_id == a.id for e in moved)
    db.refresh(cand)
    assert cand.status == "merged"


def test_pin_code_fallback_maps_locality_only_address(db):
    from app.services.cities import match_city

    assert match_city(db, "D-4 Block-D, Amar Colony, Lajpat Nagar-4, 110024").name == "Delhi NCR"
    assert match_city(db, "Plot 12, Sector 5, 560034").name == "Bengaluru"
    assert match_city(db, "Nasik - 422005 - Maharashtra") is None


def test_similar_names_with_different_official_arns_are_not_duplicates(db):
    from app.models import DistributorRegistration

    a = ingest_prospect(db, rp(name="Ramesh Kumar Shah", city="Chennai")).organization
    b = ingest_prospect(db, rp(name="Ramesh Kumar Shaha", city="Chennai")).organization
    for org, arn in ((a, "ARN-910001"), (b, "ARN-910002")):
        db.add(DistributorRegistration(arn=arn, registered_name=org.name, normalized_name=org.normalized_name, organization_id=org.id))
    db.flush()
    dedup.detect_duplicates(db)
    pair = db.scalar(select(DuplicateCandidate).where(DuplicateCandidate.org_a_id == min(a.id, b.id), DuplicateCandidate.org_b_id == max(a.id, b.id)))
    assert pair is None
