"""Email distributor: one predefined email (subject, body, attachment) sent to one or many distributors.

Each send can change the text and the attachment first; only the greeting details ({{contact_name}},
{{company}}, ...) change per distributor. It goes out from the sender's own Microsoft 365 mailbox
(DIRECT_EMAIL_FROM, else the bootstrap admin; see ms_mailbox), so every email is in their Sent Items and
replies come back to them. The same rules as every other outreach apply: the do-not-contact list, review
before outreach, bulk-outreach approval and the daily email limit. Unlike the automated sequences, these
personal emails carry no regulatory footer or unsubscribe line (the sender's choice); a distributor who
asks to stop is marked Do not contact by hand.

A send is queued (one 'queued' delivery-log row per distributor) and a single background sender works
through the queue at DIRECT_EMAIL_PER_MINUTE, under Exchange's limit of about 30 a minute per mailbox.
Each row is marked 'sending' and committed before Microsoft is called, so nothing can go out twice.
"""

import html
import logging
import mimetypes
import re
import threading
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path

from sqlalchemy import exists, func, select, update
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
    "subject": "Strategic association with Niveshaay: research-backed equity portfolios for your clients",
    "body": """Dear {{first_name}},

Greetings from Niveshaay Investment Advisors Pvt. Ltd.

What if you could expand your equity investment offerings without having to build an in-house equity research team?

We would like to explore a strategic association with your organisation to bring Niveshaay's research-driven equity portfolios to your clients.

**Who We Are**

Niveshaay is a SEBI-registered Research Analyst firm focused on identifying long-term investment opportunities through fundamental research, sectoral analysis and portfolio construction.

We offer a range of research-backed equity baskets designed around different investment themes and market opportunities.

**What We Bring to the Partnership**

Through our association, you can explore:

- **Diversified Equity Strategies:** Access to multiple equity baskets catering to different investment themes and market opportunities.
- **Research-Driven Approach:** Investment ideas backed by fundamental research and detailed analysis.
- **Portfolio Management Support:** Periodic portfolio reviews, rebalancing updates and ongoing research communication.
- **Multiple Investment Themes:** Exposure to opportunities across emerging sectors, businesses and market capitalisations.
- **Partner-Centric Association:** An opportunity to strengthen your existing equity product offerings with research-backed solutions.

**Our Equity Basket Offerings**

Our portfolio range includes:

- Mid & Small Cap Focused Portfolio – Fundamental
- Green Energy Theme
- Trends Trilogy – Fundamental
- TechStack Theme
- Consumer Trends Portfolio
- Make in India Theme

Each strategy is designed around a distinct investment philosophy and research framework.

**Why Explore This Association?**

Your existing client relationships are valuable. We believe that partnering with a specialised equity research firm can help you broaden the investment solutions you offer while allowing you to focus on client acquisition and relationship management.

We would love to understand your current business model and explore how Niveshaay's research capabilities and equity basket offerings could complement your distribution business, subject to applicable SEBI regulations.

**Let's Connect!**

We would be happy to arrange a brief introductory discussion and walk you through our research approach, portfolio offerings and potential partnership structure.

Would you be available for a 15–20 minute discussion sometime this week?

Please find our Company Profile attached for your reference.

Looking forward to exploring a mutually beneficial association.""",
}

SIGNATURE_KEY = "email_signature"  # not in governance.DEFAULT_SETTINGS either
DEFAULT_SIGNATURE = "Thanks & Regards,\n\n{{logo}}\n\n**{{sender_name}}** | www.niveshaay.com\n| {{mobile}} |"
MOBILE_RE = re.compile(r"^\+?[0-9][0-9 \-]{6,18}[0-9]$")
BUILTIN_LOGO = Path(__file__).resolve().parent.parent / "assets" / "signature-logo.png"
LOGO_CID = "niveshaay-signature-logo"
MAX_LOGO = 1024 * 1024
LOGO_TYPES = {"image/png", "image/jpeg", "image/gif"}
BULLET = re.compile(r"^\s*[-•]\s+")
HONORIFICS = {"mr", "mrs", "ms", "miss", "dr", "shri", "smt", "sri", "ca", "cs", "prof", "adv", "er"}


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


# ------------------------------------------------------------------ the signature

