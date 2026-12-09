"""Administrator-assisted AMFI import.

Workflow: an administrator searches https://www.amfiindia.com/locate-distributor in a normal
browser, uses the site's own download button, and uploads the file here. We never call AMFI's
internal endpoints or automate the site.

Residence telephone numbers are deliberately ignored (private information).
"""

import io
import re
from datetime import datetime, timezone

import pandas as pd
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..enums import ArnStatus, DistributorCategory, SourceKey
from ..models import DistributorRegistration, Organization, SourceEvidence
from . import audit, review, scoring
from .arn_verification import AMFI_URL, set_registration_status, status_from_validity, sync_org_status
from .ingest import IngestCache, RawProspect, ingest_prospect
from .normalization import guess_holder_type, normalize_arn, normalize_name, parse_date
from .org_batch import batches

HEADER_SYNONYMS: dict[str, list[str]] = {
    "arn": ["arn", "arn no", "arn number", "arn code", "arn no."],
    "name": ["arn holder's name", "arn holders name", "arn holder name", "name", "distributor name", "holder name", "arn holder"],
    "address": ["address", "office address", "address1"],
    "pincode": ["pin", "pincode", "pin code"],
    "email": ["email", "email id", "e-mail", "email address"],
    "city": ["city"],
    "state": ["state"],
    "phone_office": ["telephone (o)", "telephone o", "tel (o)", "office phone", "telephone office", "mobile", "contact no", "phone"],
    "phone_residence": ["telephone (r)", "telephone r", "tel (r)", "residence phone"],
    "valid_till": ["arn valid till", "valid till", "valid upto", "arn validity", "validity", "valid to"],
    "valid_from": ["arn valid from", "valid from", "registration date"],
    "kyd": ["kyd compliant", "kyd", "kyd status"],
    "euin": ["euin"],
    "status": ["status", "arn status", "remarks"],
}


def _norm_header(h: str) -> str:
    return re.sub(r"\s+", " ", str(h).replace("’", "'").strip().lower())


def map_headers(columns: list[str], overrides: dict[str, str] | None = None) -> tuple[dict[str, str], list[str]]:
    """Returns ({field: column}, unmapped_columns)."""
    mapping: dict[str, str] = {}
    lookup = {syn: field for field, syns in HEADER_SYNONYMS.items() for syn in syns}
    for col in columns:
        field = lookup.get(_norm_header(col))
        if field and field not in mapping:
            mapping[field] = col
    for field, col in (overrides or {}).items():
        if col in columns:
            mapping[field] = col
    used = set(mapping.values())
    return mapping, [c for c in columns if c not in used]


def read_table(content: bytes, filename: str) -> pd.DataFrame:
    name = filename.lower()
    if name.endswith((".xlsx", ".xls")):
        raw = pd.read_excel(io.BytesIO(content), dtype=str, header=None)
    else:
        raw = pd.read_csv(io.BytesIO(content), dtype=str, header=None, encoding_errors="replace")
    # AMFI exports may carry title rows above the header; find the first row mentioning ARN.
    header_idx = 0
    for i in range(min(15, len(raw))):
        if any(_norm_header(v).startswith("arn") for v in raw.iloc[i].fillna("")):
            header_idx = i
            break
    df = raw.iloc[header_idx + 1:].copy()
    df.columns = [str(c).strip() for c in raw.iloc[header_idx].fillna("")]
    return df.dropna(how="all").fillna("")


def _date(v: str):
    return parse_date(v)


CHUNK_ROWS = 500


