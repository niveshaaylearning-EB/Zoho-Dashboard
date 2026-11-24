"""One-time login codes, sent by email (Zoho CPaaS / ZeptoMail API) and WhatsApp (DoubleTick template).

Login: the code goes to the user's email and, once verified, their WhatsApp number; either copy works.
WhatsApp numbers are only trusted after the user proves they receive a code on that number while
already signed in, so nobody can attach their own number to someone else's account.
"""

import base64
import hashlib
import hmac
import html
import logging
import re
import secrets
from datetime import datetime, timedelta, timezone

import httpx
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..config import get_settings
from ..models import LoginCode, User

log = logging.getLogger(__name__)
MAX_ATTEMPTS = 5
RESEND_SECONDS = 30
MAX_PER_HOUR = 10


class OtpError(Exception):
    pass


def normalize_phone(raw: str) -> str:
    """E.164; a bare 10-digit Indian mobile gets +91."""
    digits = re.sub(r"\D", "", raw or "")
    if len(digits) == 10 and digits[0] in "6789":
        digits = "91" + digits
    elif len(digits) == 11 and digits.startswith("0"):
        digits = "91" + digits[1:]
    if not 10 <= len(digits) <= 15:
        raise OtpError("Enter a valid WhatsApp number with country code, e.g. +91 98200 12345")
    return "+" + digits


def mask_email(e: str) -> str:
    name, _, dom = e.partition("@")
    return f"{name[:2]}{'•' * max(1, len(name) - 2)}@{dom}"


def mask_phone(p: str) -> str:
    return f"{p[:3]} ••••• {p[-4:]}"


def _hash(code: str) -> str:
    return hmac.new(get_settings().secret_key.encode(), code.encode(), hashlib.sha256).hexdigest()


def _aware(d: datetime) -> datetime:
    return d if d.tzinfo else d.replace(tzinfo=timezone.utc)


def _issue(db: Session, user: User, purpose: str, phone: str | None = None) -> str:
    now = datetime.now(timezone.utc)
    recent = db.scalars(select(LoginCode).where(LoginCode.user_id == user.id, LoginCode.purpose == purpose,
                                                LoginCode.created_at >= now - timedelta(hours=1))
                        .order_by(LoginCode.id.desc())).all()
    if recent and _aware(recent[0].created_at) > now - timedelta(seconds=RESEND_SECONDS):
        raise OtpError(f"Please wait {RESEND_SECONDS} seconds before asking for another code")
    if len(recent) >= MAX_PER_HOUR:
        raise OtpError("Too many codes requested. Try again in an hour.")
    for old in db.scalars(select(LoginCode).where(LoginCode.user_id == user.id, LoginCode.purpose == purpose,
                                                  LoginCode.used_at.is_(None))):
        old.used_at = now  # only the newest code is valid
    code = f"{secrets.randbelow(1_000_000):06d}"
    db.add(LoginCode(user_id=user.id, purpose=purpose, code_hash=_hash(code), phone=phone,
                     expires_at=now + timedelta(minutes=get_settings().otp_ttl_minutes), created_at=now))
    db.flush()
    return code


def check(db: Session, user: User, purpose: str, code: str, phone: str | None = None) -> bool:
    now = datetime.now(timezone.utc)
    row = db.scalar(select(LoginCode).where(LoginCode.user_id == user.id, LoginCode.purpose == purpose,
                                            LoginCode.used_at.is_(None)).order_by(LoginCode.id.desc()))
    if not row or _aware(row.expires_at) < now or row.attempts >= MAX_ATTEMPTS:
        return False
    row.attempts += 1
    if phone is not None and row.phone != phone:
        return False
    if not hmac.compare_digest(row.code_hash, _hash(re.sub(r"\D", "", code or ""))):
        return False
    row.used_at = now
    return True


# ------------------------------------------------------------------ delivery

def email_configured() -> bool:
    return bool(get_settings().zoho_mail_api_key)


def whatsapp_configured() -> bool:
    return bool(get_settings().doubletick_api_key)


def send_email_code(to: str, name: str, code: str) -> None:
    ttl = get_settings().otp_ttl_minutes
    send_mail(
        to, name, f"{code} is your Niveshaay sign-in code",
        f"Your Niveshaay Distributor Intelligence sign-in code is {code}. It expires in {ttl} minutes. "
        "If you did not try to sign in, ignore this email.",
        (f"<p>Hello {html.escape(name)},</p><p>Your Niveshaay Distributor Intelligence sign-in code is</p>"
         f"<p style='font-size:28px;font-weight:bold;letter-spacing:4px'>{code}</p>"
         f"<p>It expires in {ttl} minutes. If you did not try to sign in, ignore this email.</p>"))