def signature(db: Session) -> dict:
    """{"text", "logo_name", "custom_logo"}: added under every email unless the sender leaves it off.
    Outlook does not add its own signature to mail sent this way, so it lives here."""
    value = governance.get_setting(db, SIGNATURE_KEY)
    return {"text": value.get("text", DEFAULT_SIGNATURE), "mobile": value.get("mobile") or "", "logo_path": value.get("logo_path"),
            "logo_name": value.get("logo_name") if value.get("logo_path") else "Niveshaay logo (built in)",
            "custom_logo": bool(value.get("logo_path"))}


def _write_signature(db: Session, user_id: int, **changes) -> dict:
    value = dict(governance.get_setting(db, SIGNATURE_KEY))
    value.update(changes)
    governance.put_setting(db, SIGNATURE_KEY, value, user_id)
    return signature(db)


def set_signature_text(db: Session, user_id: int, text: str, mobile: str | None = None) -> dict:
    changes = {"text": text.strip()[:2000]}
    if mobile is not None:
        mobile = " ".join(mobile.split())
        if mobile and not MOBILE_RE.match(mobile):
            raise TemplateError("Enter the mobile number as digits, e.g. +91-98765 43210")
        changes["mobile"] = mobile
    return _write_signature(db, user_id, **changes)


def signature_text(db: Session, from_name: str) -> str:
    """The signature as sent: the sender's name and mobile filled in. Without a mobile number the lines
    that show it are left out; with one but no {{mobile}} in the text, it goes on a line at the end."""
    sig = signature(db)
    text = sig["text"]
    if sig["mobile"] and "{{mobile}}" not in text.replace(" ", ""):
        text += "\n| {{mobile}} |"
    if not sig["mobile"]:
        text = "\n".join(ln for ln in text.split("\n") if not re.search(r"\{\{\s*mobile\s*\}\}", ln))
    return comm.render(text, {"sender_name": from_name, "mobile": sig["mobile"]})


def set_signature_logo(db: Session, user_id: int, name: str, content: bytes) -> dict:
    mime = _mime(name)
    if mime not in LOGO_TYPES:
        raise TemplateError("The logo must be a PNG, JPG or GIF image")
    if len(content) > MAX_LOGO:
        raise TemplateError("The logo must be under 1 MB")
    path = filestore.put(db, f"comm_attachments/signature_{datetime.now(timezone.utc):%Y%m%d%H%M%S%f}_{name}", content, name)
    return _write_signature(db, user_id, logo_path=path, logo_name=name)


def reset_signature_logo(db: Session, user_id: int) -> dict:
    return _write_signature(db, user_id, logo_path=None, logo_name=None)


def signature_logo(db: Session) -> tuple[str, str, bytes]:
    """(file name, mime type, bytes): the uploaded logo, else the built-in Niveshaay logo."""
    sig = signature(db)
    f = filestore.get(db, sig["logo_path"]) if sig["logo_path"] else None
    if f:
        return sig["logo_name"], _mime(sig["logo_name"]), f.content
    return "niveshaay-logo.png", "image/png", BUILTIN_LOGO.read_bytes()


def _inline(text: str) -> str:
    """One line: escaped, with **bold** and web addresses made into links."""
    out = html.escape(text)
    out = re.sub(r"\*\*(.+?)\*\*", r"<b>\1</b>", out)
    return re.sub(r"(?<![\w/@.])((?:https?://|www\.)[\w.-]+\.[a-z]{2,}(?:/[^\s<]*)?)",
                  lambda m: f"<a href='{m.group(1) if m.group(1).startswith('http') else 'https://' + m.group(1)}'>{m.group(1)}</a>",
                  out)


