"""Dashboard, discovery jobs, imports, duplicates, exports and reports."""

import io
from pathlib import Path

import pandas as pd
from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import StreamingResponse
from sqlalchemy import func, select
from sqlalchemy.orm import Session, selectinload

from ..config import get_settings
from ..db import get_db
from ..enums import ArnStatus, ContactStatus, JobStatus, JobType, Priority, Role, SourceKey
from ..jobs import runner
from ..models import (
    BusinessContact,
    City,
    DiscoveryJob,
    DuplicateCandidate,
    ExportJob,
    JobEvent,
    Organization,
    SourceEvidence,
    User,
)
from ..schemas import ExportIn, JobCreate, JobOut
from ..security import can_export, can_manage, can_review, current_user, require
from ..services import amfi_import, audit, dedup, exporter, filestore, org_batch, review, scoring, usage
from ..services.ingest import IngestCache, RawContactPerson, RawProspect, ingest_prospect
from ..services.prospect_query import review_queue_condition

router = APIRouter(prefix="/api")
MAX_UPLOAD_BYTES = 25 * 1024 * 1024


# ------------------------------------------------------------------ overview dashboard

@router.get("/dashboard/overview")
def overview(db: Session = Depends(get_db), _: User = Depends(current_user)):
    live = Organization.merged_into_id.is_(None)

    def count(*conds) -> int:
        return db.scalar(select(func.count()).select_from(Organization).where(live, *conds)) or 0

    def orgs_with_contact(kind: str) -> int:
        return db.scalar(select(func.count(func.distinct(BusinessContact.organization_id))).join(
            Organization, Organization.id == BusinessContact.organization_id).where(
            live, BusinessContact.contact_type == kind, BusinessContact.is_public.is_(True),
            BusinessContact.verification_status != ContactStatus.INVALID)) or 0

    cities = db.scalars(select(City).order_by(City.sort_order)).all()
    by_city = dict(db.execute(select(Organization.city_id, func.count()).where(live).group_by(Organization.city_id)).all())
    by_city_verified = dict(db.execute(select(Organization.city_id, func.count()).where(
        live, Organization.arn_status == ArnStatus.VERIFIED_ACTIVE).group_by(Organization.city_id)).all())
    by_category = db.execute(select(Organization.category, func.count()).where(live).group_by(Organization.category)).all()
    by_priority = dict(db.execute(select(Organization.lead_priority, func.count()).where(live).group_by(Organization.lead_priority)).all())
    by_arn = dict(db.execute(select(Organization.arn_status, func.count()).where(live).group_by(Organization.arn_status)).all())
    by_contact = dict(db.execute(select(Organization.contact_status, func.count()).where(live).group_by(Organization.contact_status)).all())
    by_source = db.execute(select(SourceEvidence.source_key, func.count(func.distinct(SourceEvidence.organization_id)))
                           .where(SourceEvidence.field_name == "name").group_by(SourceEvidence.source_key)).all()
    total = count()
    target = sum(c.target_leads for c in cities if c.is_active)
    contact_verified = sum(by_contact.get(s, 0) for s in (ContactStatus.PUBLICLY_LISTED, ContactStatus.DELIVERABILITY_CHECKED, ContactStatus.MANUALLY_CONFIRMED))
    return {
        "total_prospects": total,
        "target": target,
        "progress_pct": round(100 * total / target, 1) if target else 0,
        "arn_verified": by_arn.get(ArnStatus.VERIFIED_ACTIVE, 0),
        "contact_verified": contact_verified,
        "with_public_email": orgs_with_contact("email"),
        "with_public_phone": orgs_with_contact("phone"),
        "high_priority": by_priority.get(Priority.HIGH, 0),
        "duplicates_pending": db.scalar(select(func.count()).select_from(DuplicateCandidate).where(DuplicateCandidate.status == "pending")) or 0,
        "duplicates_merged": db.scalar(select(func.count()).select_from(Organization).where(Organization.merged_into_id.is_not(None))) or 0,
        "pending_verification": count(review_queue_condition()),
        "unassigned_city": by_city.get(None, 0),
        "by_city": [{"city_id": c.id, "city": c.name, "target": c.target_leads, "count": by_city.get(c.id, 0),
                     "arn_verified": by_city_verified.get(c.id, 0)} for c in cities],
        "by_category": [{"category": k or "Unclassified", "count": v} for k, v in sorted(by_category, key=lambda x: -x[1])],
        "by_priority": [{"priority": p, "count": by_priority.get(p, 0)} for p in (Priority.HIGH, Priority.MEDIUM, Priority.LOW)]
                       + [{"priority": "Not scored", "count": by_priority.get(None, 0)}],
        "by_arn_status": [{"status": s.value, "count": by_arn.get(s.value, 0)} for s in ArnStatus],
        "by_contact_status": [{"status": s.value, "count": by_contact.get(s.value, 0)} for s in ContactStatus],
        "by_source": [{"source": k, "count": v} for k, v in by_source],
        "active_jobs": db.scalar(select(func.count()).select_from(DiscoveryJob).where(DiscoveryJob.status.in_(["queued", "running", "pause_requested"]))) or 0,
    }


