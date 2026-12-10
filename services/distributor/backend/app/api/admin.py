"""Auth, users, cities, data sources, settings, suppression list and audit log."""

import html
import logging
import re
import secrets
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..config import get_settings
from ..connectors.search_api import provider_configured
from ..db import get_db, sqlite_limit
from ..enums import Role
from ..models import AccessRequest, AuditLog, City, DataSource, Organization, SuppressionRecord, User
from ..schemas import CityIn, CityOut, SuppressionIn, TokenOut, UserCreate, UserOut, UserUpdate
from ..security import can_compliance, can_manage, create_token, current_user, hash_password, require, signed_in_user
from ..services import audit, governance, otp

router = APIRouter(prefix="/api")
log = logging.getLogger(__name__)


@router.get("/auth/me", response_model=UserOut)
def me(user: User = Depends(signed_in_user)):
    return user


class OtpRequestIn(BaseModel):
    identifier: str = Field(max_length=255)  # email, or a verified WhatsApp number


class OtpVerifyIn(BaseModel):
    identifier: str = Field(max_length=255)
    code: str = Field(max_length=10)


class AccessRequestIn(BaseModel):
    email: str = Field(max_length=255)
    full_name: str = Field(min_length=2, max_length=200)
    note: str | None = Field(None, max_length=1000)


class AccessDecisionIn(BaseModel):
    role: str = Role.VIEWER


class PhoneIn(BaseModel):
    phone: str


class PhoneVerifyIn(BaseModel):
    phone: str
    code: str


def _ip(request: Request) -> str | None:
    return request.client.host if request.client else None


def _no_account(db: Session, identifier: str) -> HTTPException:
    """Explain why an identifier can't sign in, and whether it may request access."""
    ident = identifier.strip()
    if not otp.is_email(ident):
        return HTTPException(404, "This number isn't linked to an account. Sign in with your email first, "
                                  "then verify your WhatsApp number.")
    if not otp.allowed_signup_email(ident):
        return HTTPException(403, f"Only @{get_settings().allowed_signup_domain} email addresses can use this app.")
    user = otp.find_user(db, ident)
    if user and not user.is_active:
        return HTTPException(403, "This account is deactivated. Contact the admin.")
    req = db.scalar(select(AccessRequest).where(func.lower(AccessRequest.email) == ident.lower())
                    .order_by(AccessRequest.id.desc()))
    if req and req.status == "pending":
        return HTTPException(409, "Your access request is waiting for admin approval.")
    if req and req.status == "rejected":
        return HTTPException(403, "Your access request was declined. Contact the admin.")
    return HTTPException(404, "No account yet. Request access and the admin will approve it.")


@router.post("/auth/otp/request")
def otp_request(body: OtpRequestIn, request: Request, db: Session = Depends(get_db)):
    user = otp.find_by_identifier(db, body.identifier)
    if not user or not user.is_active:
        audit.log(db, "auth.otp_unknown", None, "user", None, {"identifier": body.identifier[:255]}, _ip(request))
        err = _no_account(db, body.identifier)
        db.commit()
        raise err
    try:
        sent = otp.request_login(db, user)
    except otp.OtpError as e:
        db.commit()
        raise HTTPException(429 if "wait" in str(e) or "Too many" in str(e) else 502, str(e))
    audit.log(db, "auth.otp_sent", user.id, "user", user.id, {"to": sent}, _ip(request))
    db.commit()
    return {"sent_to": sent, "ttl_minutes": get_settings().otp_ttl_minutes}


