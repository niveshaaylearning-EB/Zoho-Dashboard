"""Send Communication: email + WhatsApp programmes that distributors are enrolled into.

A prospect is enrolled into a track (introduction, onboarding, follow-up, reminder, booking, factsheet).
`process_due` runs every minute and sends whatever is due. Nothing is simulated: without SMTP settings
email steps wait, and WhatsApp steps are skipped (and logged) unless WhatsApp is configured AND the
distributor has opted in, as WhatsApp Business policy requires for business-initiated messages.
WhatsApp goes out through DoubleTick using templates approved on that account.
"""

import hashlib
import hmac
import html
import logging
import mimetypes
import re
import smtplib
from datetime import date, datetime, timedelta, timezone
from email.message import EmailMessage
from email.utils import formataddr, make_msgid
from pathlib import Path
from zoneinfo import ZoneInfo

import httpx
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..config import get_settings
from ..enums import PipelineStatus, ReviewStatus
from ..models import (
    CommEnrollment,
    CommMessage,
    CommStep,
    CommTrack,
    Organization,
    SalesActivity,
    SuppressionRecord,
    User,
)
from . import audit, governance
from .prospect_query import _best

log = logging.getLogger(__name__)
IST = ZoneInfo("Asia/Kolkata")
PLACEHOLDERS = ["contact_name", "company", "city", "arn", "rm_name", "rm_email", "month", "sender_name"]


class EnrollError(ValueError):
    pass


def _aware(dt: datetime | None) -> datetime | None:
    return dt if dt is None or dt.tzinfo else dt.replace(tzinfo=timezone.utc)


# ------------------------------------------------------------------ default programmes

DISCLAIMER_NOTE = "Every message automatically ends with the regulatory footer and an unsubscribe line."

