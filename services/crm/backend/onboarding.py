"""Client onboarding: welcome notifications, the entity-type reply over WhatsApp, and the
documents mail. The same file lives in the AIF dashboard (backend-python/) and in the Prospect
Portal (prospect-portal/backend/); both share the database.

Flow
    1. A lead is onboarded — from the Prospect Portal when its status becomes Subscribed, or by
       an admin on the AIF dashboard's Onboarding page for a direct lead. onboard() sends the
       welcome mail (ZeptoMail) and starts DoubleTick's "onboarding_entity_type" bot, which asks
       the client for their entity type, and records the lead in dash_data.onboarding_leads.
    2. The client answers on WhatsApp. DoubleTick's "Message Received" webhook posts the reply to
       the AIF dashboard (POST /api/webhooks/doubletick/message); handle_incoming_message()
       matches the sender's number to the lead, stores the entity type and sends the documents
       mail for that type. An admin can also set the type by hand on the Onboarding page.

DoubleTick bot trigger (contract from DoubleTick, 2026-10-19):
    POST {DOUBLETICK_ONBOARDING_WEBHOOK_URL}  Authorization: {DOUBLETICK_ONBOARDING_AUTH_KEY}
    {"customerPhone": "919XXXXXXXXX", "customerName": "Client Name"}

Mail wording lives in WELCOME_* and DOCUMENTS_* below; the per-type checklists in ENTITY_TYPES.
"""
import logging
import os
import re
import secrets
import threading
import time
from datetime import datetime
from email.message import EmailMessage
from typing import Optional

import httpx
from sqlmodel import Session, text

import whatsapp_utils
from database import engine
from mailer import Mailer, MailNotConfigured

logger = logging.getLogger(__name__)

SCHEMA = "dash_data"
T_LEADS = f"{SCHEMA}.onboarding_leads"
T_USERS = f"{SCHEMA}.data_users"

_URL_RE = re.compile(r"^https://bothook\.io/v1/public/triggers/webhooks/[0-9a-f-]{36}$", re.I)
_DEDUPE_SECONDS = 10 * 60
_recent: dict = {}
_lock = threading.Lock()
_table_ready = False

# ----------------------------------------------------------------------------- entity types
# key -> label, the words a WhatsApp reply may contain, and the document checklist mailed.
ENTITY_TYPES = {
    "individual": {
        "label": "Individual",
        "keywords": ["individual", "resident individual", "person", "self"],
        "documents": [
            "PAN card",
            "Aadhaar card or passport (identity and address proof)",
            "Recent passport-size photograph",
            "Cancelled cheque or bank statement of the bank account to be registered",
            "KYC / CKYC acknowledgement",
            "FATCA / CRS declaration",
            "Net-worth certificate or income proof as required under SEBI AIF regulations",
            "Nominee details",
        ],
    },
    "huf": {
        "label": "HUF",
        "keywords": ["huf", "hindu undivided"],
        "documents": [
            "PAN card of the HUF",
            "HUF deed or declaration with the list of coparceners",
            "PAN and Aadhaar of the Karta",
            "Recent photograph of the Karta",
            "Cancelled cheque of the HUF bank account",
            "FATCA / CRS declaration",
            "Net-worth certificate of the HUF",
        ],
    },
    "company": {
        "label": "Company",
        "keywords": ["company", "corporate", "pvt", "private limited", "ltd", "limited"],
        "documents": [
            "Certificate of incorporation",
            "PAN card of the company",
            "Memorandum and Articles of Association",
            "Board resolution authorising the investment and the signatories",
            "List of directors and authorised signatories with their PAN and Aadhaar",
            "Shareholding pattern and ultimate beneficial owner (UBO) declaration",
            "Cancelled cheque of the company's bank account",
            "Latest audited financial statements or net-worth certificate",
            "FATCA / CRS declaration",
        ],
    },
    "partnership_llp": {
        "label": "Partnership / LLP",
        "keywords": ["partnership", "llp", "partner", "firm"],
        "documents": [
            "Partnership deed or LLP agreement",
            "Registration certificate of the firm / LLP",
            "PAN card of the firm / LLP",
            "PAN and Aadhaar of all partners",
            "Authority letter or resolution naming the authorised partner",
            "Cancelled cheque of the firm's bank account",
            "Ultimate beneficial owner (UBO) declaration",
            "FATCA / CRS declaration",
            "Net-worth certificate",
        ],
    },
    "trust": {
        "label": "Trust",
        "keywords": ["trust", "trustee"],
        "documents": [
            "Trust deed",
            "Registration certificate of the trust",
            "PAN card of the trust",
            "PAN and Aadhaar of the trustees",
            "Resolution authorising the investment and the signatories",
            "List of beneficiaries / ultimate beneficial owner (UBO) declaration",
            "Cancelled cheque of the trust's bank account",
            "FATCA / CRS declaration",
            "Net-worth certificate",
        ],
    },
    "nri": {
        "label": "NRI",
        "keywords": ["nri", "non resident", "non-resident", "oci", "pio", "overseas"],
        "documents": [
            "Passport with valid visa or residence permit",
            "OCI / PIO card, if applicable",
            "PAN card",
            "Overseas address proof",
            "Indian address proof, if any",
            "Cancelled cheque of the NRE / NRO bank account",
            "FEMA declaration",
            "FATCA / CRS declaration",
            "Recent passport-size photograph",
            "Net-worth certificate",
        ],
    },
}
ENTITY_TYPE_LIST = ", ".join(v["label"] for v in ENTITY_TYPES.values())