@router.post("/auth/otp/verify", response_model=TokenOut)
def otp_verify(body: OtpVerifyIn, request: Request, db: Session = Depends(get_db)):
    user = otp.find_by_identifier(db, body.identifier)
    if not user or not user.is_active or not otp.check(db, user, "login", body.code):
        audit.log(db, "auth.otp_failed", user.id if user else None, "user", user.id if user else None,
                  {"identifier": body.identifier}, _ip(request))
        db.commit()
        raise HTTPException(401, "Incorrect or expired code")
    user.last_login_at = datetime.now(timezone.utc)
    audit.log(db, "auth.login", user.id, "user", user.id, {"method": "otp"}, _ip(request))
    db.commit()
    return TokenOut(access_token=create_token(user), user=UserOut.model_validate(user))


def _access_out(r: AccessRequest) -> dict:
    return {"id": r.id, "email": r.email, "full_name": r.full_name, "note": r.note, "status": r.status, "role": r.role,
            "created_at": r.created_at, "decided_at": r.decided_at}


@router.post("/auth/access-request")
def access_request(body: AccessRequestIn, request: Request, db: Session = Depends(get_db)):
    """First-time users (@niveshaay.com only) ask for an account; the approver is notified by email."""
    email = body.email.strip().lower()
    if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email) or not otp.allowed_signup_email(email):
        raise HTTPException(403, f"Only @{get_settings().allowed_signup_domain} email addresses can request access.")
    if otp.find_user(db, email):
        raise HTTPException(409, "You already have an account. Sign in with your email.")
    last = db.scalar(select(AccessRequest).where(func.lower(AccessRequest.email) == email).order_by(AccessRequest.id.desc()))
    if last and last.status == "pending":
        raise HTTPException(409, "Your access request is already waiting for admin approval.")
    if db.scalar(select(func.count()).select_from(AccessRequest).where(AccessRequest.status == "pending")) >= 200:
        raise HTTPException(429, "Too many pending requests. Contact the admin.")
    req = AccessRequest(email=email, full_name=body.full_name.strip(), note=(body.note or "").strip() or None, ip=_ip(request))
    db.add(req)
    db.flush()
    audit.log(db, "auth.access_requested", None, "access_request", req.id, {"email": email}, _ip(request))
    db.commit()
    s = get_settings()
    if otp.email_configured():
        try:
            note = f"\nNote: {req.note}" if req.note else ""
            otp.send_mail(
                s.access_approver_email, "Admin", f"Access request: {req.full_name} ({email})",
                f"{req.full_name} ({email}) has asked for access to Niveshaay Distributor Intelligence.{note}\n\n"
                f"Approve or decline it in Settings > Users: {s.app_url}/settings",
                f"<p><b>{html.escape(req.full_name)}</b> ({html.escape(email)}) has asked for access to "
                f"Niveshaay Distributor Intelligence.</p>" + (f"<p>Note: {html.escape(req.note)}</p>" if req.note else "")
                + f"<p><a href='{html.escape(s.app_url)}/settings'>Approve or decline in Settings &rsaquo; Users</a></p>")
        except Exception as e:  # noqa: BLE001
            log.warning("Access request email to approver failed: %s", e)
    return {"ok": True, "message": "Request sent. You can sign in once the admin approves it."}


@router.get("/admin/access-requests")
def list_access_requests(status: str | None = "pending", db: Session = Depends(get_db), _: User = Depends(require())):
    q = select(AccessRequest).order_by(AccessRequest.id.desc()).limit(200)
    if status:
        q = q.where(AccessRequest.status == status)
    return [_access_out(r) for r in db.scalars(q)]


def _pending(db: Session, req_id: int) -> AccessRequest:
    req = db.get(AccessRequest, req_id)
    if not req:
        raise HTTPException(404, "Request not found")
    if req.status != "pending":
        raise HTTPException(409, f"Request already {req.status}")
    return req