DEFAULT_TRACKS: list[dict] = [
    {
        "key": "new_distributor", "name": "New Distributor Introduction", "kind": "sequence",
        "description": "First contact: who Niveshaay is and why partnering helps the distributor's clients.",
        "steps": [
            {"channel": "email", "delay_days": 0, "subject": "Partnering with Niveshaay — research-backed portfolios for your clients",
             "body": "Dear {{contact_name}},\n\nI am {{rm_name}} from Niveshaay Investment Advisors. We work with mutual fund "
                     "distributors in {{city}} who want to offer their clients research-backed equity portfolios alongside "
                     "their existing mutual fund advice.\n\nOur goal is simple: help you deepen client relationships with "
                     "well-researched, long-term investment ideas, while you remain the client's primary advisor.\n\n"
                     "Would you be open to a 20-minute call this week to see whether this fits your practice?\n\n"
                     "Regards,\n{{rm_name}}\n{{rm_email}}"},
            {"channel": "whatsapp", "delay_days": 0, "wa_template_name": "distributor_intro", "wa_params": ["contact_name", "rm_name"],
             "body": "Hello {{contact_name}}, this is {{rm_name}} from Niveshaay. I have emailed you about partnering with us "
                     "to offer research-backed portfolios to your clients. Happy to share details whenever convenient."},
            {"channel": "email", "delay_days": 3, "subject": "How distributors work with Niveshaay",
             "body": "Dear {{contact_name}},\n\nFollowing up on my earlier note. Distributors who partner with us typically:\n"
                     "- offer clients a research-led equity option alongside mutual funds\n"
                     "- get regular research updates and portfolio commentary to share\n"
                     "- receive dedicated support from a relationship manager\n\n"
                     "If this is of interest, simply reply to this email and I will set up a short call.\n\n"
                     "Regards,\n{{rm_name}}"},
        ],
    },
    {
        "key": "onboarding", "name": "Onboarding", "kind": "sequence",
        "description": "For distributors who have agreed to partner: welcome, documents and first steps.",
        "steps": [
            {"channel": "email", "delay_days": 0, "subject": "Welcome to the Niveshaay partner network",
             "body": "Dear {{contact_name}},\n\nThank you for partnering with Niveshaay. To complete onboarding we will need:\n"
                     "1. ARN certificate ({{arn}})\n2. PAN of the firm / ARN holder\n3. Cancelled cheque for the payout account\n"
                     "4. Signed partner agreement (attached / to follow)\n\nYour relationship manager {{rm_name}} ({{rm_email}}) "
                     "will guide you through each step.\n\nRegards,\nTeam Niveshaay"},
            {"channel": "whatsapp", "delay_days": 0, "wa_template_name": "partner_welcome", "wa_params": ["contact_name", "rm_name"],
             "body": "Welcome to Niveshaay, {{contact_name}}! {{rm_name}} will be your relationship manager. We have emailed the onboarding checklist."},
            {"channel": "email", "delay_days": 2, "subject": "Getting started: your first client conversations",
             "body": "Dear {{contact_name}},\n\nHere is how to get started with your clients:\n- review our current research notes\n"
                     "- identify clients looking for long-term equity exposure\n- book a joint call with {{rm_name}} if helpful\n\n"
                     "Regards,\nTeam Niveshaay"},
        ],
    },
    {
        "key": "follow_up", "name": "Follow-up", "kind": "sequence",
        "description": "Gentle follow-ups after a first conversation or an unanswered introduction.",
        "steps": [
            {"channel": "email", "delay_days": 0, "subject": "Following up — Niveshaay partnership",
             "body": "Dear {{contact_name}},\n\nI wanted to follow up on our earlier conversation about partnering with "
                     "Niveshaay. Do let me know if you have any questions, or a convenient time to speak.\n\nRegards,\n{{rm_name}}"},
            {"channel": "whatsapp", "delay_days": 4, "wa_template_name": "partner_follow_up", "wa_params": ["contact_name"],
             "body": "Hello {{contact_name}}, just following up on the Niveshaay partnership. Would a short call this week work?"},
            {"channel": "email", "delay_days": 7, "subject": "Should I close the loop?",
             "body": "Dear {{contact_name}},\n\nI have not heard back, so I will not follow up further for now. If partnering "
                     "with Niveshaay becomes relevant later, just reply to this email.\n\nRegards,\n{{rm_name}}"},
        ],
    },
    {
        "key": "reminder", "name": "Reminder", "kind": "sequence",
        "description": "Reminders for pending documents, meetings or actions.",
        "steps": [
            {"channel": "email", "delay_days": 0, "subject": "Reminder from Niveshaay",
             "body": "Dear {{contact_name}},\n\nA quick reminder about the pending item we discussed. Please let {{rm_name}} "
                     "know if you need anything from our side.\n\nRegards,\nTeam Niveshaay"},
            {"channel": "whatsapp", "delay_days": 0, "wa_template_name": "partner_reminder", "wa_params": ["contact_name"],
             "body": "Hello {{contact_name}}, a quick reminder from Niveshaay about the pending item. Reply here if you need help."},
        ],
    },
    {
        "key": "booking", "name": "Meeting Booking", "kind": "sequence",
        "description": "Invite the distributor to book a call or meeting with their relationship manager.",
        "steps": [
            {"channel": "email", "delay_days": 0, "subject": "Let's schedule a call — Niveshaay",
             "body": "Dear {{contact_name}},\n\nI would like to schedule a short call to walk you through how distributors "
                     "partner with Niveshaay. Please reply with two convenient time slots, or book directly here: "
                     "[add booking link].\n\nRegards,\n{{rm_name}}\n{{rm_email}}"},
            {"channel": "whatsapp", "delay_days": 0, "wa_template_name": "meeting_booking", "wa_params": ["contact_name", "rm_name"],
             "body": "Hello {{contact_name}}, {{rm_name}} from Niveshaay here. Could we schedule a 20-minute call? Please share a convenient time."},
        ],
    },
    {
        "key": "factsheet", "name": "Factsheet & Monthly Performance", "kind": "recurring", "recurrence": "monthly",
        "recurrence_day": 5, "send_on_enroll": True,
        "description": "Regular updates: the latest factsheet and monthly performance. Upload the new factsheet each month.",
        "steps": [
            {"channel": "email", "delay_days": 0, "subject": "Niveshaay factsheet — {{month}}",
             "body": "Dear {{contact_name}},\n\nPlease find attached the Niveshaay factsheet for {{month}}, including portfolio "
                     "performance and commentary. Past performance is not indicative of future returns.\n\n"
                     "For any questions, reach out to {{rm_name}} ({{rm_email}}).\n\nRegards,\nTeam Niveshaay"},
            {"channel": "whatsapp", "delay_days": 0, "wa_template_name": "monthly_factsheet", "wa_params": ["contact_name", "month"],
             "body": "Hello {{contact_name}}, the Niveshaay factsheet for {{month}} is attached. Past performance is not indicative of future returns."},
        ],
    },
]


