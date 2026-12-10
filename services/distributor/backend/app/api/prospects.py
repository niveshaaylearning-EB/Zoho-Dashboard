"""Prospect database, detail, editing, verification actions and sales pipeline."""

from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from ..db import get_db, sqlite_limit, sqlite_offset
from ..enums import (
    OUTREACH_STATUSES,
    ArnStatus,
    ContactStatus,
    DistributorCategory,
    PipelineStatus,
    Product,
    ReviewStatus,
    Role,
    SourceKey,
)
from ..models import (
    BusinessContact,
    DistributorRegistration,
    LeadScore,
    Organization,
    ProductSpecialization,
    RMAssignment,
    SalesActivity,
    SourceEvidence,
    SuppressionRecord,
    User,
    VerificationHistory,
)
from ..schemas import (
    ActivityIn,
    ArnVerifyIn,
    BulkUpdate,
    ContactIn,
    ContactVerifyIn,
    ProspectCreate,
    ProspectPage,
    ProspectUpdate,
    ReviewIn,
    ScoreOverride,
)
from ..security import can_edit_pipeline, can_review, current_user, require
from ..services import arn_verification, audit, contact_verification, governance, linkedin_people, review, scoring
from ..services.ingest import RawContactPerson, RawProspect, add_evidence, ingest_prospect, upsert_contact
from ..services.normalization import identity_domain, normalize_email, normalize_name, normalize_phone, normalize_url
from ..services.prospect_query import ProspectFilters, apply_sort, build_query, load_options, name_sources, review_queue_condition, rows, to_row

router = APIRouter(prefix="/api")


def _org(db: Session, org_id: int) -> Organization:
    org = db.get(Organization, org_id)
    if not org:
        raise HTTPException(404, "Prospect not found")
    if org.merged_into_id:
        raise HTTPException(410, f"Merged into prospect {org.merged_into_id}")
    return org


def _recompute(db: Session, org: Organization) -> None:
    contact_verification.refresh_org_contact_status(org)
    arn_verification.sync_org_status(db, org)
    scoring.compute(db, org)
    review.refresh_review_reasons(db, org)


@router.get("/prospects", response_model=ProspectPage)
def list_prospects(
    q: str | None = None, city_id: int | None = None, state: str | None = None, category: str | None = None, arn_status: str | None = None,
    contact_status: str | None = None, priority: str | None = None, pipeline_status: str | None = None,
    review_status: str | None = None, rm_id: int | None = None, product: str | None = None, source: str | None = None,
    has_email: bool | None = None, has_phone: bool | None = None, min_score: int | None = None, mine: bool = False,
    sort: str | None = None, page: int = Query(1, ge=1), page_size: int = Query(50, ge=1, le=500),
    db: Session = Depends(get_db), user: User = Depends(current_user),
):
    f = ProspectFilters(q=q, city_id=city_id, state=state, category=category, arn_status=arn_status, contact_status=contact_status,
                        priority=priority, pipeline_status=pipeline_status, review_status=review_status,
                        rm_id=user.id if mine else rm_id, product=product, source=source, has_email=has_email,
                        has_phone=has_phone, min_score=min_score)
    base = build_query(f)
    total = db.scalar(select(func.count()).select_from(base.subquery())) or 0
    items = rows(db, apply_sort(base, sort).offset((page - 1) * page_size).limit(page_size))
    return ProspectPage(items=items, total=total, page=page, page_size=page_size)


@router.get("/prospects/meta")
def prospect_meta(_: User = Depends(current_user)):
    return {
        "categories": [c.value for c in DistributorCategory], "products": [p.value for p in Product],
        "arn_statuses": [s.value for s in ArnStatus], "contact_statuses": [s.value for s in ContactStatus],
        "pipeline_statuses": [s.value for s in PipelineStatus], "review_statuses": [s.value for s in ReviewStatus],
        "priorities": ["High Priority", "Medium Priority", "Low Priority"], "sources": [s.value for s in SourceKey],
        "roles": [r.value for r in Role],
    }


