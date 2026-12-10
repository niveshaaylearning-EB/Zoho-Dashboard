"""Excel/CSV exports with source attribution and verification timestamps, plus a data-quality report."""

import io
from datetime import datetime, timezone

import pandas as pd
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..enums import ArnStatus, ContactStatus, Priority, ReviewStatus
from ..models import (
    BusinessContact,
    DistributorRegistration,
    DuplicateCandidate,
    ExportJob,
    Organization,
    SourceEvidence,
    StoredFile,
)
from . import audit, filestore, governance
from .prospect_query import ProspectFilters, build_query, load_options, name_sources, review_queue_condition, to_row

EXPORT_TYPES = {
    "all": "All eligible records",
    "by_city": "By city",
    "by_category": "By distributor type",
    "arn_verified": "ARN-verified records only",
    "verified_contacts": "Prospects with verified business contacts",
    "high_priority": "High-priority prospects",
    "rm": "Records assigned to an RM",
}

COLUMNS = [
    ("prospect_code", "Prospect ID"), ("name", "Company / Distributor Name"), ("arn", "ARN Number"), ("arn_status", "ARN Status"),
    ("category", "Distributor Category"), ("products", "Products Sold"), ("contact_person", "Contact Person"),
    ("designation", "Designation"), ("business_mobile", "Business Mobile"), ("business_email", "Business Email"),
    ("website", "Website"), ("city", "City"), ("state", "State"), ("address", "Business Address"),
    ("source_name", "Source Name"), ("source_url", "Source URL"), ("last_verified_at", "Last Verified Date"),
    ("contact_status", "Contact Verification Status"), ("lead_score", "Lead Score"), ("lead_priority", "Lead Priority"),
    ("assigned_rm", "Assigned Relationship Manager"), ("pipeline_status", "Outreach Status"),
    ("last_contacted_at", "Last Contacted Date"), ("next_follow_up_at", "Next Follow-up Date"), ("remarks", "Remarks"),
    ("identity_status", "Identity Verification"), ("review_status", "Review Status"),
]


def _filters_for(params: dict) -> ProspectFilters:
    t = params.get("export_type", "all")
    f = ProspectFilters(city_id=params.get("city_id"), state=params.get("state"), category=params.get("category"),
                        include_dnc=bool(params.get("include_suppressed", False)))
    if t == "arn_verified":
        f.arn_status = ArnStatus.VERIFIED_ACTIVE
    elif t == "high_priority":
        f.priority = Priority.HIGH
    elif t == "rm":
        f.rm_id = params.get("rm_id")
    q = build_query(f).where(Organization.review_status != ReviewStatus.REJECTED)
    if t == "verified_contacts":
        q = q.where(Organization.contact_status.in_([ContactStatus.PUBLICLY_LISTED, ContactStatus.DELIVERABILITY_CHECKED,
                                                     ContactStatus.MANUALLY_CONFIRMED]))
    return q


def _evidence_sheet(db: Session, org_ids: list[int]) -> pd.DataFrame:
    if not org_ids:
        return pd.DataFrame(columns=["Prospect ID", "Field", "Value", "Source", "Source URL", "Captured At (UTC)"])
    recs = []
    for chunk in range(0, len(org_ids), 500):
        ids = org_ids[chunk:chunk + 500]
        codes = dict(db.execute(select(Organization.id, Organization.prospect_code).where(Organization.id.in_(ids))).all())
        for e in db.scalars(select(SourceEvidence).where(SourceEvidence.organization_id.in_(ids), SourceEvidence.field_name != "page_text")
                            .order_by(SourceEvidence.organization_id, SourceEvidence.captured_at, SourceEvidence.id)):
            recs.append({"Prospect ID": codes.get(e.organization_id), "Field": e.field_name, "Value": e.field_value,
                         "Source": e.source_key, "Source URL": e.source_url,
                         "Captured At (UTC)": e.captured_at.replace(tzinfo=None) if e.captured_at else None})
    return pd.DataFrame(recs)


def _naive(v):
    return v.replace(tzinfo=None) if isinstance(v, datetime) and v.tzinfo else v


def run_export(db: Session, params: dict, user_id: int) -> ExportJob:
    # Firm by firm in id order, as SQLite returned them before the move (PostgreSQL has no natural order).
    orgs = list(db.scalars(_filters_for(params).options(*load_options()).order_by(Organization.id)).unique())
    if not params.get("include_suppressed"):
        # Suppression list is authoritative even if the DNC flag was not yet propagated.
        blocked = governance.suppressed_ids(db, orgs)
        orgs = [o for o in orgs if o.id not in blocked]
    srcs = name_sources(db, [o.id for o in orgs])
    data = [to_row(o, srcs.get(o.id)) for o in orgs]
    generated = datetime.now(timezone.utc)
    records = []
    for r in data:
        d = r.model_dump()
        d["products"] = ", ".join(d["products"])
        records.append({label: _naive(d[key]) for key, label in COLUMNS})
    df = pd.DataFrame(records, columns=[label for _, label in COLUMNS])
    df["Export Generated At (UTC)"] = generated.replace(tzinfo=None)

    fmt = params.get("file_format", "xlsx")
    stamp = generated.strftime("%Y%m%d_%H%M%S")
    name = f"prospects_{params.get('export_type', 'all')}_{stamp}.{fmt}"
    buf = io.BytesIO()
    if fmt == "csv":
        df.to_csv(buf, index=False, encoding="utf-8-sig")
    else:
        with pd.ExcelWriter(buf, engine="openpyxl") as xw:
            df.to_excel(xw, sheet_name="Prospects", index=False)
            _evidence_sheet(db, [r.id for r in data]).to_excel(xw, sheet_name="Source Evidence", index=False)
            pd.DataFrame([
                {"Item": "Export type", "Value": EXPORT_TYPES.get(params.get("export_type", "all"))},
                {"Item": "Generated at (UTC)", "Value": generated.isoformat()},
                {"Item": "Rows", "Value": len(df)},
                {"Item": "Suppressed records included", "Value": bool(params.get("include_suppressed"))},
                {"Item": "Notice", "Value": "Internal use only. Outreach requires an approved workflow; respect Do-Not-Contact records."},
            ]).to_excel(xw, sheet_name="About", index=False)
            for ws in xw.book.worksheets:
                for col in ws.columns:
                    ws.column_dimensions[col[0].column_letter].width = min(45, max(12, max(len(str(c.value or "")) for c in col[:50]) + 2))
    key = filestore.put(db, f"exports/{name}", buf.getvalue(), name)
    job = ExportJob(user_id=user_id, export_type=params.get("export_type", "all"), file_format=fmt, filters=params,
                    row_count=len(df), file_path=key)
    db.add(job)
    audit.log(db, "export.create", user_id, "export", None, {"params": params, "rows": len(df), "file": name})
    db.flush()
    return job


