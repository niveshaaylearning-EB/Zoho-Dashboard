"""Email distributor: one predefined email (subject, body, attachment) sent to one or many distributors.

Each send can change the text and the attachment first; only the greeting details ({{contact_name}},
{{company}}, ...) change per distributor. It goes out from the sender's own Microsoft 365 mailbox
(DIRECT_EMAIL_FROM, else the bootstrap admin; see ms_mailbox), so every email is in their Sent Items and
replies come back to them. The same rules as every other outreach apply: the do-not-contact list, review
before outreach, bulk-outreach approval, the daily email limit, and the regulatory footer and unsubscribe
line on every message.

A send is queued (one 'queued' delivery-log row per distributor) and a single background sender works
through the queue at DIRECT_EMAIL_PER_MINUTE, under Exchange's limit of about 30 a minute per mailbox.
Each row is marked 'sending' and committed before Microsoft is called, so nothing can go out twice.
"""

import logging
import mimetypes
import threading
import time
import uuid
from datetime import datetime, timezone

from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from ..config import get_settings
from ..enums import ReviewStatus
from ..models import CommMessage, Organization, SalesActivity, User
from . import audit, filestore, governance, ms_mailbox
from . import communications as comm

log = logging.getLogger(__name__)

TEMPLATES_KEY = "email_templates"  # not in governance.DEFAULT_SETTINGS: only the template endpoints change it
MAX_RECIPIENTS = 250  # the largest page of the prospect list
MAX_ATTACHMENT = 15 * 1024 * 1024
DETAIL_PREFIX = "Email distributor"
STARTER_TEMPLATE = {
    "name": "Partnership introduction",
    "subject": "Partnering with Niveshaay — research-backed portfolios for your clients",
    "body": ("Dear {{contact_name}},\n\nI am {{sender_name}} from Niveshaay Investment Advisors. We work with mutual fund "
             "distributors who want to offer their clients research-backed equity portfolios alongside their existing "
             "mutual fund advice.\n\nWould you be open to a 20-minute call this week to see whether this fits your practice?\n\n"
             "Regards,\n{{sender_name}}\nNiveshaay Investment Advisors"),
}


class SendRefused(ValueError):
    pass


class TemplateError(ValueError):
    pass


# ------------------------------------------------------------------ the email templates

def _stored(db: Session) -> dict:
    """{"items": [...], "next_id": n}; before the first change, one starter template."""
    value = governance.get_setting(db, TEMPLATES_KEY)
    if "items" not in value:
        return {"items": [{"id": 1, **STARTER_TEMPLATE, "attachment_path": None, "attachment_name": None, "updated_at": None}],
                "next_id": 2}
    return {"items": [dict(t) for t in value["items"]], "next_id": int(value.get("next_id", 1))}


def _write(db: Session, data: dict, user_id: int) -> None:
    governance.put_setting(db, TEMPLATES_KEY, data, user_id)


def templates(db: Session) -> list[dict]:
    return sorted(_stored(db)["items"], key=lambda t: t["name"].lower())


def get_template(db: Session, template_id: int) -> dict | None:
    return next((t for t in _stored(db)["items"] if t["id"] == template_id), None)


def _clean(data: dict, name: str | None, subject: str | None, body: str | None, skip_id: int | None) -> dict:
    out = {}
    if name is not None:
        name = " ".join(name.split())
        if not name:
            raise TemplateError("Give the template a name")
        if any(t["name"].lower() == name.lower() and t["id"] != skip_id for t in data["items"]):
            raise TemplateError(f"A template named '{name}' already exists")
        out["name"] = name[:120]
    if subject is not None:
        if not subject.strip():
            raise TemplateError("The template needs a subject")
        out["subject"] = subject.strip()[:300]
    if body is not None:
        if not body.strip():
            raise TemplateError("The template needs a message")
        out["body"] = body[:20000]
    return out