@router.get("/prospects/states")
def prospect_states(db: Session = Depends(get_db), _: User = Depends(current_user)):
    """States as recorded on prospects (AMFI spells them inconsistently, so they are grouped case-insensitively)."""
    state = func.upper(func.trim(Organization.state))
    rows = db.execute(select(state, func.count()).where(Organization.merged_into_id.is_(None), Organization.state.is_not(None),
                                                        func.trim(Organization.state) != "")
                      .group_by(state).order_by(func.count().desc())).all()
    return [{"state": s.title(), "count": n} for s, n in rows]


@router.get("/prospects/{org_id}")
def prospect_detail(org_id: int, db: Session = Depends(get_db), _: User = Depends(current_user)):
    org = db.scalar(select(Organization).where(Organization.id == org_id).options(*load_options()))
    if not org:
        raise HTTPException(404, "Prospect not found")
    row = to_row(org, name_sources(db, [org.id]).get(org.id))
    evidence = db.scalars(select(SourceEvidence).where(SourceEvidence.organization_id == org.id, SourceEvidence.field_name != "page_text")
                          .order_by(SourceEvidence.captured_at.desc(), SourceEvidence.id)).all()
    score = db.scalar(select(LeadScore).where(LeadScore.organization_id == org.id, LeadScore.is_current.is_(True)))
    history = db.scalars(select(VerificationHistory).where(VerificationHistory.organization_id == org.id)
                         .order_by(VerificationHistory.verified_at.desc(), VerificationHistory.id).limit(100)).all()
    acts = db.execute(select(SalesActivity, User.full_name).outerjoin(User, User.id == SalesActivity.user_id)
                      .where(SalesActivity.organization_id == org.id).order_by(SalesActivity.created_at.desc(), SalesActivity.id)).all()
    return {
        "prospect": row,
        "merged_into_id": org.merged_into_id,
        "business_model": org.business_model, "activity_status": org.activity_status, "relevance": org.relevance,
        "relevance_reason": org.relevance_reason, "classification_method": org.classification_method,
        "outreach_basis": org.outreach_basis, "review_reasons": org.review_reasons, "review_notes": org.review_notes,
        "suppression_reasons": governance.is_suppressed(db, org),
        "locations": [{"id": l.id, "address": l.address, "city": l.city, "state": l.state, "pincode": l.pincode,
                       "google_place_id": l.google_place_id, "maps_url": l.maps_url, "business_status": l.business_status,
                       "is_primary": l.is_primary, "places_content_expires_at": l.places_content_expires_at} for l in org.locations],
        "contacts": [{"id": c.id, "type": c.contact_type, "value": c.value, "person_name": c.person_name,
                      "designation": c.designation, "status": c.verification_status, "detail": c.verification_detail,
                      "is_public": c.is_public, "data_subject": c.data_subject, "source": c.source_key,
                      "source_url": c.source_url, "verified_at": c.verified_at, "expires_at": c.expires_at,
                      "profile_url": c.profile_url, "role_group": c.role_group, "role_priority": c.role_priority,
                      "role_note": c.role_note} for c in org.contacts],
        "linkedin": linkedin_people.linkedin_block(org),
        "registrations": [{"id": r.id, "arn": r.arn, "registered_name": r.registered_name, "status": r.arn_status,
                           "holder_type": r.holder_type, "valid_from": r.valid_from, "valid_till": r.valid_till,
                           "city": r.city, "euin": r.euin, "kyd_compliant": r.kyd_compliant,
                           "verification_source": r.verification_source, "evidence": r.verification_evidence,
                           "last_verified_at": r.last_verified_at} for r in org.registrations],
        "products": [{"product": p.product, "confidence": p.confidence, "evidence": p.evidence, "source_url": p.source_url,
                      "method": p.method} for p in org.products],
        "score": None if not score else {
            "total": score.total, "override_score": score.override_score, "override_reason": score.override_reason,
            "overridden_at": score.overridden_at, "computed_at": score.computed_at, "rationale": score.rationale},
        "evidence": [{"id": e.id, "source": e.source_key, "field": e.field_name, "value": e.field_value, "excerpt": e.excerpt,
                      "url": e.source_url, "captured_at": e.captured_at, "expires_at": e.expires_at} for e in evidence],
        "verification_history": [{"kind": h.kind, "entity_type": h.entity_type, "status": h.status, "previous": h.previous_status,
                                  "method": h.method, "evidence": h.evidence, "source_url": h.source_url,
                                  "at": h.verified_at} for h in history],
        "activities": [{"id": a.id, "type": a.activity_type, "from": a.from_status, "to": a.to_status, "note": a.note,
                        "follow_up_at": a.follow_up_at, "user": name, "at": a.created_at} for a, name in acts],
    }


