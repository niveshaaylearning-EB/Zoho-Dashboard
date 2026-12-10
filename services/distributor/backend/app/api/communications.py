"""Send Communication: tracks, message steps, enrolments and the delivery log."""

import hmac
import re
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import HTMLResponse
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session, selectinload

from ..config import get_settings
from ..db import get_db, sqlite_limit, sqlite_offset
from ..enums import Role
from ..models import CommEnrollment, CommMessage, CommStep, CommTrack, Organization, User
from ..security import can_edit_pipeline, can_manage, current_user
from ..services import audit, filestore
from ..services import communications as comm
from ..services.prospect_query import load_options

router = APIRouter(prefix="/api")
REVIEW_ROLES = (Role.ADMIN, Role.MANAGER, Role.COMPLIANCE)


class TrackIn(BaseModel):
    name: str | None = None
    description: str | None = None
    recurrence: str | None = Field(default=None, pattern="^(daily|weekly|monthly)$")
    recurrence_day: int | None = Field(default=None, ge=0, le=28)
    send_hour: int | None = Field(default=None, ge=0, le=23)
    send_on_enroll: bool | None = None
    is_active: bool | None = None


class StepIn(BaseModel):
    channel: str = Field(pattern="^(email|whatsapp)$")
    delay_days: int = Field(default=0, ge=0, le=365)
    subject: str | None = None
    body: str = ""
    wa_template_name: str | None = None
    wa_language: str = "en"
    wa_params: list[str] = []
    is_active: bool = True


class EnrollIn(BaseModel):
    organization_ids: list[int] = Field(min_length=1, max_length=5000)
    track_id: int
    approve: bool = False
    whatsapp_opt_in_source: str | None = None


class OptInIn(BaseModel):
    source: str = Field(min_length=3, max_length=250)


def _track(db: Session, track_id: int) -> CommTrack:
    t = db.get(CommTrack, track_id)
    if not t:
        raise HTTPException(404, "Track not found")
    return t


def _step_out(s: CommStep) -> dict:
    return {"id": s.id, "position": s.position, "channel": s.channel, "delay_days": s.delay_days, "subject": s.subject, "body": s.body,
            "wa_template_name": s.wa_template_name, "wa_language": s.wa_language, "wa_params": s.wa_params,
            "attachment_name": s.attachment_name, "is_active": s.is_active, "wa_problem": _wa_problem(s)}


def _wa_problem(s: CommStep) -> str | None:
    """For WhatsApp steps: why DoubleTick would not send it right now (None = ready)."""
    if s.channel != "whatsapp":
        return None
    if not get_settings().doubletick_api_key:
        return "WhatsApp (DoubleTick) is not set up"
    return comm.whatsapp_problem(s)


def _track_out(t: CommTrack, enr_counts: dict, msg_counts: dict) -> dict:
    return {"id": t.id, "key": t.key, "name": t.name, "description": t.description, "kind": t.kind, "recurrence": t.recurrence,
            "recurrence_day": t.recurrence_day, "send_hour": t.send_hour, "send_on_enroll": t.send_on_enroll, "is_active": t.is_active,
            "steps": [_step_out(s) for s in t.steps],
            "enrollments": {k: enr_counts.get((t.id, k), 0) for k in ("active", "completed", "stopped")},
            "messages": {k: msg_counts.get((t.id, k), 0) for k in ("sent", "failed", "skipped")}}


@router.get("/comm/status")
def status(db: Session = Depends(get_db), _: User = Depends(current_user)):
    waiting = db.scalar(select(func.count()).select_from(CommEnrollment).where(
        CommEnrollment.status == "active", CommEnrollment.waiting_reason.is_not(None))) or 0
    return {**comm.channel_status(), "sent_today": {"email": comm._sent_today(db, "email"), "whatsapp": comm._sent_today(db, "whatsapp")},
            "waiting": waiting}


@router.get("/comm/tracks")
def list_tracks(db: Session = Depends(get_db), _: User = Depends(current_user)):
    enr = {(t, s): n for t, s, n in db.execute(select(CommEnrollment.track_id, CommEnrollment.status, func.count())
                                               .group_by(CommEnrollment.track_id, CommEnrollment.status))}
    msg = {(t, s): n for t, s, n in db.execute(select(CommMessage.track_id, CommMessage.status, func.count())
                                               .group_by(CommMessage.track_id, CommMessage.status))}
    tracks = db.scalars(select(CommTrack).order_by(CommTrack.sort_order, CommTrack.id).options(selectinload(CommTrack.steps)))
    return [_track_out(t, enr, msg) for t in tracks]