def seed_tracks(db: Session) -> None:
    if db.scalar(select(CommTrack.id).limit(1)) is not None:
        return
    for i, t in enumerate(DEFAULT_TRACKS):
        track = CommTrack(key=t["key"], name=t["name"], description=t["description"], kind=t["kind"],
                          recurrence=t.get("recurrence"), recurrence_day=t.get("recurrence_day"),
                          send_on_enroll=t.get("send_on_enroll", True), sort_order=i)
        for j, s in enumerate(t["steps"]):
            track.steps.append(CommStep(position=j, channel=s["channel"], delay_days=s["delay_days"], subject=s.get("subject"),
                                        body=s["body"], wa_template_name=s.get("wa_template_name"), wa_params=s.get("wa_params", [])))
        db.add(track)
    db.flush()


# ------------------------------------------------------------------ channels

def channel_status() -> dict:
    s = get_settings()
    return {
        "email": bool((s.smtp_host and s.email_from) or s.zoho_mail_api_key),
        "email_via": "smtp" if s.smtp_host and s.email_from else "zoho" if s.zoho_mail_api_key else None,
        "whatsapp": bool(s.doubletick_api_key),
        "whatsapp_from": s.doubletick_from if s.doubletick_api_key else None,
        "email_from": _from_address(), "email_daily_limit": s.email_daily_limit, "whatsapp_daily_limit": s.whatsapp_daily_limit,
        "unsubscribe_links": bool(s.public_base_url),
    }


def _sent_today(db: Session, channel: str) -> int:
    start = datetime.now(IST).replace(hour=0, minute=0, second=0, microsecond=0).astimezone(timezone.utc)
    return db.scalar(select(func.count()).select_from(CommMessage).where(
        CommMessage.channel == channel, CommMessage.status == "sent", CommMessage.created_at >= start)) or 0


def unsubscribe_token(email: str) -> str:
    return hmac.new(get_settings().secret_key.encode(), email.lower().encode(), hashlib.sha256).hexdigest()[:32]


def unsubscribe(db: Session, email: str, token: str) -> bool:
    if not hmac.compare_digest(unsubscribe_token(email), token):
        return False
    email = email.lower()
    if not db.scalar(select(SuppressionRecord.id).where(SuppressionRecord.kind == "email", SuppressionRecord.value == email)):
        rec = SuppressionRecord(kind="email", value=email, reason="Unsubscribed via email link", source="unsubscribe_link")
        db.add(rec)
        db.flush()
        governance.apply_suppression_to_matches(db, rec)
    audit.log(db, "comm.unsubscribe", None, "email", email)
    return True


def context(org: Organization, rm: User | None) -> dict[str, str]:
    person = next((c for c in org.contacts if c.contact_type == "person" and c.person_name), None)
    reg = sorted(org.registrations, key=lambda r: r.arn_status != "Verified Active")[0] if org.registrations else None
    s = get_settings()
    return {
        "contact_name": person.person_name if person else org.name.title() if org.name.isupper() else org.name,
        "company": org.name, "city": org.city_name or "your city", "arn": reg.arn if reg else "",
        "rm_name": rm.full_name if rm else s.email_from_name, "rm_email": (rm.email if rm else s.email_reply_to or s.email_from) or "",
        "month": datetime.now(IST).strftime("%B %Y"), "sender_name": s.email_from_name,
    }


def render(text: str | None, ctx: dict[str, str]) -> str:
    return re.sub(r"\{\{\s*(\w+)\s*\}\}", lambda m: ctx.get(m.group(1), m.group(0)), text or "")