def match_entity_type(reply) -> Optional[str]:
    """Entity-type key for a WhatsApp reply, or None when the text is not an entity type."""
    s = re.sub(r"[^a-z0-9 ]+", " ", str(reply or "").lower())
    s = " " + re.sub(r"\s+", " ", s).strip() + " "
    if not s.strip():
        return None
    # exact label first, then keywords; longer keywords first so "non resident" beats "individual"
    for key, spec in ENTITY_TYPES.items():
        if s.strip() == spec["label"].lower().replace(" / ", " "):
            return key
    for key, spec in sorted(ENTITY_TYPES.items(), key=lambda kv: -max(len(k) for k in kv[1]["keywords"])):
        for kw in spec["keywords"]:
            if f" {kw} " in s:
                return key
    return None


# ----------------------------------------------------------------------------- mail wording
# Plain welcome, sent when a lead is confirmed in Niveshaay CRM: no entity-type question, no
# document list. The team sends the documents mail later from the AIF dashboard's Onboarding tab.
WELCOME_PLAIN_SUBJECT = "Welcome to Niveshaay"
WELCOME_PLAIN_TEXT = (
    "Dear {name},\n\n"
    "Welcome to Niveshaay! Thank you for choosing to invest with us in {fund}. We are delighted to have "
    "you on board.\n\n"
    "{rm_line}"
    "Our team will reach out shortly to complete your onboarding and will guide you through each step. "
    "Should you have any questions in the meantime, please reach out to us.\n\n"
    "Warm regards,\nTeam Niveshaay"
)
WELCOME_PLAIN_WA = (
    "Dear {name},\n\n"
    "Welcome to Niveshaay! 🙏 Thank you for choosing to invest with us in {fund}. We are delighted to have you on board.\n\n"
    "{rm_line}"
    "Our team will reach out shortly to complete your onboarding and guide you through each step.\n\n"
    "Warm regards,\nTeam Niveshaay"
)