def text_html(text: str, logo: bool = False) -> str:
    """Plain text to email HTML: blank lines split paragraphs, lines starting with '- ' or '• ' become a
    bullet list, **text** is bold. In a signature a line {{logo}} becomes the logo picture."""
    parts = []
    for block in re.split(r"\n\s*\n", text.replace("\r\n", "\n").strip()):
        lines = block.split("\n")
        if logo and block.strip() == "{{logo}}":
            parts.append(f"<p style='margin:0 0 12px'><img src='cid:{LOGO_CID}' alt='Niveshaay' width='180' "
                         f"style='display:block;width:180px;height:auto;border:0'></p>")
        elif all(BULLET.match(ln) for ln in lines):
            items = "".join(f"<li style='margin:0 0 6px'>{_inline(BULLET.sub('', ln))}</li>" for ln in lines)
            parts.append(f"<ul style='margin:0 0 12px;padding-left:22px'>{items}</ul>")
        else:
            parts.append(f"<p style='margin:0 0 12px'>{'<br>'.join(_inline(ln) for ln in lines)}</p>")
    return "".join(parts)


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
    ctx["first_name"] = first_name(org)
    return comm.render(subject, ctx).strip(), comm.render(body, ctx)


def first_name(org: Organization) -> str:
    """'Dear ...': the contact person's first name; for an individual distributor (registered in their own
    name, e.g. "Sunil Tanted" or "T R Govindakrishnan") their first name; for a firm, 'Sir/Madam'.
    Titles (Mr., Dr.) and initials are skipped."""
    person = next((c for c in org.contacts if c.contact_type == "person" and c.person_name), None)
    if person:
        name = person.person_name
    elif _looks_like_person(org.name):
        name = org.name
    else:
        return "Sir/Madam"
    words = [w.strip(".,") for w in name.replace(".", ". ").split()]
    words = [w for w in words if w and w.lower() not in HONORIFICS and len(w) > 1]
    if not words:
        return "Sir/Madam"
    w = words[0]
    return w.title() if w.isupper() or w.islower() else w


# Words that mark a firm, beyond the registry's own list (normalization.COMPANY_MARKERS).
FIRM_WORDS = re.compile(
    r"\b(broking|brokers?|stock|stocks|shares?|fund|funds|fincorp|fintech|money|insurance|trust|hub|point|desk|mutual|"
    r"consultancy|consulting|agency|agencies|house|cent(?:er|re)|india|indian|trading|traders|distributors?|distribution|"
    r"planners?|planning|academy|bank|banking|co|inc|firm|office|global|holdings?|wealthcare|markets?|"
    r"invest\w*|advis\w*|associat\w*|consult\w*|corp\w*|technolog\w*|systems?|world|club|society|foundation|huf|"
    r"bros|brothers|sons|and|of|the|nidhi|credit|leasing|portfolio|equity|equities|capitals?|financials?|finvest|"
    r"securities|services?|solutions?|ventures?|enterprises?|partners?|management|associates?|group|asset|assets|"
    r"fin\w*|\w+fin|\w*serve|capital\w*|grow\w*|well|wealth\w*|projects?|mindframe|yog|artha|arthika|my|own|plutus|"
    r"vest\w*|\w+vest|money\w*|prosper\w*|growth|future|smart|first|prime|gold|golden|sure|safe|nivesh\w*|"
    r"labs?|works|studio|media|realty|estates?|properties|infra\w*|industries|exports?|imports?)\b|[&@/\d]",
    re.I)


def _looks_like_person(name: str | None) -> bool:
    from .normalization import COMPANY_MARKERS
    name = (name or "").strip()
    words = name.replace(".", " ").split()
    if not 2 <= len(words) <= 5 or COMPANY_MARKERS.search(name) or FIRM_WORDS.search(name):
        return False
    return all(w.isalpha() for w in words) and any(len(w) > 2 for w in words)


def email_html(db: Session, to: str, body: str, from_name: str, with_signature: bool = True) -> tuple[str, list]:
    """The message as sent, and its inline pictures [(content id, name, mime, bytes)]: the text, then the
    signature. No regulatory footer or unsubscribe line: these read as a personal email from the sender."""
    sig_html, inline = "", []
    if with_signature:
        text = signature_text(db, from_name)
        sig_html = f"<div style='margin-top:20px'>{text_html(text, logo=True)}</div>"
        if "cid:" + LOGO_CID in sig_html:
            inline.append((LOGO_CID, *signature_logo(db)))
    page = (f"<div style='font-family:Arial,sans-serif;font-size:14px;color:#222;line-height:1.5'>{text_html(body)}{sig_html}</div>")
    return page, inline