def send_mail(to: str, name: str, subject: str, text: str, html_body: str, *, from_address: str | None = None,
              from_name: str | None = None, reply_to: str | None = None, headers: dict[str, str] | None = None,
              attachment: tuple[str, str, bytes] | None = None, wrap: bool = True) -> str:
    """Email through the Zoho CPaaS / ZeptoMail send-mail API. Returns Zoho's request id.
    attachment = (file name, mime type, bytes)."""
    s = get_settings()
    key = s.zoho_mail_api_key or ""
    if not key.lower().startswith("zoho-enczapikey"):
        key = f"Zoho-enczapikey {key}"
    payload: dict = {
        "from": {"address": from_address or s.otp_email_from, "name": from_name or s.otp_email_from_name},
        "to": [{"email_address": {"address": to, "name": name}}],
        "subject": subject, "textbody": text,
        "htmlbody": f"<div style='font-family:Arial,sans-serif;font-size:14px;color:#222'>{html_body}</div>" if wrap else html_body,
        "track_opens": False, "track_clicks": False,
    }
    if reply_to:
        payload["reply_to"] = [{"address": reply_to}]
    if headers:
        payload["mime_headers"] = headers
    if attachment:
        fname, mime, data = attachment
        payload["attachments"] = [{"name": fname, "mime_type": mime, "content": base64.b64encode(data).decode()}]
    last_err: Exception | None = None
    for url in [u.strip() for u in s.zoho_mail_api_urls.split(",") if u.strip()]:
        try:
            r = httpx.post(url, json=payload, timeout=20, headers={
                "Authorization": key, "Content-Type": "application/json", "Accept": "application/json"})
        except httpx.TransportError as e:  # host unreachable: try the next one
            last_err = e
            continue
        if r.status_code >= 300:
            raise OtpError(f"Email service returned {r.status_code}: {r.text[:300]}")
        try:
            return str(r.json().get("request_id") or "")
        except ValueError:
            return ""
    raise OtpError(f"Email service unreachable: {last_err}")


def send_whatsapp_code(to_e164: str, code: str) -> None:
    s = get_settings()
    r = httpx.post(f"{s.doubletick_api_url}/whatsapp/message/template", timeout=20, headers={
        "Authorization": s.doubletick_api_key or "", "Content-Type": "application/json", "Accept": "application/json"},
        json={"messages": [{"from": s.doubletick_from, "to": to_e164, "content": {
            "templateName": s.otp_whatsapp_template, "language": "en",
            "templateData": {"body": {"placeholders": [code]}, "buttons": [{"type": "URL"}]}}}]})
    if r.status_code >= 300:
        raise OtpError(f"WhatsApp service returned {r.status_code}: {r.text[:300]}")
    msg = (r.json().get("messages") or [{}])[0]
    if msg.get("status") not in ("ENQUEUED", "SENT", "DELIVERED"):
        raise OtpError(f"WhatsApp did not accept the code: {msg.get('errorMessage') or msg}")


# ------------------------------------------------------------------ flows

def request_login(db: Session, user: User) -> list[str]:
    """Send a login code to every channel the user has; returns where it went (masked)."""
    code = _issue(db, user, "login")
    sent, errors = [], []
    if email_configured():
        try:
            send_email_code(user.email, user.full_name, code)
            sent.append(f"email {mask_email(user.email)}")
        except Exception as e:  # noqa: BLE001
            log.warning("Login code email to %s failed: %s", user.email, e)
            errors.append(f"email: {e}")
    if user.whatsapp_phone and user.whatsapp_verified_at and whatsapp_configured():
        try:
            send_whatsapp_code(user.whatsapp_phone, code)
            sent.append(f"WhatsApp {mask_phone(user.whatsapp_phone)}")
        except Exception as e:  # noqa: BLE001
            log.warning("Login code WhatsApp to %s failed: %s", user.whatsapp_phone, e)
            errors.append(f"WhatsApp: {e}")
    if not sent:
        raise OtpError("Could not send a sign-in code" + (f" ({'; '.join(errors)})" if errors else
                                                           ": email and WhatsApp codes are not set up"))
    return sent


def request_whatsapp_verification(db: Session, user: User, phone_raw: str) -> str:
    if not whatsapp_configured():
        raise OtpError("WhatsApp (DoubleTick) is not set up")
    phone = normalize_phone(phone_raw)
    taken = db.scalar(select(User.id).where(User.whatsapp_phone == phone, User.id != user.id,
                                            User.whatsapp_verified_at.is_not(None)))
    if taken:
        raise OtpError("This WhatsApp number is already linked to another user")
    code = _issue(db, user, "whatsapp", phone)
    send_whatsapp_code(phone, code)
    return phone


def confirm_whatsapp(db: Session, user: User, phone_raw: str, code: str) -> str:
    phone = normalize_phone(phone_raw)
    if not check(db, user, "whatsapp", code, phone):
        raise OtpError("Incorrect or expired code")
    user.whatsapp_phone, user.whatsapp_verified_at = phone, datetime.now(timezone.utc)
    return phone


def find_user(db: Session, email: str) -> User | None:
    return db.scalar(select(User).where(func.lower(User.email) == (email or "").strip().lower()))


def is_email(identifier: str) -> bool:
    return "@" in (identifier or "")


def find_by_identifier(db: Session, identifier: str) -> User | None:
    """Email, or a WhatsApp number that the user has already verified."""
    if is_email(identifier):
        return find_user(db, identifier)
    try:
        phone = normalize_phone(identifier)
    except OtpError:
        return None
    return db.scalar(select(User).where(User.whatsapp_phone == phone, User.whatsapp_verified_at.is_not(None)))


def allowed_signup_email(email: str) -> bool:
    dom = get_settings().allowed_signup_domain.lower()
    return (email or "").strip().lower().endswith("@" + dom)