@router.post("/admin/access-requests/{req_id}/approve")
def approve_access(req_id: int, body: AccessDecisionIn, db: Session = Depends(get_db), admin: User = Depends(require())):
    if body.role not in Role._value2member_map_:
        raise HTTPException(400, "Unknown role")
    req = _pending(db, req_id)
    user = otp.find_user(db, req.email)
    if user:
        user.is_active = True
    else:
        # No usable password: they sign in with codes (email, then their verified WhatsApp number).
        user = User(email=req.email, full_name=req.full_name, role=body.role,
                    password_hash=hash_password(secrets.token_urlsafe(32)))
        db.add(user)
    req.status, req.role, req.decided_by_id, req.decided_at = "approved", body.role, admin.id, datetime.now(timezone.utc)
    db.flush()
    audit.log(db, "auth.access_approved", admin.id, "user", user.id, {"email": req.email, "role": body.role})
    db.commit()
    s = get_settings()
    if otp.email_configured():
        try:
            otp.send_mail(req.email, req.full_name, "Your Niveshaay Distributor Intelligence access is approved",
                          f"Hello {req.full_name}, your access has been approved. Sign in at {s.app_url}/login with your email; "
                          "you'll then be asked to add your WhatsApp number for sign-in codes.",
                          f"<p>Hello {html.escape(req.full_name)},</p><p>Your access has been approved. "
                          f"<a href='{html.escape(s.app_url)}/login'>Sign in</a> with your email; you'll then be asked to add "
                          "your WhatsApp number for sign-in codes.</p>")
        except Exception as e:  # noqa: BLE001
            log.warning("Approval email to %s failed: %s", req.email, e)
    return _access_out(req)


@router.post("/admin/access-requests/{req_id}/reject")
def reject_access(req_id: int, db: Session = Depends(get_db), admin: User = Depends(require())):
    req = _pending(db, req_id)
    req.status, req.decided_by_id, req.decided_at = "rejected", admin.id, datetime.now(timezone.utc)
    audit.log(db, "auth.access_rejected", admin.id, "access_request", req.id, {"email": req.email})
    db.commit()
    return _access_out(req)


@router.post("/auth/whatsapp/start")
def whatsapp_start(body: PhoneIn, db: Session = Depends(get_db), user: User = Depends(signed_in_user)):
    try:
        phone = otp.request_whatsapp_verification(db, user, body.phone)
    except otp.OtpError as e:
        db.commit()
        raise HTTPException(400, str(e))
    db.commit()
    return {"phone": phone, "masked": otp.mask_phone(phone)}


@router.post("/auth/whatsapp/verify", response_model=UserOut)
def whatsapp_verify(body: PhoneVerifyIn, request: Request, db: Session = Depends(get_db), user: User = Depends(signed_in_user)):
    try:
        phone = otp.confirm_whatsapp(db, user, body.phone, body.code)
    except otp.OtpError as e:
        db.commit()
        raise HTTPException(400, str(e))
    audit.log(db, "auth.whatsapp_verified", user.id, "user", user.id, {"phone": otp.mask_phone(phone)}, _ip(request))
    db.commit()
    return user


# ------------------------------------------------------------------ users

@router.get("/users", response_model=list[UserOut])
def list_users(db: Session = Depends(get_db), _: User = Depends(current_user)):
    return db.scalars(select(User).order_by(User.full_name)).all()


@router.post("/users", response_model=UserOut)
def create_user(body: UserCreate, db: Session = Depends(get_db), admin: User = Depends(require())):
    if body.role not in Role._value2member_map_:
        raise HTTPException(400, "Unknown role")
    user = User(email=body.email.lower(), full_name=body.full_name, role=body.role, password_hash=hash_password(secrets.token_urlsafe(32)))  # sign-in is by code only
    db.add(user)
    try:
        db.flush()
    except IntegrityError:
        raise HTTPException(409, "Email already exists")
    audit.log(db, "user.create", admin.id, "user", user.id, {"email": user.email, "role": user.role})
    db.commit()
    return user


