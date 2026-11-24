"""One-off repair: split records that wrongly combined several *individual* ARN holders.

The AMFI import used to match prospects by exact name + city, which joined different people who share
a common name ("Sanjay Kumar" x13 in Patna). For each record holding more than one individual ARN, the
first ARN stays on the existing record and every other ARN gets its own record (with its evidence).
Records that already have sales activity or communication enrolments are skipped and reported.

Usage:  .venv\\Scripts\\python -m scripts.split_individual_merges [--dry-run]
"""

import sys

from sqlalchemy import func, select

from app.db import SessionLocal
from app.enums import DistributorCategory, SourceKey
from app.models import CommEnrollment, DistributorRegistration, Organization, SalesActivity, SourceEvidence
from app.services import review, scoring
from app.services.arn_verification import sync_org_status
from app.services.ingest import RawProspect, ingest_prospect

AMFI_URL = "https://www.amfiindia.com/locate-distributor"


def main(dry_run: bool) -> None:
    db = SessionLocal()
    groups = db.execute(
        select(DistributorRegistration.organization_id)
        .where(DistributorRegistration.organization_id.is_not(None), DistributorRegistration.holder_type == "individual")
        .group_by(DistributorRegistration.organization_id).having(func.count() > 1)).scalars().all()
    busy = set(db.scalars(select(SalesActivity.organization_id).where(SalesActivity.organization_id.in_(groups)))) | \
        set(db.scalars(select(CommEnrollment.organization_id).where(CommEnrollment.organization_id.in_(groups))))
    created = skipped = 0
    for oid in groups:
        if oid in busy:
            skipped += 1
            continue
        org = db.get(Organization, oid)
        regs = db.scalars(select(DistributorRegistration).where(DistributorRegistration.organization_id == oid,
                                                                DistributorRegistration.holder_type == "individual")
                          .order_by(DistributorRegistration.id)).all()
        for reg in regs[1:]:
            created += 1
            if dry_run:
                continue
            reg.organization_id = None
            db.flush()
            res = ingest_prospect(db, RawProspect(
                name=reg.registered_name, source_key=SourceKey.AMFI_IMPORT, source_url=AMFI_URL,
                city=reg.city or org.city_name, state=reg.state or org.state, pincode=reg.pincode,
                claimed_arns=[reg.arn], category_hint=DistributorCategory.MFD,
                excerpt="Split from a record that had combined different people with the same name",
                data_subject="individual_professional"))
            new = res.organization
            if new.id == oid:  # safety: never re-attach to the same record
                raise RuntimeError(f"ARN {reg.arn} matched back to record {oid}")
            # The import resolves the city from the text; keep the record's city when the text alone doesn't.
            if new.city_id is None and org.city_id is not None:
                new.city_id, new.city_name, new.state = org.city_id, org.city_name, org.state
            if DistributorCategory.MFD not in (new.categories or []):
                new.categories = [*(new.categories or []), DistributorCategory.MFD]
                new.category = new.category or DistributorCategory.MFD
            reg.organization_id = new.id
            for ev in db.scalars(select(SourceEvidence).where(SourceEvidence.registration_id == reg.id)):
                ev.organization_id = new.id
            db.flush()
            sync_org_status(db, new, None)
            scoring.compute(db, new)
            review.refresh_review_reasons(db, new)
        if not dry_run:
            sync_org_status(db, org, None)
            scoring.compute(db, org)
            review.refresh_review_reasons(db, org)
            db.commit()
    print(f"records with >1 individual ARN: {len(groups)} | new records {'to create' if dry_run else 'created'}: {created} "
          f"| skipped (have activity/enrolments): {skipped}")


if __name__ == "__main__":
    main("--dry-run" in sys.argv)