# ------------------------------------------------------------------ jobs / discovery control

@router.get("/jobs", response_model=list[JobOut])
def list_jobs(limit: int = 50, db: Session = Depends(get_db), _: User = Depends(current_user)):
    return db.scalars(select(DiscoveryJob).order_by(DiscoveryJob.id.desc()).limit(min(limit, 200))).all()


@router.post("/jobs", response_model=JobOut)
def create_job(body: JobCreate, db: Session = Depends(get_db), user: User = Depends(can_manage)):
    if body.job_type not in JobType._value2member_map_:
        raise HTTPException(400, "Unknown job type")
    running = db.scalar(select(DiscoveryJob.id).where(DiscoveryJob.job_type == body.job_type,
                                                      DiscoveryJob.status.in_(["queued", "running", "pause_requested"])).limit(1))
    if running:
        raise HTTPException(409, f"A {body.job_type} job (#{running}) is already active")
    job = runner.create_job(db, body.job_type, body.params, user.id)
    audit.log(db, "job.create", user.id, "job", job.id, {"type": body.job_type, "params": body.params})
    db.commit()
    return job


@router.get("/jobs/{job_id}")
def job_detail(job_id: int, db: Session = Depends(get_db), _: User = Depends(current_user)):
    job = db.get(DiscoveryJob, job_id) or _404("Job")
    events = db.scalars(select(JobEvent).where(JobEvent.job_id == job_id).order_by(JobEvent.id.desc()).limit(200)).all()
    return {"job": JobOut.model_validate(job), "events": [
        {"id": e.id, "level": e.level, "source": e.source, "message": e.message, "at": e.created_at} for e in events]}


@router.post("/jobs/{job_id}/{action}", response_model=JobOut)
def control_job(job_id: int, action: str, db: Session = Depends(get_db), user: User = Depends(can_manage)):
    job = db.get(DiscoveryJob, job_id) or _404("Job")
    if action == "pause":
        runner.request_pause(db, job)
    elif action == "resume":
        runner.resume(db, job)
    elif action == "stop":
        runner.request_stop(db, job)
    else:
        raise HTTPException(400, "Action must be pause, resume or stop")
    audit.log(db, f"job.{action}", user.id, "job", job.id)
    db.commit()
    db.refresh(job)
    return job


@router.get("/quotas")
def quotas(db: Session = Depends(get_db), _: User = Depends(current_user)):
    s = get_settings()
    out = []
    for provider, limit, kind in (("google_places", s.places_daily_request_limit, "requests"),
                                  ("search_api", s.search_daily_request_limit, "requests"),
                                  ("anthropic", s.llm_daily_budget_usd, "usd"),
                                  ("email_verifier", s.email_verifier_daily_limit, "requests")):
        req, cost = usage.today(db, provider)
        out.append({"provider": provider, "requests_today": req, "cost_today_usd": round(cost, 4), "limit": limit, "limit_kind": kind})
    return out


# ------------------------------------------------------------------ imports

async def _read_upload(file: UploadFile) -> bytes:
    content = await file.read()
    if len(content) > MAX_UPLOAD_BYTES:
        raise HTTPException(413, "File too large (25 MB max)")
    if not (file.filename or "").lower().endswith((".csv", ".xlsx", ".xls")):
        raise HTTPException(400, "Upload a .csv, .xlsx or .xls file")
    return content