def data_quality_report(db: Session) -> dict:
    live = select(Organization).where(Organization.merged_into_id.is_(None)).subquery()
    total = db.scalar(select(func.count()).select_from(live)) or 0

    def count(*conds) -> int:
        return db.scalar(select(func.count()).select_from(Organization).where(Organization.merged_into_id.is_(None), *conds)) or 0

    def pct(n: int) -> float:
        return round(100 * n / total, 1) if total else 0.0

    with_email = db.scalar(select(func.count(func.distinct(BusinessContact.organization_id))).where(
        BusinessContact.contact_type == "email", BusinessContact.verification_status != ContactStatus.INVALID)) or 0
    with_phone = db.scalar(select(func.count(func.distinct(BusinessContact.organization_id))).where(
        BusinessContact.contact_type == "phone", BusinessContact.verification_status != ContactStatus.INVALID)) or 0
    invalid_contacts = db.scalar(select(func.count()).select_from(BusinessContact).where(BusinessContact.verification_status == ContactStatus.INVALID)) or 0
    no_evidence = db.scalar(select(func.count()).select_from(Organization).where(
        Organization.merged_into_id.is_(None), ~Organization.id.in_(select(SourceEvidence.organization_id).where(SourceEvidence.organization_id.is_not(None))))) or 0
    expiring = db.scalar(select(func.count()).select_from(BusinessContact).where(BusinessContact.expires_at.is_not(None))) or 0
    metrics = [
        ("Total unique prospects", total, 100.0),
        ("ARN verified active", count(Organization.arn_status == ArnStatus.VERIFIED_ACTIVE), None),
        ("ARN pending verification", count(Organization.arn_status == ArnStatus.PENDING), None),
        ("ARN expired / suspended", count(Organization.arn_status.in_([ArnStatus.VERIFIED_EXPIRED, ArnStatus.SUSPENDED])), None),
        ("With usable business email", with_email, None),
        ("With usable business phone", with_phone, None),
        ("Contact status: Publicly Listed or better", count(Organization.contact_status.in_(
            [ContactStatus.PUBLICLY_LISTED, ContactStatus.DELIVERABILITY_CHECKED, ContactStatus.MANUALLY_CONFIRMED])), None),
        ("No usable contact", count(Organization.contact_status.in_([ContactStatus.UNVERIFIED, ContactStatus.INVALID])), None),
        ("Unclassified category", count(Organization.category.in_(["Unclassified"]) | Organization.category.is_(None)), None),
        ("Not yet scored", count(Organization.lead_score.is_(None)), None),
        ("Records without source evidence", no_evidence, None),
        ("Pending manual review", count(review_queue_condition()), None),
        ("Do-not-contact", count(Organization.do_not_contact.is_(True)), None),
    ]
    return {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "metrics": [{"metric": m, "count": c, "percent": p if p is not None else pct(c)} for m, c, p in metrics],
        "invalid_contacts": invalid_contacts,
        "places_cached_contacts_pending_expiry": expiring,
        "pending_duplicate_pairs": db.scalar(select(func.count()).select_from(DuplicateCandidate).where(DuplicateCandidate.status == "pending")) or 0,
        "official_registrations_on_file": db.scalar(select(func.count()).select_from(DistributorRegistration)) or 0,
        "registrations_unlinked": db.scalar(select(func.count()).select_from(DistributorRegistration).where(DistributorRegistration.organization_id.is_(None))) or 0,
    }


def data_quality_xlsx(db: Session) -> StoredFile:
    """The data-quality report as an Excel file, kept with the exports (as the folder copy was before)."""
    rep = data_quality_report(db)
    name = f"data_quality_{datetime.now(timezone.utc):%Y%m%d_%H%M%S}.xlsx"
    buf = io.BytesIO()
    with pd.ExcelWriter(buf, engine="openpyxl") as xw:
        pd.DataFrame(rep["metrics"]).to_excel(xw, sheet_name="Metrics", index=False)
        pd.DataFrame([{k: v for k, v in rep.items() if k != "metrics"}]).T.reset_index().rename(
            columns={"index": "Item", 0: "Value"}).to_excel(xw, sheet_name="Other", index=False)
    return filestore.get(db, filestore.put(db, f"exports/{name}", buf.getvalue(), name))