@router.post("/prospects")
def create_prospect(body: ProspectCreate, db: Session = Depends(get_db), user: User = Depends(require(Role.MANAGER, Role.RM, Role.COMPLIANCE))):
    rp = RawProspect(name=body.name, source_key=SourceKey.MANUAL, source_url=body.source_url, website=body.website,
                     phones=[body.phone] if body.phone else [], emails=[body.email] if body.email else [],
                     address=body.address, city=body.city, state=body.state, claimed_arns=[body.arn] if body.arn else [],
                     persons=[RawContactPerson(body.contact_person, body.designation)] if body.contact_person else [],
                     excerpt=f"Manually entered by {user.email}")
    res = ingest_prospect(db, rp)
    if body.remarks:
        res.organization.remarks = body.remarks
    _recompute(db, res.organization)
    audit.log(db, "prospect.create_manual", user.id, "organization", res.organization.id,
              {"matched_existing": not res.created, "matched_on": res.matched_on})
    db.commit()
    return {"id": res.organization.id, "created": res.created, "matched_on": res.matched_on}


def _set_rm(db: Session, org: Organization, rm_id: int | None, actor: User) -> None:
    if rm_id == org.assigned_rm_id:
        return
    if rm_id is not None:
        rm = db.get(User, rm_id)
        if not rm or not rm.is_active:
            raise HTTPException(400, "Unknown or inactive RM")
    db.execute(update(RMAssignment).where(RMAssignment.organization_id == org.id, RMAssignment.is_active.is_(True))
               .values(is_active=False, unassigned_at=datetime.now(timezone.utc)))
    if rm_id is not None:
        db.add(RMAssignment(organization_id=org.id, rm_user_id=rm_id, assigned_by_id=actor.id))
    org.assigned_rm_id = rm_id


def _set_pipeline(db: Session, org: Organization, new_status: str, actor: User, note: str | None = None) -> None:
    if new_status not in PipelineStatus._value2member_map_:
        raise HTTPException(400, "Unknown pipeline status")
    new = PipelineStatus(new_status)
    if new == org.pipeline_status:
        return
    if new in OUTREACH_STATUSES or new == PipelineStatus.READY:
        reasons = governance.is_suppressed(db, org)
        if reasons:
            raise HTTPException(409, "Prospect is suppressed: " + "; ".join(reasons))
        cfg = governance.get_setting(db, "verification")
        if cfg.get("require_review_before_outreach") and org.review_status != ReviewStatus.APPROVED:
            raise HTTPException(409, "Prospect must be approved in the Verification Queue before outreach")
    if new == PipelineStatus.DO_NOT_CONTACT:
        org.do_not_contact = True
        if not db.scalar(select(SuppressionRecord.id).where(SuppressionRecord.kind == "organization", SuppressionRecord.value == str(org.id))):
            db.add(SuppressionRecord(kind="organization", value=str(org.id), reason=note or "Marked Do Not Contact in pipeline",
                                     source="pipeline", created_by_id=actor.id))
    db.add(SalesActivity(organization_id=org.id, user_id=actor.id, activity_type="status_change",
                         from_status=org.pipeline_status, to_status=new, note=note))
    if new == PipelineStatus.CONTACTED:
        org.last_contacted_at = datetime.now(timezone.utc)
    org.pipeline_status = new