def import_amfi_file(db: Session, content: bytes, filename: str, user_id: int, mode: str = "directory",
                     create_prospects: bool = True, header_overrides: dict[str, str] | None = None,
                     dry_run: bool = False, commit_chunks: bool = False) -> dict:
    """Rows are processed CHUNK_ROWS at a time: what a chunk looks up is fetched with a few queries
    (ingest.IngestCache) and its changes are written with one flush, so a 2,000-row file costs a few hundred
    round trips, not tens of thousands. commit_chunks commits after each chunk (the upload endpoint), so a
    long file does not hold one long transaction."""
    df = read_table(content, filename)
    mapping, unmapped = map_headers(list(df.columns), header_overrides)
    summary = {"filename": filename, "mode": mode, "rows": len(df), "column_mapping": mapping, "unmapped_columns": unmapped,
               "registrations_created": 0, "registrations_updated": 0, "status_changes": 0, "prospects_created": 0,
               "prospects_matched": 0, "duplicates_in_file": [], "errors": [], "dry_run": dry_run}
    if "arn" not in mapping:
        summary["errors"].append("No ARN column found. Map it explicitly via header overrides.")
        return summary
    if mode == "directory" and "name" not in mapping:
        summary["errors"].append("No ARN holder name column found.")
        return summary

    now = datetime.now(timezone.utc)
    source_desc = f"AMFI Locate Distributor export '{filename}' imported {now:%Y-%m-%d %H:%M} UTC"
    seen: set[str] = set()
    touched_orgs: set[int] = set()
    created_orgs: set[int] = set()  # firms this import created (scored again whenever a later chunk touches them)
    # Website ARN claims, loaded once (a per-row lookup would rescan the evidence table for every row).
    claims: dict[str, set[int]] = {}
    for value, oid in db.execute(select(SourceEvidence.field_value, SourceEvidence.organization_id)
                                 .where(SourceEvidence.field_name == "claimed_arn", SourceEvidence.organization_id.is_not(None))):
        claims.setdefault(value, set()).add(oid)

    def col(row, field):
        c = mapping.get(field)
        return str(row[c]).strip() if c else ""

    rows: list[tuple[int, str, object]] = []
    for idx, row in df.iterrows():
        line = int(idx) + 1
        arn = normalize_arn(col(row, "arn"))
        if not arn:
            if any(str(v).strip() for v in row.values):
                summary["errors"].append(f"Row {line}: missing/invalid ARN '{col(row, 'arn')}'")
            continue
        if arn in seen:
            summary["duplicates_in_file"].append(arn)
            continue
        seen.add(arn)
        if not dry_run:
            rows.append((line, arn, row))

    def prospect(row, arn: str, name: str, individual: bool) -> RawProspect:
        return RawProspect(
            name=name, source_key=SourceKey.AMFI_IMPORT, source_url=AMFI_URL, address=col(row, "address") or None,
            city=col(row, "city") or None, state=col(row, "state") or None, pincode=col(row, "pincode") or None,
            emails=[col(row, "email")] if col(row, "email") else [],
            phones=[col(row, "phone_office")] if col(row, "phone_office") else [],
            claimed_arns=[arn], category_hint=DistributorCategory.MFD, excerpt=source_desc,
            data_subject="individual_professional" if individual else "business",
        )

    cache = IngestCache(db) if rows else None
    committed: dict | None = None  # the summary as of the last committed chunk
    try:
        for start in range(0, len(rows), CHUNK_ROWS):
            part = rows[start:start + CHUNK_ROWS]
            # Look-alike prospects for the prefetch (the holder type is decided per row below, from the same name).
            preview = [prospect(row, arn, col(row, "name"), guess_holder_type(col(row, "name")) == "individual")
                       for _, arn, row in part if mode == "directory" and create_prospects and col(row, "name")]
            cache.prefetch(preview, arns=[arn for _, arn, _ in part],
                           org_ids=[oid for _, arn, _ in part for oid in claims.get(arn, ())])
            chunk_orgs: set[int] = set()
            for line, arn, row in part:
                _import_row(db, cache, summary, line, arn, row, col, mode, create_prospects, user_id, source_desc, claims,
                            chunk_orgs, prospect, created_orgs)
            db.flush()
            touched_orgs |= chunk_orgs
            if commit_chunks:
                # Each committed chunk is complete on its own (firm status synced, new firms scored), so a later
                # chunk failing leaves no firm half-imported.
                _settle_firms(db, chunk_orgs, user_id, created_orgs)
                db.commit()
                committed = {**_counts(summary), "rows_committed": start + len(part)}
    except Exception as e:
        if committed is not None:
            db.rollback()
            audit.log(db, "import.amfi", user_id, "import", filename,
                      {**committed, "partial": True, "rows_total": len(rows), "error": f"{type(e).__name__}: {e}"[:300]})
            db.commit()
        raise

    db.flush()
    if not commit_chunks:
        # Registrations read for 200 firms per query (a city's file touches thousands of firms).
        for orgs, batch in batches(db, sorted(touched_orgs), loads=()):
            for org in orgs:
                sync_org_status(db, org, user_id, batch=batch)
    summary["duplicates_in_file"] = sorted(set(summary["duplicates_in_file"]))
    summary["errors"] = summary["errors"][:100]
    if not dry_run:
        audit.log(db, "import.amfi", user_id, "import", filename, {k: v for k, v in summary.items() if k != "errors"})
    db.flush()
    return summary