@router.post("/imports/amfi")
async def import_amfi(file: UploadFile = File(...), mode: str = Form("directory"), create_prospects: bool = Form(True),
                      dry_run: bool = Form(False), header_overrides: str | None = Form(None),
                      db: Session = Depends(get_db), user: User = Depends(can_review)):
    import json

    if mode not in ("directory", "suspended"):
        raise HTTPException(400, "mode must be 'directory' or 'suspended'")
    content = await _read_upload(file)
    overrides = json.loads(header_overrides) if header_overrides else None
    # Everything that talks to the database runs off the event loop (the upload itself can be 25 MB).
    return await run_in_threadpool(_archive_and_import, db, content, file.filename, user.id, mode, create_prospects,
                                   overrides, dry_run)


def _archive_and_import(db: Session, content: bytes, filename: str, user_id: int, mode: str, create_prospects: bool,
                        overrides: dict | None, dry_run: bool) -> dict:
    # Keep the original upload (audit trail), committed before the import runs, as before.
    name = filestore.safe_name(filename, "amfi_upload")
    filestore.put(db, f"uploads/amfi_{pd.Timestamp.utcnow():%Y%m%d_%H%M%S}_{name}", content, name)
    db.commit()
    return _run_amfi_import(db, content, filename, user_id, mode, create_prospects, overrides, dry_run)


def _run_amfi_import(db: Session, content: bytes, filename: str, user_id: int, mode: str, create_prospects: bool,
                     overrides: dict | None, dry_run: bool) -> dict:
    summary = amfi_import.import_amfi_file(db, content, filename, user_id, mode, create_prospects, overrides, dry_run,
                                           commit_chunks=not dry_run)
    if not dry_run:
        db.commit()  # the import's audit row, before the pass below (which may fail on some other firm)
        ids = db.scalars(select(Organization.id).where(Organization.lead_score.is_(None), Organization.merged_into_id.is_(None))
                         .order_by(Organization.id)).all()
        for orgs, batch in org_batch.batches(db, ids):  # a few queries per 200 firms, not ~12 per firm
            for org in orgs:
                scoring.compute(db, org, batch)
                review.refresh_review_reasons(db, org, batch)
        db.commit()
    return summary


IMPORT_CHUNK = 500  # rows per committed chunk of a prospect import
IMPORT_COLUMNS = ["name", "website", "phone", "email", "address", "city", "state", "arn", "contact_person", "designation", "source_url"]


@router.get("/imports/template")
def import_template(_: User = Depends(current_user)):
    buf = io.StringIO()
    pd.DataFrame(columns=IMPORT_COLUMNS).to_csv(buf, index=False)
    return StreamingResponse(iter([buf.getvalue()]), media_type="text/csv",
                             headers={"Content-Disposition": "attachment; filename=prospect_import_template.csv"})


@router.post("/imports/prospects")
async def import_prospects(file: UploadFile = File(...), source: str = Form("csv_import"),
                           db: Session = Depends(get_db), user: User = Depends(require(Role.MANAGER, Role.COMPLIANCE))):
    """Generic CSV/XLSX import (incl. manually compiled LinkedIn research). Every row needs a source_url."""
    if source not in (SourceKey.CSV_IMPORT, SourceKey.LINKEDIN_IMPORT):
        raise HTTPException(400, "source must be csv_import or linkedin_manual_import")
    content = await _read_upload(file)
    return await run_in_threadpool(_run_prospect_import, db, content, file.filename, source, user)