def _apply_update(db: Session, org: Organization, ch: ProspectUpdate, actor: User) -> dict:
    changes = ch.model_dump(exclude_unset=True)
    if actor.role == Role.RM:
        if org.assigned_rm_id != actor.id:
            raise HTTPException(403, "RMs can only edit prospects assigned to them")
        allowed = {"remarks", "pipeline_status", "next_follow_up_at", "do_not_contact"}
        if set(changes) - allowed:
            raise HTTPException(403, f"RMs may only change: {', '.join(sorted(allowed))}")
    if actor.role == Role.VIEWER:
        raise HTTPException(403, "Read-only role")
    if "name" in changes and changes["name"]:
        org.name, org.normalized_name = changes["name"], normalize_name(changes["name"])
        add_evidence(db, org.id, SourceKey.MANUAL, "name", changes["name"], None, f"Edited by {actor.email}")
    if "website" in changes:
        org.website = normalize_url(changes["website"])
        org.domain = identity_domain(org.website)
        add_evidence(db, org.id, SourceKey.MANUAL, "website", org.website, None, f"Edited by {actor.email}")
    if "categories" in changes and changes["categories"] is not None:
        bad = [c for c in changes["categories"] if c not in DistributorCategory._value2member_map_]
        if bad:
            raise HTTPException(400, f"Unknown categories: {bad}")
        org.categories = changes["categories"]
        org.category = changes["categories"][0] if changes["categories"] else None
        org.classification_method = "manual"
    if "category" in changes and changes["category"]:
        if changes["category"] not in DistributorCategory._value2member_map_:
            raise HTTPException(400, "Unknown category")
        org.category = changes["category"]
        if changes["category"] not in (org.categories or []):
            org.categories = [changes["category"], *(org.categories or [])]
    if "products" in changes and changes["products"] is not None:
        bad = [p for p in changes["products"] if p not in Product._value2member_map_]
        if bad:
            raise HTTPException(400, f"Unknown products: {bad}")
        keep = set(changes["products"])
        for p in list(org.products):
            if p.product not in keep:
                db.delete(p)
        have = {p.product for p in org.products}
        for p in keep - have:
            db.add(ProductSpecialization(organization_id=org.id, product=p, confidence=1.0, method="manual",
                                         evidence=f"Set manually by {actor.email}"))
    for k in ("remarks", "next_follow_up_at", "outreach_basis"):
        if k in changes:
            setattr(org, k, changes[k])
    if "assigned_rm_id" in changes:
        _set_rm(db, org, changes["assigned_rm_id"], actor)
    if "do_not_contact" in changes and changes["do_not_contact"] is not None:
        if changes["do_not_contact"]:
            _set_pipeline(db, org, PipelineStatus.DO_NOT_CONTACT, actor, "Do-not-contact flag set")
        elif actor.role not in (Role.ADMIN, Role.COMPLIANCE):
            raise HTTPException(403, "Only compliance can lift a do-not-contact flag")
        else:
            org.do_not_contact = False
    if changes.get("pipeline_status"):
        _set_pipeline(db, org, changes["pipeline_status"], actor)
    db.flush()
    return changes


@router.patch("/prospects/{org_id}")
def update_prospect(org_id: int, body: ProspectUpdate, db: Session = Depends(get_db), user: User = Depends(current_user)):
    org = _org(db, org_id)
    changes = _apply_update(db, org, body, user)
    db.expire(org, ["products"])
    _recompute(db, org)
    audit.log(db, "prospect.update", user.id, "organization", org.id, {k: str(v) for k, v in changes.items()})
    db.commit()
    return {"ok": True}


@router.post("/prospects/bulk-update")
def bulk_update(body: BulkUpdate, db: Session = Depends(get_db), user: User = Depends(require(Role.MANAGER))):
    if len(body.ids) > 1000:
        raise HTTPException(400, "At most 1000 records per bulk edit")
    errors = {}
    done = 0
    for oid in body.ids:
        try:
            org = _org(db, oid)
            with db.begin_nested():
                _apply_update(db, org, body.changes, user)
                db.expire(org, ["products"])
                _recompute(db, org)
            done += 1
        except HTTPException as e:
            errors[oid] = e.detail
    audit.log(db, "prospect.bulk_update", user.id, "organization", None,
              {"ids": body.ids[:200], "count": len(body.ids), "changes": body.changes.model_dump(exclude_unset=True, mode="json")})
    db.commit()
    return {"updated": done, "errors": errors}


