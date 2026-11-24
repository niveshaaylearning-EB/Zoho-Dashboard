"""Applies website crawl results to an organization with field-level evidence."""

from sqlalchemy.orm import Session

from ..connectors.website import WebsiteResult
from ..enums import SourceKey
from ..models import Organization, SourceEvidence
from . import contact_verification
from .ingest import add_evidence, upsert_contact
from .normalization import FREE_MAIL_DOMAINS, identity_domain, normalize_name, normalize_url


def has_distributor_signal(result: WebsiteResult) -> bool:
    """Whether a search-discovered site shows real evidence of financial-product distribution."""
    return bool(result.arns) or any(p in result.product_evidence for p in ("Mutual Funds", "PMS", "AIF"))


def apply_website_result(db: Session, org: Organization, result: WebsiteResult, job_id: int | None = None) -> dict:
    stats = {"emails": 0, "phones": 0, "persons": 0, "arns": 0, "products": 0}
    src = SourceKey.WEBSITE
    if not result.reachable:
        add_evidence(db, org.id, src, "website_unreachable", result.error or "unreachable", result.start_url, job_id=job_id)
        return stats

    final = normalize_url(result.final_url or result.start_url)
    add_evidence(db, org.id, src, "website_reachable", final, final, job_id=job_id)
    if not org.website:
        org.website = final
        org.domain = identity_domain(final)
    add_evidence(db, org.id, src, "website", final, final, job_id=job_id)
    site_domain = identity_domain(final)

    for email, page in result.emails.items():
        domain = email.split("@", 1)[1]
        # Keep emails on the firm's own domain, or free-mail addresses the firm itself publishes.
        if site_domain and domain != site_domain and domain not in FREE_MAIL_DOMAINS:
            continue
        _, created = upsert_contact(db, org, "email", email, email, src, page, True, job_id)
        stats["emails"] += created
    for e164, (raw, page) in list(result.phones.items())[:5]:
        _, created = upsert_contact(db, org, "phone", raw, e164, src, page, True, job_id)
        stats["phones"] += created
    for name, desig, page in result.persons[:5]:
        _, created = upsert_contact(db, org, "person", name, normalize_name(name), src, page, True, job_id,
                                    person_name=name, designation=desig)
        stats["persons"] += created
    for arn, (snippet, page) in result.arns.items():
        add_evidence(db, org.id, src, "claimed_arn", arn, page, snippet, job_id)
        stats["arns"] += 1
    for product, (snippet, page) in result.product_evidence.items():
        add_evidence(db, org.id, src, f"product:{product}", product, page, snippet, job_id)
        stats["products"] += 1
    if result.copyright_year:
        add_evidence(db, org.id, src, "copyright_year", str(result.copyright_year), final, job_id=job_id)
    if result.corpus:
        db.add(SourceEvidence(organization_id=org.id, source_key=src, source_url=final, field_name="page_text",
                              field_value=result.corpus, excerpt=f"{len(result.pages)} pages: " +
                              ", ".join(u for u, _ in result.pages)[:1500], job_id=job_id))
    contact_verification.refresh_org_contact_status(org)
    db.flush()
    return stats