WELCOME_SUBJECT = "Welcome to {fund}"
WELCOME_TEXT = (
    "Dear {name},\n\n"
    "Welcome to Niveshaay. We are delighted to have you join {fund}.\n\n"
    "To begin your onboarding, please reply to the WhatsApp message from our official number with your "
    "entity type ({entity_types}). Based on that, we will share the list of documents required and the "
    "contribution agreement for your signature.\n\n"
    "{rm_line}"
    "Should you have any questions, please reach out to us.\n\n"
    "Warm regards,\nTeam Niveshaay"
)

DOCUMENTS_SUBJECT = "Onboarding documents for {fund} ({entity_label})"
DOCUMENTS_TEXT = (
    "Dear {name},\n\n"
    "Thank you for confirming your entity type as {entity_label}. To complete your onboarding with {fund}, "
    "kindly share the following documents:\n\n{doc_lines}\n\n"
    "Please reply to this e-mail with the documents, or share them with your relationship manager. "
    "Once we have reviewed them, we will send you the contribution agreement for signature.\n\n"
    "{rm_line}"
    "Should you have any questions, please reach out to us.\n\n"
    "Warm regards,\nTeam Niveshaay"
)

_HTML_SHELL = """<div style="margin:0;padding:0;background-color:#eef0f3;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#eef0f3;padding:32px 12px;font-family:'Segoe UI',Helvetica,Arial,sans-serif;">
    <tr><td align="center">
      <table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background-color:#ffffff;border-radius:12px;overflow:hidden;box-shadow:0 2px 14px rgba(20,33,61,0.08);">
        <tr><td style="background-color:#115732;padding:24px 36px;">
          <p style="margin:0;font-size:18px;font-weight:bold;color:#ffffff;">{title}</p>
          <p style="margin:4px 0 0 0;font-size:13px;color:#a8d5b5;">{fund}</p>
        </td></tr>
        <tr><td style="padding:36px 36px 8px 36px;">
          <p style="margin:0 0 18px 0;font-size:15px;color:#1f2937;line-height:1.6;">Dear <strong>{name}</strong>,</p>
          {body}
          {rm_html}
          <p style="margin:0 0 18px 0;font-size:15px;color:#374151;line-height:1.7;">Should you have any questions, please reach out to us.</p>
        </td></tr>
        <tr><td style="padding:18px 36px 32px 36px;">
          <div style="border-top:1px solid #e2e6ec;padding-top:18px;">
            <p style="margin:0;font-size:14px;color:#115732;font-weight:700;">Warm regards,</p>
            <p style="margin:4px 0 0 0;font-size:14px;color:#115732;font-weight:700;">Team Niveshaay</p>
          </div>
        </td></tr>
      </table>
    </td></tr>
  </table>
</div>"""
_P = '<p style="margin:0 0 18px 0;font-size:15px;color:#374151;line-height:1.7;">{}</p>'

WELCOME_HTML_BODY = (
    _P.format("Welcome to Niveshaay. We are delighted to have you join <strong>{fund}</strong>.")
    + _P.format("To begin your onboarding, please reply to the WhatsApp message from our official number with your "
                "entity type (<strong>{entity_types}</strong>). Based on that, we will share the list of documents "
                "required and the contribution agreement for your signature.")
)
DOCUMENTS_HTML_BODY = (
    _P.format("Thank you for confirming your entity type as <strong>{entity_label}</strong>. To complete your "
              "onboarding with <strong>{fund}</strong>, kindly share the following documents:")
    + '<ol style="margin:0 0 18px 0;padding-left:22px;font-size:15px;color:#374151;line-height:1.8;">{doc_items}</ol>'
    + _P.format("Please reply to this e-mail with the documents, or share them with your relationship manager. "
                "Once we have reviewed them, we will send you the contribution agreement for signature.")
)


# ----------------------------------------------------------------------------- helpers
def normalize_number(raw) -> Optional[str]:
    """E.164 (+91XXXXXXXXXX) from the formats leads carry: 10 digits, 0-prefixed, 91-prefixed, spaces, dashes."""
    digits = re.sub(r"\D", "", str(raw or "")).lstrip("0")
    if len(digits) == 10:
        digits = "91" + digits
    if 11 <= len(digits) <= 15:
        return "+" + digits
    return None