@router.put("/comm/tracks/{track_id}")
def update_track(track_id: int, body: TrackIn, db: Session = Depends(get_db), user: User = Depends(can_manage)):
    t = _track(db, track_id)
    changes = body.model_dump(exclude_unset=True)
    for k, v in changes.items():
        setattr(t, k, v)
    audit.log(db, "comm.track_update", user.id, "track", t.id, changes)
    db.commit()
    return {"ok": True}


@router.post("/comm/tracks/{track_id}/steps")
def add_step(track_id: int, body: StepIn, db: Session = Depends(get_db), user: User = Depends(can_manage)):
    t = _track(db, track_id)
    step = CommStep(track_id=t.id, position=max((s.position for s in t.steps), default=-1) + 1, **body.model_dump())
    db.add(step)
    audit.log(db, "comm.step_add", user.id, "track", t.id, {"channel": body.channel})
    db.commit()
    return _step_out(step)


@router.put("/comm/steps/{step_id}")
def update_step(step_id: int, body: StepIn, db: Session = Depends(get_db), user: User = Depends(can_manage)):
    step = db.get(CommStep, step_id)
    if not step:
        raise HTTPException(404, "Step not found")
    for k, v in body.model_dump().items():
        setattr(step, k, v)
    audit.log(db, "comm.step_update", user.id, "step", step.id)
    db.commit()
    return _step_out(step)


@router.delete("/comm/steps/{step_id}")
def delete_step(step_id: int, db: Session = Depends(get_db), user: User = Depends(can_manage)):
    step = db.get(CommStep, step_id)
    if not step:
        raise HTTPException(404, "Step not found")
    # Enrolments keep their place by step identity, so removing a step never moves anyone; while any are running
    # the step is switched off rather than deleted, so their history keeps pointing at it.
    if db.scalar(select(CommEnrollment.id).where(CommEnrollment.track_id == step.track_id, CommEnrollment.status == "active").limit(1)):
        step.is_active = False
    else:
        db.delete(step)
    audit.log(db, "comm.step_delete", user.id, "step", step_id)
    db.commit()
    return {"ok": True}


@router.post("/comm/steps/{step_id}/attachment")
async def upload_attachment(step_id: int, file: UploadFile = File(...), db: Session = Depends(get_db), user: User = Depends(can_manage)):
    content = await file.read()
    if len(content) > 15 * 1024 * 1024:
        raise HTTPException(413, "Attachment must be under 15 MB")
    safe = re.sub(r"[^\w.\- ]", "_", file.filename or "attachment")[:150]
    # The database work (up to 15 MB sent to it) runs off the event loop, so other requests are not held up.
    return await run_in_threadpool(_store_attachment, db, step_id, content, safe, user.id)


def _store_attachment(db: Session, step_id: int, content: bytes, safe: str, user_id: int) -> dict:
    step = db.get(CommStep, step_id)
    if not step:
        raise HTTPException(404, "Step not found")
    key = filestore.put(db, f"comm_attachments/step{step.id}_{datetime.now(timezone.utc):%Y%m%d%H%M%S}_{safe}", content, safe)
    step.attachment_path, step.attachment_name = key, safe
    audit.log(db, "comm.attachment", user_id, "step", step.id, {"file": safe})
    db.commit()
    return _step_out(step)


@router.delete("/comm/steps/{step_id}/attachment")
def remove_attachment(step_id: int, db: Session = Depends(get_db), user: User = Depends(can_manage)):
    step = db.get(CommStep, step_id)
    if not step:
        raise HTTPException(404, "Step not found")
    step.attachment_path = step.attachment_name = None
    db.commit()
    return _step_out(step)


@router.get("/comm/tracks/{track_id}/enrollments")
def track_enrollments(track_id: int, status: str | None = None, page: int = Query(1, ge=1), page_size: int = Query(50, le=500),
                      db: Session = Depends(get_db), _: User = Depends(current_user)):
    t = db.get(CommTrack, track_id)
    if t is None:  # as before: an unknown track simply has no enrolments
        return {"items": [], "total": 0, "page": page, "page_size": page_size}
    q = select(CommEnrollment).where(CommEnrollment.track_id == track_id)
    if status:
        q = q.where(CommEnrollment.status == status)
    total = db.scalar(select(func.count()).select_from(q.subquery())) or 0
    # Each row's firm and its contacts (for the recipients) in two batched queries, not two per row.
    items = db.scalars(q.order_by(CommEnrollment.id.desc()).offset(sqlite_offset((page - 1) * page_size)).limit(sqlite_limit(page_size))
                       .options(selectinload(CommEnrollment.organization).selectinload(Organization.contacts))).all()
    out = []
    for e in items:
        rc = comm.recipients(e.organization)
        out.append({"id": e.id, "organization_id": e.organization_id, "prospect_code": e.organization.prospect_code,
                    "name": e.organization.name, "city": e.organization.city_name, "email": rc["email"], "mobile": rc["mobile"],
                    "whatsapp_opt_in": rc["whatsapp_opt_in"], "status": e.status,
                    "step_index": comm.steps_done(t, e.step_cursor),  # active steps passed, by identity
                    "next_due_at": e.next_due_at, "waiting_reason": e.waiting_reason, "stopped_reason": e.stopped_reason,
                    "enrolled_at": e.enrolled_at, "last_sent_at": e.last_sent_at})
    return {"items": out, "total": total, "page": page, "page_size": page_size}