def recipients_preview(db: Session, orgs: list[Organization]) -> list[dict]:
    out = []
    for org in orgs:
        ctx = comm.context(org, None)
        out.append({"id": org.id, "name": org.name, "contact_name": ctx["contact_name"], "first_name": first_name(org),
                    "city": ctx["city"], "arn": ctx["arn"], "email": comm.recipients(org)["email"],
                    "needs_approval": needs_approval(db, org), "problem": problem(db, org, approve=True)})
    return out


def emailed_condition():
    """Prospects already emailed with Email distributor (sent, or on their way). Failed sends don't count."""
    return exists().where(CommMessage.organization_id == Organization.id, CommMessage.channel == "email",
                          CommMessage.detail.like(f"{DETAIL_PREFIX} [%"),
                          CommMessage.status.in_(("sent", "sending", "queued")))


def candidates(db: Session, f, limit: int, rm_id: int | None) -> dict:
    """Distributors to pick for a bulk email: matching the filters, with an email address, not Do not
    contact, and NOT emailed with Email distributor before (those are left out here; they can still be
    emailed one by one from the Prospect Database). Best lead score first."""
    from .prospect_query import _has_contact, build_query, load_options

    f.include_dnc = False
    base = build_query(f).where(_has_contact("email"))
    if rm_id is not None:
        base = base.where(Organization.assigned_rm_id == rm_id)
    count = lambda q: db.scalar(select(func.count()).select_from(q.subquery())) or 0  # noqa: E731
    fresh = base.where(~emailed_condition())
    out, skipped = [], 0
    q = fresh.options(*load_options()).order_by(Organization.lead_score.desc().nulls_last(), Organization.id)
    for org in db.scalars(q.limit(limit + 200)):
        if len(out) >= limit:
            break
        reason = problem(db, org, approve=True)
        if reason:  # e.g. on the do-not-contact list by email or domain
            skipped += 1
            continue
        ctx = comm.context(org, None)
        out.append({"id": org.id, "name": org.name, "city": org.city_name, "contact_name": ctx["contact_name"],
                    "email": comm.recipients(org)["email"], "needs_approval": needs_approval(db, org),
                    "lead_score": org.lead_score})
    return {"available": count(fresh), "already_emailed": count(base.where(emailed_condition())), "items": out}


def _counted_today(db: Session) -> int:
    """Emails sent today, plus those still waiting in the queue (they will go out today)."""
    queued = db.scalar(select(func.count()).select_from(CommMessage).where(
        CommMessage.channel == "email", CommMessage.status == "queued")) or 0
    return comm._sent_today(db, "email") + queued


def _mime(name: str) -> str:
    return mimetypes.guess_type(name)[0] or "application/octet-stream"


# ------------------------------------------------------------------ test and queue

def send_test(db: Session, org: Organization, user: User, *, subject: str, body: str, attachment: tuple[str, bytes] | None,
              with_signature: bool = True) -> str:
    """The first distributor's version, to the signed-in user only (from the sender's mailbox)."""
    address, name, from_user = sender(db)
    if not address:
        raise SendRefused("No sender address is set (DIRECT_EMAIL_FROM)")
    subj, text = personalise(org, name, from_user, subject, body)
    try:
        page, inline = email_html(db, user.email, text, name, with_signature)
        ms_mailbox.Mailbox(db, address).send(user.email, f"[Test] {subj}", page,
                                             (attachment[0], _mime(attachment[0]), attachment[1]) if attachment else None, inline)
    except ms_mailbox.MailboxError as e:
        raise SendRefused(str(e))
    audit.log(db, "comm.direct_email_test", user.id, "organization", org.id, {"to": user.email})
    db.commit()
    return user.email


_batches: dict[str, dict] = {}  # batch id -> {total, attachment, by, sent, failed, results, done}
_queue_lock = threading.Lock()
_worker: threading.Thread | None = None


def queue(db: Session, orgs: list[Organization], user: User, *, subject: str, body: str,
          attachment: tuple[str, bytes] | None, approve: bool, session_factory, with_signature: bool = True,
          template_name: str | None = None) -> dict:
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
    tag = (f"{DETAIL_PREFIX} [{batch_id}], from {address}, by {user.email}; template: {_tag_part(template_name)}; "
           f"attachment: {_tag_part(attachment[0] if attachment else None)}")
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
                                  "items": queued, "attachment": attachment, "by": user.id, "sender": address,
                                  "from_name": name, "signature": with_signature}
        _ensure_worker(session_factory)
    return {"batch_id": batch_id if queued else None, "queued": len(queued), "skipped": len(skipped), "results": skipped}