def config() -> dict:
    url = (os.getenv("DOUBLETICK_ONBOARDING_WEBHOOK_URL") or "").strip()
    key = (os.getenv("DOUBLETICK_ONBOARDING_AUTH_KEY") or "").strip()
    valid = bool(url and _URL_RE.match(url))
    return {"url": url, "url_valid": valid, "has_key": bool(key), "configured": valid and bool(key),
            "webhook_secret_set": bool((os.getenv("DOUBLETICK_WEBHOOK_SECRET") or "").strip())}


def ensure_table(session: Session) -> None:
    global _table_ready
    if _table_ready:
        return
    session.exec(text(f"""
        CREATE TABLE IF NOT EXISTS {T_LEADS} (
            id SERIAL PRIMARY KEY,
            source TEXT NOT NULL DEFAULT 'direct',
            prospect_id INTEGER,
            name TEXT NOT NULL,
            email TEXT,
            phone TEXT,
            phone_e164 TEXT,
            fund TEXT,
            handled_by TEXT,
            entity_type TEXT,
            entity_type_source TEXT,
            entity_type_at TIMESTAMP,
            welcome_mail_status TEXT,
            welcome_wa_status TEXT,
            welcome_detail TEXT,
            welcome_sent_at TIMESTAMP,
            documents_mail_status TEXT,
            documents_detail TEXT,
            documents_sent_at TIMESTAMP,
            last_reply TEXT,
            last_reply_at TIMESTAMP,
            created_by TEXT,
            created_at TIMESTAMP DEFAULT NOW(),
            updated_at TIMESTAMP DEFAULT NOW()
        );
    """))
    session.exec(text(f"CREATE INDEX IF NOT EXISTS idx_onboarding_leads_phone ON {T_LEADS} (phone_e164)"))
    session.exec(text(f"CREATE INDEX IF NOT EXISTS idx_onboarding_leads_prospect ON {T_LEADS} (prospect_id)"))
    session.commit()
    _table_ready = True


def _handler_emails() -> dict:
    """first-name (lower) -> e-mail: BANK_HANDLER_EMAILS ("key:email,..."), else derived from the users table."""
    out: dict = {}
    for pair in (os.getenv("BANK_HANDLER_EMAILS") or "").split(","):
        if ":" in pair:
            key, _, em = pair.partition(":")
            if key.strip() and em.strip():
                out[key.strip().lower()] = em.strip()
    if out:
        return out
    try:
        with engine.connect() as conn:
            for name, email in conn.execute(text(f"SELECT name, email_id FROM {T_USERS} WHERE name IS NOT NULL AND email_id IS NOT NULL")).all():
                key = (name or "").strip().split(" ")[0].lower()
                if key and email:
                    out.setdefault(key, email.strip())
    except Exception:
        logger.exception("Could not derive the handler CC map from the users table")
    return out


def cc_for_handler(handled_by: Optional[str]) -> list:
    cc: list = []
    h = (handled_by or "").strip().lower()
    if h:
        handler_map = _handler_emails()
        first = h.split(" ")[0]
        if first in handler_map:
            cc.append(handler_map[first])
        else:
            for key, em in handler_map.items():
                if key in h:
                    cc.append(em)
                    break
    for em in (os.getenv("AIF_DEFAULT_CC_EMAIL") or "").split(","):
        em = em.strip()
        if em and em.lower() not in {c.lower() for c in cc}:
            cc.append(em)
    return cc


def _rm_bits(handled_by: Optional[str]) -> dict:
    rm = (handled_by or "").strip()
    return {
        "rm_line": f"Your relationship manager, {rm}, will guide you through the process.\n\n" if rm else "",
        "rm_html": _P.format(f"Your relationship manager, <strong>{rm}</strong>, will guide you through the process.") if rm else "",
    }