@router.post("/prospects/{org_id}/score-override")
def override_score(org_id: int, body: ScoreOverride, db: Session = Depends(get_db), user: User = Depends(require(Role.MANAGER))):
    org = _org(db, org_id)
    if body.score is not None and len(body.reason.strip()) < 5:
        raise HTTPException(400, "A reason is required for score overrides")
    scoring.set_override(db, org, body.score, body.reason, user.id)
    audit.log(db, "score.override", user.id, "organization", org.id, body.model_dump())
    db.commit()
    return {"lead_score": org.lead_score, "lead_priority": org.lead_priority}


@router.post("/prospects/{org_id}/rescore")
def rescore(org_id: int, db: Session = Depends(get_db), _: User = Depends(current_user)):
    org = _org(db, org_id)
    _recompute(db, org)
    db.commit()
    return {"lead_score": org.lead_score, "lead_priority": org.lead_priority}


# ------------------------------------------------------------------ contacts

@router.post("/prospects/{org_id}/contacts")
def add_contact(org_id: int, body: ContactIn, db: Session = Depends(get_db), user: User = Depends(require(Role.MANAGER, Role.RM, Role.COMPLIANCE))):
    org = _org(db, org_id)
    if body.contact_type == "phone":
        norm = normalize_phone(body.value)
    elif body.contact_type == "email":
        norm = normalize_email(body.value)
    else:
        norm = normalize_name(body.person_name or body.value)
    if not norm:
        raise HTTPException(400, f"Invalid {body.contact_type}")
    c, created = upsert_contact(db, org, body.contact_type, body.value, norm, SourceKey.MANUAL, body.source_url,
                                body.is_public and bool(body.source_url), person_name=body.person_name or (body.value if body.contact_type == "person" else None),
                                designation=body.designation)
    _recompute(db, org)
    audit.log(db, "contact.add", user.id, "contact", c.id, {"org": org.id, "type": body.contact_type})
    db.commit()
    return {"id": c.id, "created": created, "status": c.verification_status}


@router.post("/contacts/{contact_id}/verify")
def verify_contact_manual(contact_id: int, body: ContactVerifyIn, db: Session = Depends(get_db), user: User = Depends(require(Role.MANAGER, Role.RM, Role.COMPLIANCE))):
    c = db.get(BusinessContact, contact_id) or _raise(404, "Contact not found")
    if body.status not in (ContactStatus.MANUALLY_CONFIRMED, ContactStatus.INVALID, ContactStatus.UNVERIFIED):
        raise HTTPException(400, "Manual status must be Manually Confirmed, Invalid or Unverified")
    contact_verification.apply_status(db, c, body.status, {**(c.verification_detail or {}), "manual_evidence": body.evidence},
                                      method="manual", evidence=body.evidence, user_id=user.id)
    org = db.get(Organization, c.organization_id)
    _recompute(db, org)
    audit.log(db, "contact.verify", user.id, "contact", c.id, body.model_dump())
    db.commit()
    return {"status": c.verification_status}


@router.post("/contacts/{contact_id}/auto-verify")
def verify_contact_auto(contact_id: int, deliverability: bool = False, db: Session = Depends(get_db), user: User = Depends(require(Role.MANAGER, Role.COMPLIANCE))):
    c = db.get(BusinessContact, contact_id) or _raise(404, "Contact not found")
    status = contact_verification.verify_contact(db, c, use_deliverability=deliverability)
    _recompute(db, db.get(Organization, c.organization_id))
    db.commit()
    return {"status": status, "detail": c.verification_detail}