def _email_html(body: str, footer: str, unsubscribe_url: str | None) -> str:
    paras = "".join(f"<p style='margin:0 0 12px'>{html.escape(p).replace(chr(10), '<br>')}</p>" for p in body.split("\n\n"))
    unsub = (f"<a href='{html.escape(unsubscribe_url)}'>Unsubscribe</a>" if unsubscribe_url
             else "Reply with 'Unsubscribe' to stop receiving these emails.")
    return (f"<div style='font-family:Arial,sans-serif;font-size:14px;color:#222;line-height:1.5'>{paras}"
            f"<hr style='border:none;border-top:1px solid #ddd;margin:20px 0'>"
            f"<p style='font-size:11px;color:#777'>{html.escape(footer)}<br>{unsub}</p></div>")


def _from_address() -> str | None:
    s = get_settings()
    return s.email_from or (s.otp_email_from if s.zoho_mail_api_key else None)


def send_email(to: str, subject: str, body: str, attachment: tuple[str, str] | None = None,
               reply_to: str | None = None) -> str:
    s = get_settings()
    unsubscribe_url = (f"{s.public_base_url.rstrip('/')}/api/public/unsubscribe?e={to}&t={unsubscribe_token(to)}"
                       if s.public_base_url else None)
    reply_to = s.email_reply_to or reply_to
    if not (s.smtp_host and s.email_from) and s.zoho_mail_api_key:
        return _send_email_zoho(to, subject, body, attachment, reply_to, unsubscribe_url)
    msg = EmailMessage()
    msg["From"] = formataddr((s.email_from_name, s.email_from))
    msg["To"] = to
    msg["Subject"] = subject
    msg["Message-ID"] = make_msgid(domain=s.email_from.split("@")[-1])
    if reply_to:
        msg["Reply-To"] = reply_to
    msg["List-Unsubscribe"] = (f"<{unsubscribe_url}>, " if unsubscribe_url else "") + f"<mailto:{reply_to or s.email_from}?subject=Unsubscribe>"
    tail = "\n\n--\n" + s.comm_footer + "\n" + (f"Unsubscribe: {unsubscribe_url}" if unsubscribe_url
                                               else "Reply with 'Unsubscribe' to stop receiving these emails.")
    msg.set_content(body + tail)
    msg.add_alternative(_email_html(body, s.comm_footer, unsubscribe_url), subtype="html")
    if attachment:
        path, name = attachment
        ctype = mimetypes.guess_type(name)[0] or "application/octet-stream"
        maintype, subtype = ctype.split("/", 1)
        msg.add_attachment(Path(path).read_bytes(), maintype=maintype, subtype=subtype, filename=name)
    with smtplib.SMTP(s.smtp_host, s.smtp_port, timeout=30) as smtp:
        if s.smtp_use_tls:
            smtp.starttls()
        if s.smtp_user:
            smtp.login(s.smtp_user, s.smtp_password or "")
        smtp.send_message(msg)
    return msg["Message-ID"]


def _send_email_zoho(to: str, subject: str, body: str, attachment: tuple[str, str] | None,
                     reply_to: str | None, unsubscribe_url: str | None) -> str:
    """Same message (footer, unsubscribe line, attachment) through the Zoho CPaaS / ZeptoMail API."""
    from . import otp

    s = get_settings()
    tail = "\n\n--\n" + s.comm_footer + "\n" + (f"Unsubscribe: {unsubscribe_url}" if unsubscribe_url
                                               else "Reply with 'Unsubscribe' to stop receiving these emails.")
    unsub_to = reply_to or _from_address()
    headers = {"List-Unsubscribe": (f"<{unsubscribe_url}>, " if unsubscribe_url else "") + f"<mailto:{unsub_to}?subject=Unsubscribe>"}
    att = None
    if attachment:
        path, name = attachment
        att = (name, mimetypes.guess_type(name)[0] or "application/octet-stream", Path(path).read_bytes())
    return otp.send_mail(to, "", subject, body + tail, _email_html(body, s.comm_footer, unsubscribe_url),
                         from_address=_from_address(), from_name=s.email_from_name, reply_to=reply_to,
                         headers=headers, attachment=att, wrap=False)


# ---- WhatsApp via DoubleTick (https://docs.doubletick.io) -- same account and number as the PF performance dashboard.

_TEMPLATE_CACHE: dict = {"at": None, "items": None}