def _send_mail(to_email, subject: str, text_body: str, html_body: str, handled_by: Optional[str]) -> tuple:
    if not to_email or "@" not in str(to_email):
        return "skipped", "no e-mail address"
    try:
        mailer = Mailer()
    except MailNotConfigured as ex:
        return "skipped", str(ex)
    msg = EmailMessage()
    msg["From"] = mailer.from_header
    msg["To"] = str(to_email).strip()
    cc = cc_for_handler(handled_by)
    if cc:
        msg["Cc"] = ", ".join(cc)
    msg["Subject"] = subject
    msg.set_content(text_body)
    msg.add_alternative(html_body, subtype="html")
    try:
        with mailer:
            mailer.send(msg)
        return "sent", "ok"
    except Exception as ex:
        logger.exception("Mail failed for %s", to_email)
        return "failed", str(ex)[:160]


# ----------------------------------------------------------------------------- welcome
def trigger_whatsapp_bot(phone, name) -> tuple:
    """Start the onboarding bot for one client. Returns (status, detail), status sent | failed | skipped."""
    cfg = config()
    if not cfg["configured"]:
        return "skipped", "onboarding bot not configured (DOUBLETICK_ONBOARDING_WEBHOOK_URL / _AUTH_KEY)"
    number = normalize_number(phone)
    if not number:
        return "skipped", "no valid mobile number"
    with _lock:
        if time.time() - _recent.get(number, 0) < _DEDUPE_SECONDS:
            return "skipped", "already triggered for this number in the last 10 minutes"
    payload = {"customerPhone": number.lstrip("+"), "customerName": (name or "").strip()[:100]}
    try:
        r = httpx.post(cfg["url"], json=payload, timeout=20, headers={
            "Authorization": (os.getenv("DOUBLETICK_ONBOARDING_AUTH_KEY") or "").strip(),
            "Content-Type": "application/json",
        })
    except Exception as ex:
        logger.exception("Onboarding bot trigger failed")
        return "failed", f"could not reach DoubleTick ({ex.__class__.__name__}); the message may still have gone, check before retrying"
    if r.status_code in (401, 403):
        return "failed", "DoubleTick rejected the trigger Authorization Key"
    if r.status_code >= 400:
        return "failed", f"DoubleTick returned HTTP {r.status_code}: {r.text[:120]}"
    with _lock:
        _recent[number] = time.time()
    return "sent", f"trigger accepted (HTTP {r.status_code})"


def send_welcome_plain_mail(to_email, name, fund, handled_by: Optional[str] = None) -> tuple:
    """The plain welcome letter (CRM confirmation): no entity-type ask, no document list."""
    fields = {"name": name, "fund": fund, **_rm_bits(handled_by)}
    body = _P.format("Welcome to Niveshaay! Thank you for choosing to invest with us in <strong>{fund}</strong>. "
                     "We are delighted to have you on board.").format(**fields)
    body += _P.format("Our team will reach out shortly to complete your onboarding and will guide you through each step.")
    html = _HTML_SHELL.format(title="Welcome to Niveshaay", fund=fund, name=name, body=body, rm_html=fields["rm_html"])
    return _send_mail(to_email, WELCOME_PLAIN_SUBJECT, WELCOME_PLAIN_TEXT.format(**fields), html, handled_by)


def send_welcome_plain_whatsapp(phone, name, fund, handled_by: Optional[str] = None) -> tuple:
    """The same welcome on WhatsApp (plain text through the Evolution API, not the DoubleTick bot)."""
    if not whatsapp_utils.is_configured():
        return "skipped", "WhatsApp not configured (EVOLUTION_*)"
    number = whatsapp_utils.normalize_number(phone)
    if not number:
        return "skipped", "no valid mobile number"
    rm = (handled_by or "").strip()
    text_msg = WELCOME_PLAIN_WA.format(name=name, fund=fund,
                                       rm_line=f"Your relationship manager, {rm}, will be your point of contact.\n\n" if rm else "")
    return ("sent", "welcome sent") if whatsapp_utils.send_whatsapp_text(number, text_msg) else ("failed", "WhatsApp send failed")