def create_template(db: Session, user_id: int, *, name: str, subject: str, body: str) -> dict:
    data = _stored(db)
    t = {"id": data["next_id"], **_clean(data, name, subject, body, None), "attachment_path": None, "attachment_name": None,
         "updated_at": datetime.now(timezone.utc).isoformat()}
    data["items"].append(t)
    data["next_id"] += 1
    _write(db, data, user_id)
    return t


def update_template(db: Session, user_id: int, template_id: int, *, name: str | None = None, subject: str | None = None,
                    body: str | None = None, attachment: tuple[str, bytes] | None = None, remove_attachment: bool = False) -> dict:
    data = _stored(db)
    t = next((x for x in data["items"] if x["id"] == template_id), None)
    if t is None:
        raise TemplateError("Template not found")
    t.update(_clean(data, name, subject, body, template_id))
    if remove_attachment:
        t["attachment_path"] = t["attachment_name"] = None
    elif attachment:
        t["attachment_path"], t["attachment_name"] = store_attachment(db, *attachment), attachment[0]
    t["updated_at"] = datetime.now(timezone.utc).isoformat()
    _write(db, data, user_id)
    return t


def delete_template(db: Session, user_id: int, template_id: int) -> None:
    data = _stored(db)
    if not any(t["id"] == template_id for t in data["items"]):
        raise TemplateError("Template not found")
    data["items"] = [t for t in data["items"] if t["id"] != template_id]
    _write(db, data, user_id)


def template_attachment(db: Session, t: dict) -> tuple[str, bytes] | None:
    if not t.get("attachment_path"):
        return None
    f = filestore.get(db, t["attachment_path"])
    if not f:
        raise TemplateError(f"The attachment of '{t['name']}' is missing; attach the file again")
    return t["attachment_name"] or f.name, f.content


def store_attachment(db: Session, name: str, content: bytes) -> str:
    return filestore.put(db, f"comm_attachments/direct_{datetime.now(timezone.utc):%Y%m%d%H%M%S%f}_{name}", content, name)


# ------------------------------------------------------------------ who, to whom, what

def sender(db: Session) -> tuple[str | None, str, User | None]:
    """(address, display name, that user if they have an account)."""
    s = get_settings()
    address = (s.direct_email_from or s.bootstrap_admin_email or "").strip().lower() or None
    user = db.scalar(select(User).where(func.lower(User.email) == address)) if address else None
    name = (s.direct_email_from_name or (user.full_name if user and user.full_name else None) or s.email_from_name).strip()
    return address, name, user


def needs_approval(db: Session, org: Organization) -> bool:
    return bool(governance.get_setting(db, "verification").get("require_review_before_outreach")
                and org.review_status != ReviewStatus.APPROVED)


def problem(db: Session, org: Organization, approve: bool) -> str | None:
    """Why this distributor can't be emailed now (None = fine)."""
    if not comm.recipients(org)["email"]:
        return "No email address"
    reasons = governance.is_suppressed(db, org)
    if reasons:
        return "Do not contact: " + "; ".join(reasons)
    if needs_approval(db, org) and not approve:
        return "Not yet approved in the Verification Queue"
    return None


def personalise(org: Organization, from_name: str, from_user: User | None, subject: str, body: str) -> tuple[str, str]:
    ctx = comm.context(org, from_user)
    ctx["sender_name"] = ctx["rm_name"] = from_name
    return comm.render(subject, ctx).strip(), comm.render(body, ctx)


def email_html(to: str, body: str) -> str:
    """The message as sent: the text, then the regulatory footer and the unsubscribe line (as every email)."""
    s = get_settings()
    unsubscribe_url = (f"{s.public_base_url.rstrip('/')}/api/public/unsubscribe?e={to}&t={comm.unsubscribe_token(to)}"
                       if s.public_base_url else None)
    return comm._email_html(body, s.comm_footer, unsubscribe_url)