def _counts(summary: dict) -> dict:
    return {k: (len(set(v)) if isinstance(v, list) else v) for k, v in summary.items() if k != "errors"}


def _settle_firms(db: Session, org_ids: set[int], user_id, created: set[int]) -> None:
    """Firm status from its registrations for these firms, then a score and review reasons for the new ones: those
    with no score yet, and those this import created, again, so a firm that rows in several chunks add to ends up
    scored on all of them, as when the whole file was one transaction. A few queries per 200 firms."""
    for orgs, batch in batches(db, sorted(org_ids), loads=()):
        for org in orgs:
            sync_org_status(db, org, user_id, batch=batch)
    db.flush()
    unscored = set(db.scalars(select(Organization.id).where(Organization.id.in_(org_ids - created), Organization.lead_score.is_(None),
                                                             Organization.merged_into_id.is_(None))))
    for orgs, batch in batches(db, sorted(unscored | (org_ids & created))):
        for org in orgs:
            scoring.compute(db, org, batch)
            review.refresh_review_reasons(db, org, batch)
    db.flush()


def _import_row(db: Session, cache: IngestCache, summary: dict, line: int, arn: str, row, col, mode: str,
                create_prospects: bool, user_id, source_desc: str, claims: dict[str, set[int]], touched_orgs: set[int],
                prospect, created_orgs: set[int] | None = None) -> None:
    name = col(row, "name")
    valid_till, valid_from = _date(col(row, "valid_till")), _date(col(row, "valid_from"))
    status = ArnStatus.SUSPENDED if mode == "suspended" else status_from_validity(valid_till, col(row, "status"))

    reg = cache.registration(arn)
    if reg is None:
        if mode == "suspended" and not name:
            name = arn
        reg = DistributorRegistration(arn=arn, registered_name=name or arn, normalized_name=normalize_name(name),
                                      holder_type=guess_holder_type(name))
        db.add(reg)
        if not cache.ids.assign(reg):
            db.flush()
        cache.add_registration(reg)
        summary["registrations_created"] += 1
    else:
        summary["registrations_updated"] += 1
    if name:
        reg.registered_name, reg.normalized_name, reg.holder_type = name, normalize_name(name), guess_holder_type(name)
    reg.valid_till = valid_till or reg.valid_till
    reg.valid_from = valid_from or reg.valid_from
    reg.address = col(row, "address") or reg.address
    reg.city = col(row, "city") or reg.city
    reg.state = col(row, "state") or reg.state
    reg.pincode = col(row, "pincode") or reg.pincode
    reg.kyd_compliant = col(row, "kyd") or reg.kyd_compliant
    reg.euin = col(row, "euin") or reg.euin
    if mode == "suspended":
        reg.suspended_reason = col(row, "status") or "Listed in AMFI suspended/terminated ARN list"
    reg.verification_source = source_desc
    if set_registration_status(db, reg, status, "amfi_assisted_import",
                               f"{source_desc}; row {line}; valid_till={valid_till}", AMFI_URL, user_id):
        summary["status_changes"] += 1
    db.add(SourceEvidence(registration_id=reg.id, organization_id=reg.organization_id, source_key=SourceKey.AMFI_IMPORT,
                          source_url=AMFI_URL, field_name="arn_record",
                          field_value=f"{arn} | {name} | valid_till={valid_till} | status={status}",
                          excerpt=source_desc))

    # Link organizations that already claimed this ARN (e.g. from their website).
    for oid in claims.get(arn, ()):
        if reg.organization_id is None:
            reg.organization_id = oid
        touched_orgs.add(oid)

    if mode == "directory" and create_prospects and name:
        rp = prospect(row, arn, name, reg.holder_type == "individual")
        res = ingest_prospect(db, rp, cache=cache)
        if reg.organization_id is None:
            reg.organization_id = res.organization.id
        touched_orgs.add(res.organization.id)
        if res.created:
            summary["prospects_created"] += 1
            if created_orgs is not None:
                created_orgs.add(res.organization.id)
            if DistributorCategory.MFD not in (res.organization.categories or []):
                res.organization.categories = [*(res.organization.categories or []), DistributorCategory.MFD]
                res.organization.category = res.organization.category or DistributorCategory.MFD
        else:
            summary["prospects_matched"] += 1
    elif reg.organization_id:
        touched_orgs.add(reg.organization_id)