@router.get("/comm/preview")
def preview(track_id: int, organization_id: int, db: Session = Depends(get_db), user: User = Depends(current_user)):
    t = _track(db, track_id)
    org = db.scalar(select(Organization).where(Organization.id == organization_id).options(*load_options()))
    if not org:
        raise HTTPException(404, "Prospect not found")
    ctx = comm.context(org, org.assigned_rm or user)
    rc = comm.recipients(org)
    st = comm.channel_status()
    steps = []
    for s in t.steps:
        if not s.is_active:
            continue
        if s.channel == "email":
            will = "Will send" if st["email"] and rc["email"] else ("No business email" if not rc["email"] else "Waits until email is set up")
        else:
            problem = _wa_problem(s)
            will = ("No mobile number" if not rc["mobile"] else "Needs WhatsApp opt-in" if not rc["whatsapp_opt_in"] else
                    "WhatsApp not set up" if not st["whatsapp"] else problem if problem else "Will send")
        steps.append({**_step_out(s), "subject": comm.render(s.subject, ctx), "body": comm.render(s.body, ctx), "outcome": will})
    return {"track": t.name, "kind": t.kind, "recipients": rc, "review_status": org.review_status, "steps": steps,
            "last_received": comm.last_received(db, t.id, [org.id]).get(org.id),
            "whatsapp_opt_in_source": org.whatsapp_opt_in_source}


class LastReceivedIn(BaseModel):
    track_id: int
    organization_ids: list[int] = Field(max_length=5000)


@router.post("/comm/last-received")
def last_received(body: LastReceivedIn, db: Session = Depends(get_db), _: User = Depends(current_user)):
    found = comm.last_received(db, body.track_id, body.organization_ids)
    names = dict(db.execute(select(Organization.id, Organization.name).where(Organization.id.in_(list(found)))).all()) if found else {}
    return [{"organization_id": oid, "name": names.get(oid), **v} for oid, v in sorted(found.items(), key=lambda kv: kv[1]["at"], reverse=True)]


@router.post("/comm/enroll")
def enroll(body: EnrollIn, db: Session = Depends(get_db), user: User = Depends(can_edit_pipeline)):
    t = _track(db, body.track_id)
    if body.approve and user.role not in REVIEW_ROLES:
        raise HTTPException(403, "Only compliance or managers can approve prospects")
    bulk = len(body.organization_ids) > 1
    enrolled, errors = 0, {}
    for oid in body.organization_ids:
        org = db.scalar(select(Organization).where(Organization.id == oid, Organization.merged_into_id.is_(None)).options(*load_options()))
        if not org:
            errors[oid] = "Prospect not found"
            continue
        if user.role == Role.RM and org.assigned_rm_id != user.id:
            errors[oid] = "Not assigned to you"
            continue
        try:
            comm.enroll(db, org, t, user, approve=body.approve, whatsapp_opt_in_source=body.whatsapp_opt_in_source, bulk=bulk)
            enrolled += 1
        except comm.EnrollError as e:
            errors[oid] = str(e)
    db.commit()
    if enrolled:
        # Send the immediate steps straight away rather than waiting for the next scheduler tick, and answer once
        # they are sent, as before. The pass runs on the sender's own connection under its one-pass lock (it waits
        # for a running pass rather than skipping); this request's connection is given back first.
        db.close()
        result = _requested_pass(limit=enrolled)
        if result.get("sending"):
            return {"enrolled": enrolled, "errors": errors, "sending": True}
    return {"enrolled": enrolled, "errors": errors}


def _requested_pass(limit: int) -> dict:
    """The counts of a sending pass run for this request ({processed, sent, failed, skipped, held, stopped,
    completed, errors}), as before. A pass still going after comm.REQUEST_WAIT seconds (kept under the hub's
    300 s proxy limit) carries on in the background, and the answer is {"sending": true}."""
    t = comm.start_pass(limit=limit)
    t.join(comm.REQUEST_WAIT)
    if t.is_alive() or t.result is None:
        return {"sending": True}
    return {k: v for k, v in t.result.items() if k not in ("busy", "aborted", "errors")}  # the same 7 keys as before


@router.post("/comm/enrollments/{enrollment_id}/stop")
def stop_enrollment(enrollment_id: int, db: Session = Depends(get_db), user: User = Depends(can_edit_pipeline)):
    e = db.get(CommEnrollment, enrollment_id)
    if not e:
        raise HTTPException(404, "Enrolment not found")
    comm.stop(db, e, f"Stopped by {user.email}", user.id)
    db.commit()
    return {"ok": True}