@router.delete("/contacts/{contact_id}")
def delete_contact(contact_id: int, db: Session = Depends(get_db), user: User = Depends(require(Role.MANAGER, Role.COMPLIANCE))):
    c = db.get(BusinessContact, contact_id) or _raise(404, "Contact not found")
    org = db.get(Organization, c.organization_id)
    audit.log(db, "contact.delete", user.id, "contact", c.id, {"org": c.organization_id, "type": c.contact_type})
    db.delete(c)
    db.flush()
    db.expire(org, ["contacts"])
    _recompute(db, org)
    db.commit()
    return {"ok": True}


# ------------------------------------------------------------------ verification queue

@router.get("/verification/queue")
def verification_queue(reason: str | None = None, city_id: int | None = None, page: int = 1, page_size: int = 50,
                       db: Session = Depends(get_db), _: User = Depends(current_user)):
    q = build_query(ProspectFilters(city_id=city_id)).where(review_queue_condition())
    items = []
    total = db.scalar(select(func.count()).select_from(q.subquery())) or 0
    orgs = list(db.scalars(apply_sort(q, "-lead_score").offset(sqlite_offset((page - 1) * page_size)).limit(sqlite_limit(page_size)).options(*load_options())))
    srcs = name_sources(db, [o.id for o in orgs])
    for o in orgs:
        if reason and not any(reason.lower() in r.lower() for r in o.review_reasons or []):
            continue
        items.append({**to_row(o, srcs.get(o.id)).model_dump(), "review_reasons": o.review_reasons})
    return {"items": items, "total": total, "page": page, "page_size": page_size}


@router.post("/verification/{org_id}/review")
def review_prospect(org_id: int, body: ReviewIn, db: Session = Depends(get_db), user: User = Depends(can_review)):
    org = _org(db, org_id)
    if body.corrections:
        _apply_update(db, org, body.corrections, user)
    prev = org.review_status
    org.review_status = {"approve": ReviewStatus.APPROVED, "reject": ReviewStatus.REJECTED,
                         "flag": ReviewStatus.FLAGGED, "reopen": ReviewStatus.PENDING}[body.action]
    org.review_notes = body.notes or org.review_notes
    if body.action == "approve" and org.pipeline_status in (PipelineStatus.NEW, PipelineStatus.VERIFICATION_PENDING):
        org.pipeline_status = PipelineStatus.READY if not governance.is_suppressed(db, org) else org.pipeline_status
    if body.action == "reopen" and org.pipeline_status == PipelineStatus.READY:
        org.pipeline_status = PipelineStatus.VERIFICATION_PENDING
    db.add(VerificationHistory(organization_id=org.id, entity_type="organization", entity_id=org.id, kind="review",
                               status=org.review_status, previous_status=prev, method="manual_review",
                               evidence=body.notes, verified_by_id=user.id))
    db.flush()
    db.expire(org, ["products"])
    _recompute(db, org)
    audit.log(db, f"review.{body.action}", user.id, "organization", org.id, {"notes": body.notes})
    db.commit()
    return {"review_status": org.review_status, "pipeline_status": org.pipeline_status}


@router.post("/verification/{org_id}/arn")
def verify_arn_manual(org_id: int, body: ArnVerifyIn, db: Session = Depends(get_db), user: User = Depends(can_review)):
    org = _org(db, org_id)
    if body.status not in ArnStatus._value2member_map_ or body.status == ArnStatus.PENDING:
        raise HTTPException(400, "Choose a definitive ARN status")
    if body.status not in (ArnStatus.NOT_APPLICABLE, ArnStatus.NOT_FOUND) and not body.arn:
        raise HTTPException(400, "ARN is required for this status")
    try:
        arn_verification.manual_verify(db, org, body.arn, body.status, body.evidence, body.source_url, user.id,
                                       body.registered_name, body.valid_till)
    except ValueError as e:
        raise HTTPException(400, str(e))
    _recompute(db, org)
    audit.log(db, "arn.manual_verify", user.id, "organization", org.id, body.model_dump(mode="json"))
    db.commit()
    return {"arn_status": org.arn_status}


