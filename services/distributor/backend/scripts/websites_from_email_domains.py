"""Find websites for prospects that have a published corporate email but no website.

The email domain comes from an official/public source (e.g. an AMC disclosure list). We crawl
https://<domain> with the normal polite crawler; only reachable sites are linked, and the link is
recorded as evidence ("website derived from published business email domain"). Free-mail domains
are skipped. Several different hosts are crawled concurrently; each host still gets >=5 s spacing.
"""

from concurrent.futures import ThreadPoolExecutor, as_completed

from sqlalchemy import select

from app.connectors.website import PoliteFetcher, enrich_website
from app.db import SessionLocal
from app.enums import SourceKey
from app.models import Organization
from app.services import arn_verification, audit, classifier, review, scoring
from app.services.enrichment import apply_website_result
from app.services.ingest import add_evidence
from app.services.normalization import FREE_MAIL_DOMAINS, NON_IDENTITY_DOMAINS


def candidates(db) -> dict[str, list[int]]:
    doms: dict[str, list[int]] = {}
    for o in db.scalars(select(Organization).where(Organization.website.is_(None), Organization.merged_into_id.is_(None))):
        for c in o.contacts:
            if c.contact_type == "email":
                d = c.normalized_value.split("@", 1)[1]
                if d not in FREE_MAIL_DOMAINS and d not in NON_IDENTITY_DOMAINS:
                    doms.setdefault(d, []).append(o.id)
    return doms


def main(workers: int = 8) -> None:
    with SessionLocal() as db:
        doms = candidates(db)
    print(f"{len(doms)} candidate domains", flush=True)
    linked = unreachable = 0
    with ThreadPoolExecutor(max_workers=workers) as pool:
        futures = {pool.submit(enrich_website, f"https://{d}", PoliteFetcher()): d for d in doms}
        for i, fut in enumerate(as_completed(futures), 1):
            d = futures[fut]
            try:
                result = fut.result()
            except Exception as e:  # noqa: BLE001
                print(f"{d}: {type(e).__name__}", flush=True)
                continue
            with SessionLocal() as db:
                for oid in doms[d]:
                    org = db.get(Organization, oid)
                    if not result.reachable:
                        add_evidence(db, oid, SourceKey.WEBSITE, "website_unreachable", result.error or "unreachable", f"https://{d}")
                        unreachable += 1
                        continue
                    add_evidence(db, oid, SourceKey.WEBSITE, "website_from_email_domain", d, result.final_url,
                                 "Website located from the business email domain published in the source listing")
                    apply_website_result(db, org, result)
                    classifier.classify(db, org, use_ai=False)
                    arn_verification.sync_org_status(db, org)
                    scoring.compute(db, org)
                    review.refresh_review_reasons(db, org)
                    linked += 1
                db.commit()
            if i % 20 == 0:
                print(f"{i}/{len(doms)} domains done; linked {linked}, unreachable {unreachable}", flush=True)
    with SessionLocal() as db:
        audit.log(db, "enrich.websites_from_email_domains", None, details={"domains": len(doms), "linked": linked, "unreachable": unreachable})
        db.commit()
    print(f"DONE: {len(doms)} domains; linked {linked} prospects; unreachable {unreachable}", flush=True)


if __name__ == "__main__":
    main()