def _dt_headers() -> dict[str, str]:
    return {"Authorization": get_settings().doubletick_api_key or "", "Accept": "application/json",
            "Content-Type": "application/json"}


def approved_templates(force: bool = False) -> dict[str, dict]:
    """{name: {language, category, header, variables, text}} for APPROVED templates on the DoubleTick number.
    Cached for 10 minutes; a step whose template is not in here is skipped with a reason, never faked."""
    now = datetime.now(timezone.utc)
    if not force and _TEMPLATE_CACHE["items"] is not None and now - _TEMPLATE_CACHE["at"] < timedelta(minutes=10):
        return _TEMPLATE_CACHE["items"]
    s = get_settings()
    r = httpx.get(f"{s.doubletick_api_url}/v2/templates", headers=_dt_headers(), timeout=20)
    if r.status_code >= 400:
        raise RuntimeError(f"DoubleTick templates {r.status_code}: {r.text[:200]}")
    own = re.sub(r"\D", "", s.doubletick_from)
    items: dict[str, dict] = {}
    for t in r.json():
        if t.get("status") != "APPROVED" or (t.get("wabaPhoneNumber") and re.sub(r"\D", "", t["wabaPhoneNumber"]) != own):
            continue
        comps = {c.get("type"): c for c in t.get("components") or []}
        body = comps.get("BODY") or {}
        items[t["name"]] = {"name": t["name"], "language": t.get("language") or "en", "category": t.get("category"),
                            "header": (comps.get("HEADER") or {}).get("format"),
                            "variables": len(body.get("variables") or []), "text": body.get("text") or ""}
    _TEMPLATE_CACHE.update(at=now, items=items)
    return items


def attachment_token(step_id: int) -> str:
    return hmac.new(get_settings().secret_key.encode(), f"comm-file:{step_id}".encode(), hashlib.sha256).hexdigest()[:32]


def attachment_url(step: CommStep) -> str | None:
    """DoubleTick fetches template header media from a public URL, so attachments are served via a signed link."""
    base = get_settings().public_base_url
    if not base or not step.attachment_path:
        return None
    return f"{base.rstrip('/')}/api/public/comm-file/{step.id}?t={attachment_token(step.id)}"


def whatsapp_problem(step: CommStep) -> str | None:
    """Why this WhatsApp step cannot go out right now (checked before each send), or None if it can."""
    if not step.wa_template_name:
        return "Step has no approved WhatsApp template name"
    try:
        tpl = approved_templates().get(step.wa_template_name)
    except Exception as e:  # noqa: BLE001
        return f"Could not reach DoubleTick to check templates: {e}"
    if not tpl:
        return f"Template '{step.wa_template_name}' is not approved on DoubleTick yet"
    if tpl["variables"] != len(step.wa_params or []):
        return (f"Template '{tpl['name']}' needs {tpl['variables']} value(s) but the step fills "
                f"{len(step.wa_params or [])}")
    if tpl["header"] in ("DOCUMENT", "IMAGE", "VIDEO"):
        if not step.attachment_path or not Path(step.attachment_path).is_file():
            return f"Template '{tpl['name']}' has a {tpl['header'].lower()} header: attach the file to this step"
        if not attachment_url(step):
            return "Template has a file header; DoubleTick needs PUBLIC_BASE_URL set so it can fetch the file"
    return None


def send_whatsapp(db: Session, to_e164: str, step: CommStep, ctx: dict[str, str]) -> str:
    s = get_settings()
    tpl = approved_templates().get(step.wa_template_name or "") or {}
    data: dict = {"body": {"placeholders": [ctx.get(p, p) or "-" for p in step.wa_params or []]}}
    if tpl.get("header") in ("DOCUMENT", "IMAGE", "VIDEO"):
        data["header"] = {"type": tpl["header"], "mediaUrl": attachment_url(step)}
        if tpl["header"] == "DOCUMENT":
            data["header"]["filename"] = step.attachment_name or "document.pdf"
    to = "+" + re.sub(r"\D", "", to_e164)
    payload = {"messages": [{"from": s.doubletick_from, "to": to, "content": {
        "templateName": step.wa_template_name, "language": step.wa_language or tpl.get("language") or "en",
        "templateData": data}}]}
    r = httpx.post(f"{s.doubletick_api_url}/whatsapp/message/template", headers=_dt_headers(), json=payload, timeout=30)
    if r.status_code >= 400:
        raise RuntimeError(f"DoubleTick {r.status_code}: {r.text[:300]}")
    msg = (r.json().get("messages") or [{}])[0]
    if msg.get("status") not in ("ENQUEUED", "SENT", "DELIVERED"):
        raise RuntimeError(f"DoubleTick did not accept the message: {msg.get('errorMessage') or msg}")
    return msg.get("messageId", "")