@router.patch("/users/{user_id}", response_model=UserOut)
def update_user(user_id: int, body: UserUpdate, db: Session = Depends(get_db), admin: User = Depends(require())):
    user = db.get(User, user_id) or _404("User")
    changes = body.model_dump(exclude_unset=True)
    if "role" in changes and changes["role"] not in Role._value2member_map_:
        raise HTTPException(400, "Unknown role")
    for k, v in changes.items():
        setattr(user, k, v)
    audit.log(db, "user.update", admin.id, "user", user.id, {k: v for k, v in changes.items()})
    db.commit()
    return user


# ------------------------------------------------------------------ cities

@router.get("/cities")
def list_cities(db: Session = Depends(get_db), _: User = Depends(current_user)):
    counts = dict(db.execute(select(Organization.city_id, func.count()).where(Organization.merged_into_id.is_(None))
                             .group_by(Organization.city_id)).all())
    return [{**CityOut.model_validate(c).model_dump(), "prospect_count": counts.get(c.id, 0)}
            for c in db.scalars(select(City).order_by(City.sort_order, City.name))]


@router.post("/cities", response_model=CityOut)
def create_city(body: CityIn, db: Session = Depends(get_db), user: User = Depends(can_manage)):
    city = City(**body.model_dump())
    db.add(city)
    try:
        db.flush()
    except IntegrityError:
        raise HTTPException(409, "City already exists")
    audit.log(db, "city.create", user.id, "city", city.id, body.model_dump())
    db.commit()
    return city


@router.put("/cities/{city_id}", response_model=CityOut)
def update_city(city_id: int, body: CityIn, db: Session = Depends(get_db), user: User = Depends(can_manage)):
    city = db.get(City, city_id) or _404("City")
    for k, v in body.model_dump().items():
        setattr(city, k, v)
    audit.log(db, "city.update", user.id, "city", city.id, body.model_dump())
    db.commit()
    return city


# ------------------------------------------------------------------ data sources / integrations

@router.get("/sources")
def list_sources(db: Session = Depends(get_db), _: User = Depends(current_user)):
    s = get_settings()
    configured = {
        "google_places": bool(s.google_places_api_key),
        "search_api": provider_configured(),
        "licensed_arn_feed": bool(s.arn_feed_url and s.arn_feed_token),
        "company_website": True,
        "amfi_directory_import": True,
        "linkedin_manual_import": True,
        "linkedin_apify": bool(s.apify_api_token),
        "manual_entry": True,
        "csv_import": True,
    }
    return [{"key": d.key, "name": d.name, "kind": d.kind, "terms_url": d.terms_url, "is_enabled": d.is_enabled,
             "requires_credentials": d.requires_credentials, "configured": configured.get(d.key, False),
             "compliance_notes": d.compliance_notes} for d in db.scalars(select(DataSource).order_by(DataSource.id))]


@router.get("/integrations")
def integrations(_: User = Depends(current_user)):
    s = get_settings()
    return {
        "google_places": bool(s.google_places_api_key),
        "search_api": {"provider": s.search_provider, "configured": provider_configured()},
        "anthropic": {"configured": bool(s.anthropic_api_key), "model": s.llm_model},
        "apify_linkedin": {"configured": bool(s.apify_api_token), "monthly_budget_usd": s.apify_monthly_budget_usd},
        "email_deliverability": bool(s.email_verifier_api_key),
        "licensed_arn_feed": bool(s.arn_feed_url and s.arn_feed_token),
        "zoho_crm": bool(s.zoho_client_id and s.zoho_client_secret and s.zoho_refresh_token),
        "job_backend": "celery" if s.use_celery else "local-thread",
        "database": "sqlite (dev only)" if s.is_sqlite else "postgresql",
    }


@router.patch("/sources/{key}")
def toggle_source(key: str, is_enabled: bool, db: Session = Depends(get_db), user: User = Depends(require())):
    ds = db.scalar(select(DataSource).where(DataSource.key == key)) or _404("Source")
    ds.is_enabled = is_enabled
    audit.log(db, "source.toggle", user.id, "data_source", key, {"is_enabled": is_enabled})
    db.commit()
    return {"key": key, "is_enabled": is_enabled}