def recipients_preview(db: Session, orgs: list[Organization]) -> list[dict]:
    out = []
    for org in orgs:
        ctx = comm.context(org, None)
        out.append({"id": org.id, "name": org.name, "contact_name": ctx["contact_name"], "email": comm.recipients(org)["email"],
                    "needs_approval": needs_approval(db, org), "problem": problem(db, org, approve=True)})
    return out


def _counted_today(db: Session) -> int:
    """Emails sent today, plus those still waiting in the queue (they will go out today)."""
    queued = db.scalar(select(func.count()).select_from(CommMessage).where(
        CommMessage.channel == "email", CommMessage.status == "queued")) or 0
    return comm._sent_today(db, "email") + queued


def _mime(name: str) -> str:
    return mimetypes.guess_type(name)[0] or "application/octet-stream"


# ------------------------------------------------------------------ test and queue

def send_test(db: Session, org: Organization, user: User, *, subject: str, body: str, attachment: tuple[str, bytes] | None) -> str:
    """The first distributor's version, to the signed-in user only (from the sender's mailbox)."""
    address, name, from_user = sender(db)
    if not address:
        raise SendRefused("No sender address is set (DIRECT_EMAIL_FROM)")
    subj, text = personalise(org, name, from_user, subject, body)
    try:
        ms_mailbox.Mailbox(db, address).send(user.email, f"[Test] {subj}", email_html(user.email, text),
                                             (attachment[0], _mime(attachment[0]), attachment[1]) if attachment else None)
    except ms_mailbox.MailboxError as e:
        raise SendRefused(str(e))
    audit.log(db, "comm.direct_email_test", user.id, "organization", org.id, {"to": user.email})
    db.commit()
    return user.email


_batches: dict[str, dict] = {}  # batch id -> {total, attachment, by, sent, failed, results, done}
_queue_lock = threading.Lock()
_worker: threading.Thread | None = None


def queue(db: Session, orgs: list[Organization], user: User, *, subject: str, body: str,
          attachment: tuple[str, bytes] | None, approve: bool, session_factory) -> dict:
    """Checks every distributor, queues one personalised email for each that may be emailed, and starts
    the background sender. Returns the batch id and the ones skipped (with the reason)."""
    s = get_settings()
    address, name, from_user = sender(db)
    if not address:
        raise SendRefused("No sender address is set (DIRECT_EMAIL_FROM)")
    if not ms_mailbox.status(db, address)["connected"]:
        raise SendRefused(f"Connect the {address} mailbox first")
    if not subject.strip() or not body.strip():
        raise SendRefused("The email needs a subject and a message")
    if len(orgs) > 1 and not governance.get_setting(db, "outreach").get("bulk_outreach_enabled"):
        raise SendRefused("Bulk outreach is not approved yet (Settings & Compliance)")

    batch_id = uuid.uuid4().hex
    tag = f"{DETAIL_PREFIX} [{batch_id}], from {address}, by {user.email}"
    queued, skipped, room = [], [], s.email_daily_limit - _counted_today(db)
    for org in orgs:
        reason = problem(db, org, approve)
        if not reason and len(queued) >= room:
            reason = f"Daily email limit reached ({s.email_daily_limit})"
        if reason:
            skipped.append({"id": org.id, "name": org.name, "status": "skipped", "detail": reason})
            continue
        if needs_approval(db, org):
            prev = org.review_status
            org.review_status = ReviewStatus.APPROVED
            audit.log(db, "review.approve", user.id, "organization", org.id, {"previous": prev, "via": "email_distributor"})
        to = comm.recipients(org)["email"]
        subj, text = personalise(org, name, from_user, subject, body)
        msg = CommMessage(organization_id=org.id, channel="email", recipient=to, subject=subj, status="queued", detail=tag)
        db.add(msg)
        db.flush()
        queued.append({"message_id": msg.id, "text": text})
    if queued:
        audit.log(db, "comm.direct_email", user.id, "batch", batch_id,
                  {"queued": len(queued), "skipped": len(skipped), "subject": subject[:200],
                   "attachment": attachment[0] if attachment else None})
    db.commit()
    if queued:
        with _queue_lock:
            _batches[batch_id] = {"total": len(queued), "sent": 0, "failed": 0, "results": [], "done": False,
                                  "items": queued, "attachment": attachment, "by": user.id, "sender": address}
        _ensure_worker(session_factory)
    return {"batch_id": batch_id if queued else None, "queued": len(queued), "skipped": len(skipped), "results": skipped}