# ------------------------------------------------------------------ enrolment

def recipients(org: Organization) -> dict:
    email = _best(org.contacts, "email")
    phones = [c for c in org.contacts if c.contact_type == "phone" and c.verification_status != "Invalid"]
    mobile = next((c for c in phones if (c.verification_detail or {}).get("phone_kind") == "mobile"), None) or \
        next((c for c in phones if re.fullmatch(r"\+91[6-9]\d{9}", c.normalized_value)), None)
    return {"email": email.normalized_value if email else None, "mobile": mobile.normalized_value if mobile else None,
            "whatsapp_opt_in": org.whatsapp_opt_in_at is not None}


def enroll(db: Session, org: Organization, track: CommTrack, user: User, *, approve: bool = False,
           whatsapp_opt_in_source: str | None = None, bulk: bool = False) -> CommEnrollment:
    if not track.is_active:
        raise EnrollError(f"'{track.name}' is paused")
    reasons = governance.is_suppressed(db, org)
    if reasons:
        raise EnrollError("Do not contact: " + "; ".join(reasons))
    if bulk and not governance.get_setting(db, "outreach").get("bulk_outreach_enabled"):
        raise EnrollError("Bulk outreach is not approved yet (Settings & Compliance)")
    needs_approval = (governance.get_setting(db, "verification").get("require_review_before_outreach")
                      and org.review_status != ReviewStatus.APPROVED)
    if needs_approval and not approve:
        raise EnrollError("Not yet approved in the Verification Queue")
    rcpt = recipients(org)
    opted_in = rcpt["whatsapp_opt_in"] or bool(whatsapp_opt_in_source)
    channels = {s.channel for s in track.steps if s.is_active}
    if not (("email" in channels and rcpt["email"]) or ("whatsapp" in channels and rcpt["mobile"] and opted_in)):
        raise EnrollError("No reachable channel: needs a business email, or a mobile number with WhatsApp opt-in")
    if db.scalar(select(CommEnrollment.id).where(CommEnrollment.organization_id == org.id, CommEnrollment.track_id == track.id,
                                                 CommEnrollment.status == "active")):
        raise EnrollError(f"Already active in '{track.name}'")

    # All checks passed; only now change anything.
    if needs_approval:
        prev = org.review_status
        org.review_status = ReviewStatus.APPROVED
        audit.log(db, "review.approve", user.id, "organization", org.id, {"previous": prev, "via": "send_communication"})
    if whatsapp_opt_in_source and not org.whatsapp_opt_in_at:
        org.whatsapp_opt_in_at, org.whatsapp_opt_in_source = datetime.now(timezone.utc), f"{whatsapp_opt_in_source} (recorded by {user.email})"
        audit.log(db, "comm.whatsapp_opt_in", user.id, "organization", org.id, {"source": whatsapp_opt_in_source})
    now = datetime.now(timezone.utc)
    due = now if (track.kind == "sequence" or track.send_on_enroll) else next_occurrence(track, now)
    enr = CommEnrollment(organization_id=org.id, track_id=track.id, enrolled_by_id=user.id, enrolled_at=now, next_due_at=due)
    db.add(enr)
    db.add(SalesActivity(organization_id=org.id, user_id=user.id, activity_type="note", note=f"Enrolled in communication: {track.name}"))
    audit.log(db, "comm.enroll", user.id, "organization", org.id, {"track": track.key})
    db.flush()
    return enr


def stop(db: Session, enr: CommEnrollment, reason: str, user_id: int | None) -> None:
    if enr.status == "active":
        enr.status, enr.stopped_reason, enr.next_due_at = "stopped", reason, None
        audit.log(db, "comm.stop", user_id, "enrollment", enr.id, {"reason": reason})