@router.get("/registrations")
def list_registrations(q: str | None = None, status: str | None = None, unlinked: bool = False, page: int = 1, page_size: int = 50,
                       db: Session = Depends(get_db), _: User = Depends(current_user)):
    query = select(DistributorRegistration)
    if q:
        like = f"%{q.lower()}%"
        query = query.where(func.lower(DistributorRegistration.arn).like(like) | DistributorRegistration.normalized_name.like(like))
    if status:
        query = query.where(DistributorRegistration.arn_status == status)
    if unlinked:
        query = query.where(DistributorRegistration.organization_id.is_(None))
    total = db.scalar(select(func.count()).select_from(query.subquery()))
    regs = db.scalars(query.order_by(DistributorRegistration.arn).offset(sqlite_offset((page - 1) * page_size)).limit(sqlite_limit(page_size))).all()
    return {"total": total, "items": [{"id": r.id, "arn": r.arn, "name": r.registered_name, "status": r.arn_status,
                                       "valid_till": r.valid_till, "city": r.city, "organization_id": r.organization_id,
                                       "holder_type": r.holder_type, "last_verified_at": r.last_verified_at,
                                       "verification_source": r.verification_source} for r in regs]}


# ------------------------------------------------------------------ pipeline

@router.post("/prospects/{org_id}/activities")
def add_activity(org_id: int, body: ActivityIn, db: Session = Depends(get_db), user: User = Depends(can_edit_pipeline)):
    org = _org(db, org_id)
    if user.role == Role.RM and org.assigned_rm_id != user.id:
        raise HTTPException(403, "RMs can only log activity on prospects assigned to them")
    if body.activity_type in ("call", "email", "meeting"):
        reasons = governance.is_suppressed(db, org)
        if reasons:
            raise HTTPException(409, "Prospect is suppressed: " + "; ".join(reasons))
        org.last_contacted_at = datetime.now(timezone.utc)
    if body.to_status:
        _set_pipeline(db, org, body.to_status, user, body.note)
    if body.activity_type != "status_change" or not body.to_status:
        db.add(SalesActivity(organization_id=org.id, user_id=user.id, activity_type=body.activity_type, note=body.note,
                             follow_up_at=body.follow_up_at))
    if body.follow_up_at:
        org.next_follow_up_at = body.follow_up_at
    audit.log(db, "pipeline.activity", user.id, "organization", org.id, body.model_dump(mode="json"))
    db.commit()
    return {"pipeline_status": org.pipeline_status, "next_follow_up_at": org.next_follow_up_at}


@router.get("/pipeline/summary")
def pipeline_summary(rm_id: int | None = None, db: Session = Depends(get_db), _: User = Depends(current_user)):
    q = select(Organization.pipeline_status, func.count()).where(Organization.merged_into_id.is_(None))
    if rm_id:
        q = q.where(Organization.assigned_rm_id == rm_id)
    counts = dict(db.execute(q.group_by(Organization.pipeline_status)).all())
    return [{"status": s.value, "count": counts.get(s.value, 0)} for s in PipelineStatus]


@router.get("/pipeline/followups")
def followups(mine: bool = False, db: Session = Depends(get_db), user: User = Depends(current_user)):
    q = build_query(ProspectFilters(rm_id=user.id if mine else None, include_dnc=False)).where(
        Organization.next_follow_up_at.is_not(None)).order_by(Organization.next_follow_up_at).limit(200)
    now = datetime.now(timezone.utc)
    out = []
    for r in rows(db, q):
        due = r.next_follow_up_at
        due = due.replace(tzinfo=timezone.utc) if due and due.tzinfo is None else due
        out.append({**r.model_dump(), "overdue": bool(due and due < now)})
    return out


def _raise(code: int, msg: str):
    raise HTTPException(code, msg)


@router.post("/prospects/{org_id}/push-zoho")
def push_zoho(org_id: int, db: Session = Depends(get_db), user: User = Depends(require(Role.MANAGER))):
    from ..services import zoho

    org = _org(db, org_id)
    try:
        result = zoho.push_lead(db, org, user.id)
    except zoho.ZohoError as e:
        raise HTTPException(409, str(e))
    db.commit()
    return result
