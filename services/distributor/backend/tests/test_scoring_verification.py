from datetime import date, timedelta

from app.enums import ArnStatus, ContactStatus, DistributorCategory, Priority, SourceKey
from app.models import DistributorRegistration, ProductSpecialization
from app.services import arn_verification, classifier, contact_verification, scoring
from app.services.ingest import RawContactPerson, RawProspect, add_evidence, ingest_prospect


def test_contact_status_never_claims_verified_from_format_alone(db):
    org = ingest_prospect(db, RawProspect(name="Format Only Co", source_key=SourceKey.MANUAL, source_url=None,
                                          phones=["+91 98200 55555"])).organization
    phone = next(c for c in org.contacts if c.contact_type == "phone")
    assert phone.verification_status == ContactStatus.FORMAT_VALIDATED  # no source URL -> not "publicly listed"

    contact_verification.apply_status(db, phone, ContactStatus.MANUALLY_CONFIRMED, {}, "manual", "Called office", user_id=1)
    status, detail = contact_verification.baseline_status(phone, check_mx=False)
    contact_verification.apply_status(db, phone, status, detail, "automated")
    assert phone.verification_status == ContactStatus.MANUALLY_CONFIRMED  # automation never downgrades a human check


def test_invalid_phone_is_not_stored_as_contact(db):
    org = ingest_prospect(db, RawProspect(name="Bad Phone Co", source_key=SourceKey.MANUAL, source_url="https://x.example",
                                          phones=["12345"])).organization
    assert not [c for c in org.contacts if c.contact_type == "phone"]


def test_score_components_priority_and_override(db):
    org = ingest_prospect(db, RawProspect(
        name="Apex PMS Distributors", source_key=SourceKey.WEBSITE, source_url="https://apexpms.in/contact",
        website="https://apexpms.in", phones=["+91 98111 22334"], emails=["desk@apexpms.in"], city="Gurugram",
        persons=[RawContactPerson("Anil Kapoor", "Managing Partner")], claimed_arns=["ARN-777001"])).organization
    add_evidence(db, org.id, SourceKey.GOOGLE_PLACES, "name", org.name, "https://maps.google.com/?cid=1")
    add_evidence(db, org.id, SourceKey.WEBSITE, "website_reachable", org.website, org.website)
    reg = DistributorRegistration(arn="ARN-777001", registered_name="APEX PMS DISTRIBUTORS", normalized_name="apex pms distributors",
                                  organization_id=org.id, arn_status=ArnStatus.VERIFIED_ACTIVE, valid_till=date.today() + timedelta(days=300))
    db.add(reg)
    for p in ("Mutual Funds", "PMS", "AIF"):
        org.products.append(ProductSpecialization(product=p, confidence=0.8, method="ai", evidence="quote"))
    org.categories, org.category, org.relevance, org.activity_status = [DistributorCategory.PMS_DISTRIBUTOR], DistributorCategory.PMS_DISTRIBUTOR, "high", "active"
    db.flush()
    arn_verification.sync_org_status(db, org)
    db.refresh(org)
    s = scoring.compute(db, org)
    assert s.products_score == 26 and s.contact_score == 17 and s.fit_score == 10
    assert s.total == org.lead_score and 0 <= s.total <= 100
    assert all(c["details"] for c in s.rationale)
    assert org.lead_priority == scoring.priority_for(s.total)

    scoring.set_override(db, org, 95, "Known partner via referral", user_id=1)
    assert org.lead_score == 95 and org.lead_priority == Priority.HIGH
    s2 = scoring.compute(db, org)
    assert s2.override_score == 95 and org.lead_score == 95  # override survives recompute
    scoring.set_override(db, org, None, "", user_id=1)
    scoring.compute(db, org)
    assert org.lead_score == s2.total


def test_priority_bands():
    assert scoring.priority_for(80) == Priority.HIGH
    assert scoring.priority_for(79) == Priority.MEDIUM
    assert scoring.priority_for(60) == Priority.MEDIUM
    assert scoring.priority_for(59) == Priority.LOW


def test_rules_classifier_uses_only_recorded_evidence(db):
    org = ingest_prospect(db, RawProspect(name="Trident Wealth", source_key=SourceKey.WEBSITE, source_url="https://trident.in",
                                          website="https://trident.in", city="Kolkata")).organization
    add_evidence(db, org.id, SourceKey.WEBSITE, "product:PMS", "PMS", "https://trident.in/services", "We offer Portfolio Management Services")
    add_evidence(db, org.id, SourceKey.WEBSITE, "product:Mutual Funds", "Mutual Funds", "https://trident.in/services", "SIP in mutual funds")
    db.flush()
    assert classifier.classify(db, org, use_ai=False) == "rules"
    assert {p.product for p in org.products} == {"PMS", "Mutual Funds"}
    assert DistributorCategory.PMS_DISTRIBUTOR in org.categories and org.relevance == "high"


def test_ai_quote_check_rejects_unsupported_evidence():
    corpus = "Acme distributes Portfolio Management Services and mutual funds to HNI clients in Pune."
    assert classifier._quote_supported("Portfolio Management Services and mutual funds", corpus)
    assert not classifier._quote_supported("Category III AIF products", corpus)