def send_welcome_mail(to_email, name, fund, handled_by: Optional[str] = None) -> tuple:
    fields = {"name": name, "fund": fund, "entity_types": ENTITY_TYPE_LIST, **_rm_bits(handled_by)}
    html = _HTML_SHELL.format(title="Welcome to Niveshaay", fund=fund, name=name,
                              body=WELCOME_HTML_BODY.format(**fields), rm_html=fields["rm_html"])
    return _send_mail(to_email, WELCOME_SUBJECT.format(**fields), WELCOME_TEXT.format(**fields), html, handled_by)


def send_documents_mail(to_email, name, fund, entity_key: str, handled_by: Optional[str] = None) -> tuple:
    spec = ENTITY_TYPES[entity_key]
    fields = {"name": name, "fund": fund, "entity_label": spec["label"], **_rm_bits(handled_by)}
    text_body = DOCUMENTS_TEXT.format(doc_lines="\n".join(f"{i}. {d}" for i, d in enumerate(spec["documents"], 1)), **fields)
    html = _HTML_SHELL.format(title="Onboarding documents", fund=fund, name=name,
                              body=DOCUMENTS_HTML_BODY.format(doc_items="".join(f"<li>{d}</li>" for d in spec["documents"]), **fields),
                              rm_html=fields["rm_html"])
    return _send_mail(to_email, DOCUMENTS_SUBJECT.format(**fields), text_body, html, handled_by)


# ----------------------------------------------------------------------------- lead records
def _row(session: Session, lead_id: int):
    return session.exec(text(f"SELECT * FROM {T_LEADS} WHERE id = :id"), params={"id": lead_id}).mappings().first()


def _serialize(r) -> Optional[dict]:
    if not r:
        return None
    d = dict(r)
    for k, v in list(d.items()):
        if isinstance(v, datetime):
            d[k] = v.isoformat(sep=" ", timespec="seconds")
    d["entity_label"] = ENTITY_TYPES[d["entity_type"]]["label"] if d.get("entity_type") in ENTITY_TYPES else None
    return d