def _run_prospect_import(db: Session, content: bytes, filename: str, source: str, user: User) -> dict:
    df = (pd.read_excel(io.BytesIO(content), dtype=str) if filename.lower().endswith((".xlsx", ".xls"))
          else pd.read_csv(io.BytesIO(content), dtype=str, encoding_errors="replace")).fillna("")
    df.columns = [c.strip().lower().replace(" ", "_") for c in df.columns]
    if "name" not in df.columns or "source_url" not in df.columns:
        raise HTTPException(400, f"Required columns: name, source_url. Template columns: {', '.join(IMPORT_COLUMNS)}")
    created = matched = 0
    errors = []
    rps: list[RawProspect] = []
    for i, r in df.iterrows():
        if not r.get("name", "").strip():
            continue
        if not r.get("source_url", "").strip():
            errors.append(f"Row {i + 2}: source_url is required for provenance")
            continue
        rps.append(RawProspect(
            name=r["name"].strip(), source_key=source, source_url=r["source_url"].strip(), website=r.get("website") or None,
            phones=[r["phone"]] if r.get("phone") else [], emails=[r["email"]] if r.get("email") else [],
            address=r.get("address") or None, city=r.get("city") or None, state=r.get("state") or None,
            claimed_arns=[r["arn"]] if r.get("arn") else [],
            persons=[RawContactPerson(r["contact_person"], r.get("designation") or None)] if r.get("contact_person") else [],
            excerpt=f"Imported from {filename} by {user.email}",
        ))
    # 500 rows at a time: their lookups prefetched, their changes written with one flush (see IngestCache), the
    # firms they touched scored and reviewed, and committed, so a long file does not hold one long transaction
    # and every committed firm is complete. A firm on rows of two chunks is scored twice and ends up the same.
    cache = IngestCache(db)
    done = None  # (rows, created, matched) as of the last committed chunk
    try:
        for start in range(0, len(rps), IMPORT_CHUNK):
            part = rps[start:start + IMPORT_CHUNK]
            cache.prefetch(part)
            touched = []
            for rp in part:
                res = ingest_prospect(db, rp, cache=cache)
                touched.append(res.organization.id)
                created += res.created
                matched += not res.created
            db.flush()
            for orgs, batch in org_batch.batches(db, sorted(set(touched))):
                for org in orgs:
                    scoring.compute(db, org, batch)
                    review.refresh_review_reasons(db, org, batch)
            db.commit()
            done = (start + len(part), created, matched)
    except Exception as e:
        if done is not None:
            db.rollback()
            audit.log(db, "import.prospects", user.id, "import", filename,
                      {"created": done[1], "matched": done[2], "source": source, "partial": True, "rows_committed": done[0],
                       "rows_total": len(rps), "error": f"{type(e).__name__}: {e}"[:300]})
            db.commit()
        raise
    audit.log(db, "import.prospects", user.id, "import", filename, {"created": created, "matched": matched, "source": source})
    db.commit()
    return {"rows": len(df), "created": created, "matched_existing": matched, "errors": errors[:100]}


# ------------------------------------------------------------------ duplicates

@router.get("/duplicates")
def list_duplicates(status: str = "pending", limit: int = 100, db: Session = Depends(get_db), _: User = Depends(current_user)):
    cands = db.scalars(select(DuplicateCandidate).where(DuplicateCandidate.status == status)
                       .order_by(DuplicateCandidate.score.desc()).limit(min(limit, 500))).all()
    ids = {c.org_a_id for c in cands} | {c.org_b_id for c in cands}
    # Contacts and locations in two batched queries, not two per firm (up to 1,000 firms on a page).
    orgs = {o.id: o for o in db.scalars(select(Organization).where(Organization.id.in_(ids))
                                        .options(selectinload(Organization.contacts), selectinload(Organization.locations)))}

    def brief(o: Organization) -> dict:
        return {"id": o.id, "prospect_code": o.prospect_code, "name": o.name, "city": o.city_name, "website": o.website,
                "arn_status": o.arn_status, "lead_score": o.lead_score, "source": o.primary_source,
                "contacts": [f"{c.contact_type}: {c.value}" for c in o.contacts if c.contact_type != "person"][:4],
                "address": next((l.address for l in o.locations if l.address), None)}

    return [{"id": c.id, "score": c.score, "reasons": c.reasons, "status": c.status,
             "a": brief(orgs[c.org_a_id]), "b": brief(orgs[c.org_b_id])} for c in cands if c.org_a_id in orgs and c.org_b_id in orgs]