# ------------------------------------------------------------------ scheduling

def _at_send_hour(track: CommTrack, d: date) -> datetime:
    return datetime(d.year, d.month, d.day, track.send_hour, 0, tzinfo=IST).astimezone(timezone.utc)


def step_due(track: CommTrack, step: CommStep, enrolled_at: datetime) -> datetime:
    if step.delay_days == 0:
        return enrolled_at
    return _at_send_hour(track, (enrolled_at.astimezone(IST) + timedelta(days=step.delay_days)).date())


def next_occurrence(track: CommTrack, after: datetime) -> datetime:
    local = after.astimezone(IST)
    d = local.date()
    for _ in range(400):
        d += timedelta(days=1) if _ else timedelta(0)
        ok = (track.recurrence == "daily" or (track.recurrence == "weekly" and d.weekday() == (track.recurrence_day or 0))
              or (track.recurrence == "monthly" and d.day == min(track.recurrence_day or 1, 28)))
        when = _at_send_hour(track, d)
        if ok and when > after:
            return when
    raise ValueError("Could not compute next occurrence")


def _send_step(db: Session, enr: CommEnrollment, step: CommStep, org: Organization, now: datetime) -> str:
    """Returns sent | failed | skipped | hold (hold = retry later without advancing)."""
    s = get_settings()
    st = channel_status()
    rcpt = recipients(org)
    # Signed by the assigned RM, else by whoever added the distributor to this communication.
    ctx = context(org, org.assigned_rm or (db.get(User, enr.enrolled_by_id) if enr.enrolled_by_id else None))
    subject = render(step.subject, ctx) if step.channel == "email" else (step.wa_template_name or "")

    def record(status: str, detail: str | None = None, recipient: str | None = None, pid: str | None = None) -> str:
        db.add(CommMessage(enrollment_id=enr.id, organization_id=org.id, track_id=enr.track_id, step_id=step.id, channel=step.channel,
                           recipient=recipient, subject=subject, status=status, detail=detail, provider_message_id=pid))
        if status == "sent":
            enr.last_sent_at = org.last_contacted_at = now
            db.add(SalesActivity(organization_id=org.id, activity_type=step.channel,
                                 note=f"{enr.track.name}: {subject} (sent to {recipient})"))
            if org.pipeline_status in (PipelineStatus.NEW, PipelineStatus.READY, PipelineStatus.VERIFICATION_PENDING):
                db.add(SalesActivity(organization_id=org.id, activity_type="status_change", from_status=org.pipeline_status,
                                     to_status=PipelineStatus.CONTACTED, note=f"First message sent via {enr.track.name}"))
                org.pipeline_status = PipelineStatus.CONTACTED
        return status

    if step.channel == "email":
        if not st["email"]:
            enr.waiting_reason = "Email is not set up yet (Zoho or SMTP settings in backend/.env)"
            return "hold"
        if _sent_today(db, "email") >= s.email_daily_limit:
            enr.waiting_reason = f"Daily email limit ({s.email_daily_limit}) reached; continues tomorrow"
            return "hold"
        if not rcpt["email"]:
            return record("skipped", "No usable business email on file")
        attachment = (step.attachment_path, step.attachment_name or Path(step.attachment_path).name) \
            if step.attachment_path and Path(step.attachment_path).is_file() else None
        try:
            pid = send_email(rcpt["email"], subject, render(step.body, ctx), attachment, reply_to=ctx.get("rm_email") or None)
            return record("sent", None, rcpt["email"], pid)
        except Exception as e:  # noqa: BLE001
            log.warning("Email to %s failed: %s", rcpt["email"], e)
            return record("failed", str(e)[:500], rcpt["email"])

    if not st["whatsapp"]:
        return record("skipped", "WhatsApp (DoubleTick) is not set up: DOUBLETICK_API_KEY missing")
    if not rcpt["whatsapp_opt_in"]:
        return record("skipped", "No WhatsApp opt-in recorded for this distributor")
    if not rcpt["mobile"]:
        return record("skipped", "No mobile number on file")
    problem = whatsapp_problem(step)
    if problem:
        return record("skipped", problem)
    if _sent_today(db, "whatsapp") >= s.whatsapp_daily_limit:
        enr.waiting_reason = f"Daily WhatsApp limit ({s.whatsapp_daily_limit}) reached; continues tomorrow"
        return "hold"
    try:
        return record("sent", None, rcpt["mobile"], send_whatsapp(db, rcpt["mobile"], step, ctx))
    except Exception as e:  # noqa: BLE001
        log.warning("WhatsApp to %s failed: %s", rcpt["mobile"], e)
        return record("failed", str(e)[:500], rcpt["mobile"])


