"""Login: e-mail OTP for AIF team members who are allowed into Niveshaay CRM (see access.py)."""
import logging
import os
import secrets
import smtplib
import threading
import time
from collections import deque
from datetime import datetime, timedelta
from email.message import EmailMessage

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel
from sqlmodel import Session

import hub_bridge
from access import login_allowed, team_users, user_record
from handlers import canonical_name
from auth_utils import create_access_token, get_current_user
from database import get_session
from mailer import Mailer, MailNotConfigured

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/auth", tags=["auth"])


class _OTPStore:
    """In-process OTP store + sliding-window rate limiter (single worker)."""
    WINDOW = 600
    MAX_SENDS_PER_EMAIL = 5
    MAX_SENDS_PER_IP = 20
    MAX_FAILS = 5

    def __init__(self):
        self._lock = threading.Lock()
        self._otps: dict = {}
        self._sends_email: dict = {}
        self._sends_ip: dict = {}
        self._fails: dict = {}

    @staticmethod
    def _prune(q: deque, now: float, window: int) -> None:
        while q and q[0] < now - window:
            q.popleft()

    def allow_send(self, email: str, ip: str) -> bool:
        now = time.time()
        with self._lock:
            eq = self._sends_email.setdefault(email, deque())
            iq = self._sends_ip.setdefault(ip, deque())
            self._prune(eq, now, self.WINDOW)
            self._prune(iq, now, self.WINDOW)
            if len(eq) >= self.MAX_SENDS_PER_EMAIL or len(iq) >= self.MAX_SENDS_PER_IP:
                return False
            eq.append(now)
            iq.append(now)
            return True

    def store(self, email: str, otp: str, ttl_minutes: int = 5) -> None:
        with self._lock:
            now = datetime.now()
            for k in [k for k, v in self._otps.items() if v["expires"] < now]:
                self._otps.pop(k, None)
            self._otps[email] = {"otp": otp, "expires": now + timedelta(minutes=ttl_minutes)}

    def verify(self, email: str, supplied: str) -> str:
        now = time.time()
        with self._lock:
            fq = self._fails.setdefault(email, deque())
            self._prune(fq, now, self.WINDOW)
            if len(fq) >= self.MAX_FAILS:
                return "rate_limited"
            entry = self._otps.get(email)
            if entry is None:
                return "missing"
            if datetime.now() > entry["expires"]:
                self._otps.pop(email, None)
                return "expired"
            if not secrets.compare_digest(entry["otp"], supplied):
                fq.append(now)
                return "invalid"
            self._otps.pop(email, None)
            self._fails.pop(email, None)
            return "ok"


otp_store = _OTPStore()


def _otp_message(to_email: str, otp: str, sender: str) -> EmailMessage:
    msg = EmailMessage()
    msg.set_content(f"Your OTP for the Niveshaay Prospect Portal is: {otp}\n\nIt expires in 5 minutes.")
    msg["Subject"] = "Niveshaay CRM login OTP"
    msg["From"] = sender
    msg["To"] = to_email
    return msg


def send_email_otp(to_email: str, otp: str) -> None:
    """ZeptoMail when configured (from PROSPECT_OTP_FROM / OTP_MAIL_DEFAULT_SENDER), SMTP fallback."""
    otp_from = os.getenv("PROSPECT_OTP_FROM") or os.getenv("OTP_MAIL_DEFAULT_SENDER") or os.getenv("OTP_MAIL_USERNAME", "")
    try:
        mailer = Mailer()
    except MailNotConfigured:
        mailer = None
    if mailer is not None and mailer.transport == "zeptomail":
        if otp_from:
            mailer.from_address = otp_from
        mailer.from_name = "Niveshaay CRM"
        try:
            mailer.send(_otp_message(to_email, otp, mailer.from_header), archive=False)
            return
        except Exception:
            logger.exception("ZeptoMail failure while sending OTP; falling back to SMTP")

    user, password = os.getenv("OTP_MAIL_USERNAME", ""), os.getenv("OTP_MAIL_PASSWORD", "")
    if not user or not password:
        raise HTTPException(status_code=500, detail="Email service not configured")
    try:
        with smtplib.SMTP(os.getenv("MAIL_SERVER", "smtp.office365.com"), int(os.getenv("MAIL_PORT", "587")), timeout=10) as server:
            server.starttls()
            server.login(user, password)
            server.send_message(_otp_message(to_email, otp, otp_from or user))
    except Exception:
        logger.exception("SMTP failure while sending OTP")
        raise HTTPException(status_code=500, detail="Failed to send OTP")


class SendOTPRequest(BaseModel):
    email: str


class VerifyOTPRequest(BaseModel):
    email: str
    otp: str


def _own_login_off() -> None:
    """Inside the Niveshaay dashboard, people sign in there; the CRM's own OTP login is off."""
    if hub_bridge.enabled():
        raise HTTPException(status_code=404, detail="Not found")


@router.post("/send-otp")
def send_otp(body: SendOTPRequest, http_request: Request, session: Session = Depends(get_session)):
    _own_login_off()
    email = (body.email or "").strip().lower()
    if not email:
        raise HTTPException(status_code=400, detail="Email is required")
    ip = http_request.client.host if http_request.client else "unknown"
    if not otp_store.allow_send(email, ip):
        raise HTTPException(status_code=429, detail="Too many OTP requests. Try again later.")
    rec = user_record(session, email)
    if not rec:
        raise HTTPException(status_code=400, detail="Invalid email. Please try again")
    allowed, reason = login_allowed(session, rec)
    if not allowed:
        raise HTTPException(status_code=403, detail=reason)
    otp = str(secrets.randbelow(900000) + 100000)
    otp_store.store(email, otp)
    send_email_otp(rec["email_id"], otp)
    return {"message": "OTP sent successfully"}


@router.post("/verify-otp")
def verify_otp(body: VerifyOTPRequest, session: Session = Depends(get_session)):
    _own_login_off()
    email = (body.email or "").strip().lower()
    result = otp_store.verify(email, (body.otp or "").strip())
    if result == "rate_limited":
        raise HTTPException(status_code=429, detail="Too many failed attempts. Try again later.")
    if result == "missing":
        raise HTTPException(status_code=400, detail="No OTP request found for this email")
    if result == "expired":
        raise HTTPException(status_code=400, detail="OTP expired")
    if result == "invalid":
        raise HTTPException(status_code=400, detail="Invalid OTP")
    rec = user_record(session, email)
    if not rec:
        raise HTTPException(status_code=404, detail="User not found")
    allowed, reason = login_allowed(session, rec)
    if not allowed:
        raise HTTPException(status_code=403, detail=reason)
    token = create_access_token(sub=rec["email_id"], role=rec["role"], name=rec["name"])
    return {
        "success": True,
        "access_token": token,
        "token_type": "bearer",
        "user": {"email_id": rec["email_id"], "role": rec["role"], "name": rec["name"],
                 "handler_name": canonical_name(rec["email_id"], rec["name"])},
    }


@router.get("/me")
def me(user: dict = Depends(get_current_user)):
    import lead_business
    out = {**user, "handler_name": canonical_name(user.get("email_id"), user.get("name"))}
    if lead_business.is_owner_email(user.get("email_id")):
        out["business_view"] = True   # only shows the business figures; /api/lead-business checks again (404 for anyone else)
    return out


@router.get("/users")
def users(session: Session = Depends(get_session), user: dict = Depends(get_current_user)):
    """AIF team members, for the lead-sharing picker."""
    return {"users": team_users(session)}