@router.post("/duplicates/{cand_id}/merge")
def merge_duplicate(cand_id: int, keep_id: int, db: Session = Depends(get_db), user: User = Depends(can_review)):
    cand = db.get(DuplicateCandidate, cand_id) or _404("Duplicate candidate")
    if keep_id not in (cand.org_a_id, cand.org_b_id):
        raise HTTPException(400, "keep_id must be one of the pair")
    merge_id = cand.org_b_id if keep_id == cand.org_a_id else cand.org_a_id
    try:
        keep = dedup.merge_organizations(db, keep_id, merge_id, user.id)
    except ValueError as e:
        raise HTTPException(400, str(e))
    from ..services import arn_verification, contact_verification

    contact_verification.refresh_org_contact_status(keep)
    arn_verification.sync_org_status(db, keep, user.id)
    scoring.compute(db, keep)
    review.refresh_review_reasons(db, keep)
    db.commit()
    return {"kept": keep.id, "merged": merge_id}


@router.post("/duplicates/{cand_id}/dismiss")
def dismiss_duplicate(cand_id: int, db: Session = Depends(get_db), user: User = Depends(can_review)):
    from datetime import datetime, timezone

    cand = db.get(DuplicateCandidate, cand_id) or _404("Duplicate candidate")
    cand.status, cand.resolved_by_id, cand.resolved_at = "dismissed", user.id, datetime.now(timezone.utc)
    audit.log(db, "duplicate.dismiss", user.id, "duplicate", cand.id)
    for oid in (cand.org_a_id, cand.org_b_id):
        org = db.get(Organization, oid)
        if org:
            review.refresh_review_reasons(db, org)
    db.commit()
    return {"ok": True}


# ------------------------------------------------------------------ exports & reports

@router.get("/exports/types")
def export_types(_: User = Depends(current_user)):
    return [{"key": k, "label": v} for k, v in exporter.EXPORT_TYPES.items()]


@router.post("/exports")
def create_export(body: ExportIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    if body.export_type not in exporter.EXPORT_TYPES:
        raise HTTPException(400, "Unknown export type")
    params = body.model_dump()
    if user.role == Role.RM:
        params.update(export_type="rm", rm_id=user.id, include_suppressed=False)
    elif user.role not in (Role.ADMIN, Role.MANAGER, Role.COMPLIANCE):
        raise HTTPException(403, "Your role cannot export data")
    if body.include_suppressed and user.role not in (Role.ADMIN, Role.COMPLIANCE):
        raise HTTPException(403, "Only compliance can export suppressed records")
    job = exporter.run_export(db, params, user.id)
    db.commit()
    return {"id": job.id, "rows": job.row_count, "file": Path(job.file_path).name}


@router.get("/exports")
def list_exports(db: Session = Depends(get_db), user: User = Depends(current_user)):
    q = select(ExportJob, User.email).outerjoin(User, User.id == ExportJob.user_id).order_by(ExportJob.id.desc()).limit(100)
    if user.role == Role.RM:
        q = q.where(ExportJob.user_id == user.id)
    return [{"id": e.id, "type": e.export_type, "format": e.file_format, "rows": e.row_count, "filters": e.filters,
             "file": Path(e.file_path).name if e.file_path else None, "user": email, "created_at": e.created_at}
            for e, email in db.execute(q).all()]


@router.get("/exports/{export_id}/download")
def download_export(export_id: int, db: Session = Depends(get_db), user: User = Depends(current_user)):
    e = db.get(ExportJob, export_id) or _404("Export")
    if user.role == Role.RM and e.user_id != user.id:
        raise HTTPException(403, "Not your export")
    f = filestore.get(db, e.file_path) if (e.file_path or "").startswith("exports/") else None
    if not f:
        raise HTTPException(404, "Export file no longer available")
    audit.log(db, "export.download", user.id, "export", e.id)
    db.commit()
    return filestore.download(f)


@router.get("/reports/data-quality")
def data_quality(db: Session = Depends(get_db), _: User = Depends(current_user)):
    return exporter.data_quality_report(db)


@router.get("/reports/data-quality.xlsx")
def data_quality_file(db: Session = Depends(get_db), user: User = Depends(can_export)):
    f = exporter.data_quality_xlsx(db)
    audit.log(db, "report.data_quality", user.id)
    db.commit()
    return filestore.download(f)


def _404(what: str):
    raise HTTPException(404, f"{what} not found")