# ------------------------------------------------------------------ settings

@router.get("/settings/{key}")
def get_setting(key: str, db: Session = Depends(get_db), _: User = Depends(current_user)):
    if key not in governance.DEFAULT_SETTINGS:
        _404("Setting")
    return governance.get_setting(db, key)


@router.put("/settings/{key}")
def put_setting(key: str, value: dict, db: Session = Depends(get_db), user: User = Depends(current_user)):
    if key not in governance.DEFAULT_SETTINGS:
        _404("Setting")
    # Enabling bulk outreach is a compliance decision; other settings are admin-only.
    if key == "outreach":
        if user.role not in (Role.COMPLIANCE, Role.ADMIN):
            raise HTTPException(403, "Only compliance can change outreach approval")
        if value.get("bulk_outreach_enabled"):
            value = {**value, "approved_by": user.email, "approved_at": datetime.now(timezone.utc).isoformat()}
    elif user.role != Role.ADMIN:
        raise HTTPException(403, "Admin only")
    out = governance.put_setting(db, key, value, user.id)
    db.commit()
    return out


# ------------------------------------------------------------------ suppression / do-not-contact

@router.get("/suppression")
def list_suppression(db: Session = Depends(get_db), _: User = Depends(current_user)):
    return [{"id": r.id, "kind": r.kind, "value": r.value, "reason": r.reason, "source": r.source, "created_at": r.created_at}
            for r in db.scalars(select(SuppressionRecord).order_by(SuppressionRecord.created_at.desc()))]


@router.post("/suppression")
def add_suppression(body: SuppressionIn, db: Session = Depends(get_db), user: User = Depends(require(Role.COMPLIANCE, Role.MANAGER, Role.RM))):
    value = governance.normalize_suppression(body.kind, body.value)
    if not value:
        raise HTTPException(400, f"Invalid {body.kind} value")
    rec = db.scalar(select(SuppressionRecord).where(SuppressionRecord.kind == body.kind, SuppressionRecord.value == value))
    if rec is None:
        rec = SuppressionRecord(kind=body.kind, value=value, reason=body.reason, source=body.source, created_by_id=user.id)
        db.add(rec)
        db.flush()
    affected = governance.apply_suppression_to_matches(db, rec)
    audit.log(db, "suppression.add", user.id, "suppression", rec.id, {"kind": body.kind, "value": value, "affected": affected})
    db.commit()
    return {"id": rec.id, "kind": rec.kind, "value": rec.value, "affected_prospects": affected}


@router.delete("/suppression/{rec_id}")
def remove_suppression(rec_id: int, db: Session = Depends(get_db), user: User = Depends(can_compliance)):
    rec = db.get(SuppressionRecord, rec_id) or _404("Suppression record")
    audit.log(db, "suppression.remove", user.id, "suppression", rec.id, {"kind": rec.kind, "value": rec.value})
    db.delete(rec)
    db.commit()
    return {"ok": True}


# ------------------------------------------------------------------ audit

@router.get("/audit")
def audit_log(limit: int = 200, action: str | None = None, db: Session = Depends(get_db), _: User = Depends(require(Role.COMPLIANCE))):
    q = select(AuditLog, User.email).outerjoin(User, User.id == AuditLog.user_id).order_by(AuditLog.created_at.desc()).limit(sqlite_limit(limit, 1000))
    if action:
        q = q.where(func.lower(AuditLog.action).like(f"{action}%".lower()))  # case-insensitive, as SQLite LIKE was
    return [{"id": a.id, "user": email, "action": a.action, "entity_type": a.entity_type, "entity_id": a.entity_id,
             "details": a.details, "ip": a.ip_address, "created_at": a.created_at} for a, email in db.execute(q).all()]


def _404(what: str):
    raise HTTPException(404, f"{what} not found")