@router.get("/comm/messages")
def messages(track_id: int | None = None, organization_id: int | None = None, status: str | None = None,
             page: int = Query(1, ge=1), page_size: int = Query(50, le=500), db: Session = Depends(get_db), _: User = Depends(current_user)):
    q = select(CommMessage, Organization.name, Organization.prospect_code, CommTrack.name).join(
        Organization, Organization.id == CommMessage.organization_id).outerjoin(CommTrack, CommTrack.id == CommMessage.track_id)
    if track_id:
        q = q.where(CommMessage.track_id == track_id)
    if organization_id:
        q = q.where(CommMessage.organization_id == organization_id)
    if status:
        q = q.where(CommMessage.status == status)
    total = db.scalar(select(func.count()).select_from(q.subquery())) or 0
    rows = db.execute(q.order_by(CommMessage.id.desc()).offset(sqlite_offset((page - 1) * page_size)).limit(sqlite_limit(page_size))).all()
    return {"items": [{"id": m.id, "organization_id": m.organization_id, "name": name, "prospect_code": code, "track": track,
                       "channel": m.channel, "recipient": m.recipient, "subject": m.subject, "status": m.status, "detail": m.detail,
                       "created_at": m.created_at} for m, name, code, track in rows],
            "total": total, "page": page, "page_size": page_size}


@router.post("/comm/process-now")
def process_now(_: User = Depends(can_manage)):
    return _requested_pass(limit=500)


@router.post("/comm/tracks/{track_id}/send-now")
def send_now(track_id: int, db: Session = Depends(get_db), user: User = Depends(can_manage)):
    t = _track(db, track_id)
    if t.kind != "recurring":
        raise HTTPException(400, "Only recurring tracks have cycles to send")
    n = comm.send_cycle_now(db, t, user.id)
    db.commit()
    return {"queued": n}


@router.get("/comm/whatsapp/templates")
def whatsapp_templates(refresh: bool = False, _: User = Depends(current_user)):
    """Approved templates on the DoubleTick number, for picking a step's template."""
    if not get_settings().doubletick_api_key:
        return {"configured": False, "items": [], "error": None}
    try:
        items = comm.approved_templates(force=refresh)
    except Exception as e:  # noqa: BLE001
        return {"configured": True, "items": [], "error": str(e)[:300]}
    return {"configured": True, "items": sorted(items.values(), key=lambda t: t["name"]), "error": None}


@router.post("/comm/organizations/{org_id}/whatsapp-opt-in")
def record_opt_in(org_id: int, body: OptInIn, db: Session = Depends(get_db), user: User = Depends(can_edit_pipeline)):
    org = db.get(Organization, org_id)
    if not org:
        raise HTTPException(404, "Prospect not found")
    org.whatsapp_opt_in_at, org.whatsapp_opt_in_source = datetime.now(timezone.utc), f"{body.source} (recorded by {user.email})"
    audit.log(db, "comm.whatsapp_opt_in", user.id, "organization", org.id, {"source": body.source})
    db.commit()
    return {"ok": True}


@router.delete("/comm/organizations/{org_id}/whatsapp-opt-in")
def revoke_opt_in(org_id: int, db: Session = Depends(get_db), user: User = Depends(can_edit_pipeline)):
    org = db.get(Organization, org_id)
    if not org:
        raise HTTPException(404, "Prospect not found")
    org.whatsapp_opt_in_at = org.whatsapp_opt_in_source = None
    audit.log(db, "comm.whatsapp_opt_out", user.id, "organization", org.id)
    db.commit()
    return {"ok": True}


@router.get("/public/unsubscribe", response_class=HTMLResponse)
def public_unsubscribe(e: str, t: str, db: Session = Depends(get_db)):
    ok = comm.unsubscribe(db, e, t)
    db.commit()
    msg = "You have been unsubscribed and will not receive further emails from Niveshaay." if ok else "This unsubscribe link is invalid."
    return f"<html><body style='font-family:Arial;padding:40px'><p>{msg}</p></body></html>"


@router.get("/public/comm-file/{step_id}")
def public_comm_file(step_id: int, t: str, db: Session = Depends(get_db)):
    """Signed link DoubleTick uses to fetch a step's attachment (e.g. the factsheet PDF) for a template header."""
    step = db.get(CommStep, step_id)
    if not step or not hmac.compare_digest(comm.attachment_token(step_id), t):
        raise HTTPException(404, "Not found")
    f = filestore.get(db, step.attachment_path)
    if not f:
        raise HTTPException(404, "Not found")
    return filestore.download(f, step.attachment_name or f.name)