def process_due(db: Session, now: datetime | None = None, limit: int = 100) -> dict:
    now = now or datetime.now(timezone.utc)
    counts = {"processed": 0, "sent": 0, "failed": 0, "skipped": 0, "held": 0, "stopped": 0, "completed": 0}
    due = db.scalars(select(CommEnrollment).where(CommEnrollment.status == "active", CommEnrollment.next_due_at <= now)
                     .order_by(CommEnrollment.next_due_at).limit(limit)).all()
    for enr in due:
        counts["processed"] += 1
        org, track = enr.organization, enr.track
        reasons = governance.is_suppressed(db, org)
        if reasons or org.merged_into_id:
            stop(db, enr, "Suppressed: " + "; ".join(reasons) if reasons else "Prospect merged into another record", None)
            counts["stopped"] += 1
            continue
        if not track.is_active:
            enr.next_due_at, enr.waiting_reason = now + timedelta(hours=1), "Track is paused"
            continue
        steps = [s for s in track.steps if s.is_active]
        held = False
        enrolled_at = _aware(enr.enrolled_at)
        if track.kind == "sequence":
            while enr.step_index < len(steps) and step_due(track, steps[enr.step_index], enrolled_at) <= now:
                result = _send_step(db, enr, steps[enr.step_index], org, now)
                if result == "hold":
                    held = True
                    break
                counts[result] += 1
                enr.step_index += 1
            if held:
                enr.next_due_at = now + timedelta(minutes=30)
                counts["held"] += 1
            elif enr.step_index >= len(steps):
                enr.status, enr.next_due_at, enr.waiting_reason = "completed", None, None
                counts["completed"] += 1
            else:
                enr.next_due_at, enr.waiting_reason = step_due(track, steps[enr.step_index], enrolled_at), None
        else:
            # Recurring: send every step of this cycle; step_index counts how many went out this cycle (resume after a hold).
            for step in steps[enr.step_index:]:
                result = _send_step(db, enr, step, org, now)
                if result == "hold":
                    held = True
                    break
                counts[result] += 1
                enr.step_index += 1
            if held:
                enr.next_due_at = now + timedelta(minutes=30)
                counts["held"] += 1
            else:
                enr.step_index, enr.waiting_reason = 0, None
                enr.next_due_at = next_occurrence(track, now)
        db.flush()
    return counts


def last_received(db: Session, track_id: int, org_ids: list[int]) -> dict[int, dict]:
    """Most recent message from this track actually delivered to each prospect (sent only, not skipped/failed)."""
    out: dict[int, dict] = {}
    for i in range(0, len(org_ids), 5000):
        chunk = org_ids[i:i + 5000]
        latest = (select(CommMessage.organization_id, func.max(CommMessage.id).label("mid"))
                  .where(CommMessage.track_id == track_id, CommMessage.status == "sent", CommMessage.organization_id.in_(chunk))
                  .group_by(CommMessage.organization_id).subquery())
        for m in db.scalars(select(CommMessage).join(latest, CommMessage.id == latest.c.mid)):
            out[m.organization_id] = {"at": _aware(m.created_at), "channel": m.channel, "subject": m.subject, "recipient": m.recipient}
    return out


def send_cycle_now(db: Session, track: CommTrack, user_id: int) -> int:
    """For recurring tracks: make every active enrolment due now (e.g. the new factsheet was just uploaded)."""
    n = 0
    for enr in db.scalars(select(CommEnrollment).where(CommEnrollment.track_id == track.id, CommEnrollment.status == "active")):
        enr.next_due_at, enr.step_index = datetime.now(timezone.utc), 0
        n += 1
    audit.log(db, "comm.send_now", user_id, "track", track.id, {"enrollments": n})
    return n