def onboard(session: Session, *, name, email, phone, fund, handled_by=None, source="direct",
            prospect_id=None, created_by=None, welcome_only=False) -> dict:
    """Send the welcome notifications and record (or refresh) the lead. Returns the result + the lead row.

    welcome_only=True (a lead confirmed in Niveshaay CRM): a plain welcome letter by mail and WhatsApp
    only. The entity-type bot and the documents mail are NOT started; the team does that later from
    the AIF dashboard's Onboarding tab."""
    ensure_table(session)
    if welcome_only:
        wa_status, wa_detail = send_welcome_plain_whatsapp(phone, name, fund, handled_by)
        mail_status, mail_detail = send_welcome_plain_mail(email, name, fund, handled_by)
    else:
        wa_status, wa_detail = trigger_whatsapp_bot(phone, name)
        mail_status, mail_detail = send_welcome_mail(email, name, fund, handled_by)
    e164 = normalize_number(phone)
    existing = None
    if prospect_id:
        existing = session.exec(text(f"SELECT id FROM {T_LEADS} WHERE prospect_id = :p ORDER BY id DESC LIMIT 1"),
                                params={"p": prospect_id}).first()
    if not existing and e164:
        existing = session.exec(text(f"SELECT id FROM {T_LEADS} WHERE phone_e164 = :n AND entity_type IS NULL ORDER BY id DESC LIMIT 1"),
                                params={"n": e164}).first()
    params = {"source": source, "pid": prospect_id, "name": name, "email": email, "phone": phone, "e164": e164,
              "fund": fund, "hb": handled_by, "ms": mail_status, "ws": wa_status,
              "detail": f"mail: {mail_detail}; whatsapp: {wa_detail}", "by": created_by}
    if existing:
        session.exec(text(f"""
            UPDATE {T_LEADS} SET source = :source, prospect_id = COALESCE(:pid, prospect_id), name = :name, email = :email,
                   phone = :phone, phone_e164 = :e164, fund = :fund, handled_by = :hb,
                   welcome_mail_status = :ms, welcome_wa_status = :ws, welcome_detail = :detail,
                   welcome_sent_at = NOW(), updated_at = NOW()
            WHERE id = :id"""), params={**params, "id": existing[0]})
        lead_id = existing[0]
    else:
        lead_id = session.exec(text(f"""
            INSERT INTO {T_LEADS} (source, prospect_id, name, email, phone, phone_e164, fund, handled_by,
                                   welcome_mail_status, welcome_wa_status, welcome_detail, welcome_sent_at, created_by)
            VALUES (:source, :pid, :name, :email, :phone, :e164, :fund, :hb, :ms, :ws, :detail, NOW(), :by)
            RETURNING id"""), params=params).first()[0]
    session.commit()
    summary = f"Onboarding: WhatsApp {wa_status}" + (f" ({wa_detail})" if wa_status != "sent" else "")
    summary += f", mail {mail_status}" + (f" ({mail_detail})" if mail_status != "sent" else "") + "."
    return {"lead_id": lead_id, "whatsapp": {"status": wa_status, "detail": wa_detail},
            "mail": {"status": mail_status, "detail": mail_detail}, "message": summary,
            "lead": _serialize(_row(session, lead_id))}


def set_entity_type(session: Session, lead_id: int, entity_key: str, source: str = "manual") -> dict:
    """Record the entity type and send the documents mail. Used by the webhook and by admins."""
    ensure_table(session)
    if entity_key not in ENTITY_TYPES:
        raise ValueError(f"Unknown entity type {entity_key!r}")
    lead = _row(session, lead_id)
    if not lead:
        raise LookupError("Lead not found")
    status, detail = send_documents_mail(lead["email"], lead["name"], lead["fund"] or "Niveshaay", entity_key, lead["handled_by"])
    session.exec(text(f"""
        UPDATE {T_LEADS} SET entity_type = :et, entity_type_source = :src, entity_type_at = NOW(),
               documents_mail_status = :st, documents_detail = :d, documents_sent_at = NOW(), updated_at = NOW()
        WHERE id = :id"""), params={"et": entity_key, "src": source, "st": status, "d": detail, "id": lead_id})
    session.commit()
    label = ENTITY_TYPES[entity_key]["label"]
    return {"lead_id": lead_id, "entity_type": entity_key, "mail": {"status": status, "detail": detail},
            "message": f"Entity type {label} recorded; documents mail {status}" + (f" ({detail})" if status != "sent" else "") + ".",
            "lead": _serialize(_row(session, lead_id))}


def resend_welcome(session: Session, lead_id: int) -> dict:
    lead = _row(session, lead_id)
    if not lead:
        raise LookupError("Lead not found")
    return onboard(session, name=lead["name"], email=lead["email"], phone=lead["phone"], fund=lead["fund"],
                   handled_by=lead["handled_by"], source=lead["source"], prospect_id=lead["prospect_id"],
                   created_by=lead["created_by"])


def list_leads(session: Session, limit: int = 200) -> list:
    ensure_table(session)
    rows = session.exec(text(f"SELECT * FROM {T_LEADS} ORDER BY id DESC LIMIT :l"), params={"l": limit}).mappings().all()
    return [_serialize(r) for r in rows]