def _tag_part(value: str | None) -> str:
    """A template or file name as kept in the delivery log (no ':' or ';', which separate the parts)."""
    return re.sub(r"[:;]", " -", " ".join((value or "").split()))[:150] or "none"


# ------------------------------------------------------------------ the record of emails sent

TAG_RE = re.compile(r"^Email distributor \[(?P<batch>\w+)\], from (?P<sender>\S+), by (?P<by>[^\s;:]+)"
                    r"(?:; template: (?P<template>[^;]*); attachment: (?P<attachment>[^:]*))?(?:: (?P<error>.*))?$", re.S)


def utc(when: datetime) -> datetime:
    """SQLite gives times back without a zone; they are UTC."""
    return when if when.tzinfo else when.replace(tzinfo=timezone.utc)


def log_entry(msg: CommMessage, org_name: str | None) -> dict:
    m = TAG_RE.match(msg.detail or "")
    part = (lambda k: m.group(k) if m and m.group(k) and m.group(k) != "none" else None)  # noqa: E731
    return {"id": msg.id, "created_at": utc(msg.created_at).isoformat() if msg.created_at else None,
            "organization_id": msg.organization_id, "organization": org_name, "recipient": msg.recipient,
            "subject": msg.subject, "status": msg.status, "sent_by": part("by"), "from": part("sender"),
            "template": part("template"), "attachment": part("attachment"), "error": part("error"), "batch": part("batch")}


def log_query(*, q: str | None = None, status: str | None = None, date_from=None, date_to=None, rm_id: int | None = None):
    """Every email sent with Email distributor (newest first), with the distributor's name."""
    from datetime import time as dtime, timedelta
    stmt = (select(CommMessage, Organization.name).join(Organization, Organization.id == CommMessage.organization_id)
            .where(CommMessage.channel == "email", CommMessage.detail.like(f"{DETAIL_PREFIX} [%")))
    if q and q.strip():
        like = f"%{q.strip().lower()}%"
        stmt = stmt.where(func.lower(Organization.name).like(like) | func.lower(CommMessage.recipient).like(like)
                          | func.lower(CommMessage.subject).like(like))
    if status == "queued":
        stmt = stmt.where(CommMessage.status.in_(("queued", "sending")))
    elif status:
        stmt = stmt.where(CommMessage.status == status)
    if date_from:
        stmt = stmt.where(CommMessage.created_at >= datetime.combine(date_from, dtime.min, comm.IST).astimezone(timezone.utc))
    if date_to:
        stmt = stmt.where(CommMessage.created_at < datetime.combine(date_to + timedelta(days=1), dtime.min, comm.IST).astimezone(timezone.utc))
    if rm_id is not None:
        stmt = stmt.where(Organization.assigned_rm_id == rm_id)
    return stmt.order_by(CommMessage.created_at.desc(), CommMessage.id.desc())


def log_summary(db: Session, rm_id: int | None = None) -> dict:
    from datetime import time as dtime
    base = select(CommMessage).join(Organization, Organization.id == CommMessage.organization_id).where(
        CommMessage.channel == "email", CommMessage.detail.like(f"{DETAIL_PREFIX} [%"))
    if rm_id is not None:
        base = base.where(Organization.assigned_rm_id == rm_id)
    count = lambda q: db.scalar(select(func.count()).select_from(q.subquery())) or 0  # noqa: E731
    today = datetime.combine(datetime.now(comm.IST).date(), dtime.min, comm.IST).astimezone(timezone.utc)
    sent = base.where(CommMessage.status == "sent")
    return {"sent_today": count(sent.where(CommMessage.created_at >= today)), "sent_total": count(sent),
            "failed_total": count(base.where(CommMessage.status == "failed")),
            "distributors_reached": db.scalar(select(func.count(func.distinct(sent.subquery().c.organization_id)))) or 0}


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
                    page, inline = email_html(db, msg.recipient, item["text"], b["from_name"], b["signature"])
                    msg.provider_message_id = mailbox.send(msg.recipient, msg.subject, page, att, inline)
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