def batch_status(batch_id: str) -> dict | None:
    with _queue_lock:
        b = _batches.get(batch_id)
        if not b:
            return None
        return {"total": b["total"], "sent": b["sent"], "failed": b["failed"], "done": b["done"], "results": list(b["results"])}


def _ensure_worker(session_factory) -> None:
    global _worker
    with _queue_lock:
        if _worker and _worker.is_alive():
            return
        _worker = threading.Thread(target=_work, args=(session_factory,), daemon=True, name="direct-email-sender")
        _worker.start()


def _next_batch() -> tuple[str, dict] | None:
    with _queue_lock:
        for bid, b in _batches.items():
            if not b["done"]:
                return bid, b
        return None


def _work(session_factory) -> None:
    gap = 60 / max(1, get_settings().direct_email_per_minute)
    last = 0.0
    while True:
        nxt = _next_batch()
        if not nxt:
            return
        bid, b = nxt
        with session_factory() as db:
            try:
                mailbox = ms_mailbox.Mailbox(db, b["sender"])
            except ms_mailbox.MailboxError as e:
                mailbox, stop_reason = None, str(e)
            att = b["attachment"]
            att = (att[0], _mime(att[0]), att[1]) if att else None
            for item in b["items"]:
                msg = db.get(CommMessage, item["message_id"])
                if not msg or msg.status != "queued":
                    continue
                if mailbox is None:
                    _finish(db, b, msg, "failed", f"Not sent: {stop_reason}")
                    continue
                time.sleep(max(0.0, last + gap - time.monotonic()))
                last = time.monotonic()
                msg.status = "sending"
                db.commit()
                try:
                    msg.provider_message_id = mailbox.send(msg.recipient, msg.subject, email_html(msg.recipient, item["text"]), att)
                    db.add(SalesActivity(organization_id=msg.organization_id, user_id=b["by"], activity_type="note",
                                         note=f"Email sent to {msg.recipient}: {msg.subject}" + (f" (attachment: {att[0]})" if att else "")))
                    _finish(db, b, msg, "sent", None)
                except Exception as e:  # noqa: BLE001 - reported per distributor
                    log.warning("Email distributor to %s failed: %s", msg.recipient, e)
                    _finish(db, b, msg, "failed", str(e)[:300])
                    if isinstance(e, ms_mailbox.MailboxError) and "connect the mailbox again" in str(e):
                        mailbox, stop_reason = None, str(e)
        with _queue_lock:
            b["done"] = True
            b["items"], b["attachment"] = [], None  # free the attachment once the batch is over


def _finish(db: Session, b: dict, msg: CommMessage, status: str, error: str | None) -> None:
    msg.status = status
    if error:
        msg.detail = f"{msg.detail}: {error}"
    db.commit()
    name = db.scalar(select(Organization.name).where(Organization.id == msg.organization_id))
    with _queue_lock:
        b["sent" if status == "sent" else "failed"] += 1
        b["results"].append({"id": msg.organization_id, "name": name, "status": status, "detail": error or msg.recipient})


def settle_leftovers(db: Session) -> int:
    """At start-up: emails still queued were lost with the previous run of the server; say so in the log."""
    n = db.execute(update(CommMessage).where(CommMessage.status == "queued", CommMessage.detail.like(f"{DETAIL_PREFIX}%"))
                   .values(status="failed", detail=CommMessage.detail + ": not sent (the server restarted first); send again"),
                   ).rowcount
    db.commit()
    return n or 0