# ----------------------------------------------------------------------------- incoming WhatsApp
def verify_webhook_auth(authorization_header: Optional[str]) -> bool:
    """DoubleTick sends the Authorization configured at registration (Bearer <DOUBLETICK_WEBHOOK_SECRET>)."""
    secret = (os.getenv("DOUBLETICK_WEBHOOK_SECRET") or "").strip()
    if not secret or not authorization_header:
        return False
    value = authorization_header.strip()
    token = value[7:].strip() if value.lower().startswith("bearer ") else value
    return secrets.compare_digest(token, secret)


def _reply_text(payload: dict) -> str:
    """The customer's reply from a DoubleTick 'Message Received' payload, whatever the message type."""
    msg = payload.get("message") if isinstance(payload.get("message"), dict) else {}
    parts = []
    for key in ("text", "payload", "title", "body", "caption"):
        v = msg.get(key)
        if isinstance(v, str) and v.strip():
            parts.append(v.strip())
    inter = msg.get("interactive") if isinstance(msg.get("interactive"), dict) else {}
    for sub in ("button_reply", "list_reply", "nfm_reply"):
        v = inter.get(sub)
        if isinstance(v, dict):
            for key in ("title", "id", "description"):
                if isinstance(v.get(key), str) and v[key].strip():
                    parts.append(v[key].strip())
    if not parts and isinstance(payload.get("text"), str):
        parts.append(payload["text"].strip())
    return " | ".join(dict.fromkeys(parts))


def handle_incoming_message(session: Session, payload: dict) -> dict:
    """Match an incoming WhatsApp message to a lead awaiting its entity type."""
    ensure_table(session)
    number = normalize_number(payload.get("from") or payload.get("customerPhone") or payload.get("phone"))
    reply = _reply_text(payload)
    if not number:
        return {"handled": False, "reason": "no sender number in payload"}
    lead = session.exec(text(f"""
        SELECT * FROM {T_LEADS} WHERE phone_e164 = :n ORDER BY (entity_type IS NULL) DESC, id DESC LIMIT 1
    """), params={"n": number}).mappings().first()
    if not lead:
        return {"handled": False, "reason": "no onboarding lead for this number", "from": number}
    session.exec(text(f"UPDATE {T_LEADS} SET last_reply = :r, last_reply_at = NOW(), updated_at = NOW() WHERE id = :id"),
                 params={"r": reply[:500], "id": lead["id"]})
    session.commit()
    if lead["entity_type"]:
        return {"handled": False, "reason": "entity type already recorded", "lead_id": lead["id"], "reply": reply}
    key = match_entity_type(reply)
    if not key:
        return {"handled": False, "reason": "reply is not an entity type", "lead_id": lead["id"], "reply": reply}
    result = set_entity_type(session, lead["id"], key, source="whatsapp")
    return {"handled": True, **result}


def register_message_webhook(public_url: str) -> tuple:
    """Register this app's incoming-message endpoint with DoubleTick (POST /v2/webhook/register).
    Returns (ok, detail). DoubleTick then sends every customer message with the configured bearer secret."""
    key = (os.getenv("DOUBLETICK_API_KEY") or "").strip()
    secret = (os.getenv("DOUBLETICK_WEBHOOK_SECRET") or "").strip()
    if not key or not secret:
        return False, "DOUBLETICK_API_KEY and DOUBLETICK_WEBHOOK_SECRET must both be set"
    body = {
        "name": "aif-dashboard-onboarding",
        "url": public_url,
        "webhookEvents": ["MESSAGE_RECEIVED"],
        "authorization": {"type": "BEARER", "payload": secret},
    }
    try:
        r = httpx.post("https://public.doubletick.io/v2/webhook/register", json=body, timeout=30,
                       headers={"Authorization": key, "Content-Type": "application/json", "Accept": "application/json"})
    except Exception as ex:
        return False, f"request error: {ex}"
    if r.status_code >= 400:
        return False, f"DoubleTick {r.status_code}: {r.text[:300]}"
    return True, r.text[:300]
