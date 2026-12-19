"""The AIF link: leads passed between this CRM (the equity-basket team) and the Niveshaay AIF team's CRM.

The AIF CRM (a separate app on its own database) already speaks this "partner link"; this module speaks the
same protocol, so neither side writes into the other's database:

    POST {partner}/api/partner/leads   header X-Partner-Key; JSON {ref, lead{...}, note, sent_by{name, email}, history[]}
                                       201 = received, 200 + duplicate=true = that ref was already received
    GET  {partner}/api/partner/ping    header X-Partner-Key; 200 when the key matches

Settings (on the dashboard's host as CRM_ENV_<name>; the dashboard passes them on without the prefix):

    PARTNER_NAME               what this CRM calls the partner (default "Niveshaay AIF")
    PARTNER_API_URL            the AIF CRM's address, e.g. https://aif.example (https only; no trailing /api)
    PARTNER_API_KEY            one long random secret, the SAME value on both hosts
    PARTNER_NOTIFY_ON_RECEIVE  optional mailbox(es), comma separated, told when a lead arrives from AIF
                               (the AIF CRM already mails whoever it lists in its own PARTNER_NOTIFY_ON_SEND)

Out: "Transfer to AIF" works as before (status Transferred to AIF, the AIF team e-mailed). In addition a transfer row is
written and, off the request, the lead is pushed to the AIF CRM; a push that fails (or happens before the link is set
up) is retried every 5 minutes. The AIF side ignores a ref it already has, so a retry never makes a second lead.

In: the AIF CRM posts to this dashboard's public /api/partner/leads, which the dashboard's API (apps/api,
routes/partner.ts) checks (key, size, rate) and forwards here. The lead is created with no owner, so only the admin
sees it until they assign it to an RM on the "From AIF" page.

Table dash_data.prospective_partner_leads, one row per lead passed either way.
"""
import hmac
import json
import logging
import os
import re
import threading
import time
import uuid
from email.message import EmailMessage
from typing import Optional
from urllib.parse import urlparse

import httpx
from sqlmodel import Session, text

from prospect_db import SCHEMA, T_CLIENTS, T_JOURNEY, clean_text

logger = logging.getLogger(__name__)

T_PARTNER = f"{SCHEMA}.prospective_partner_leads"
SOURCE = "partner"                 # prospective_clients.source of a lead received from the partner
RETRY_SECONDS = 300                # how often unsent transfers are tried again
MAX_ATTEMPTS = 500                 # ~2 days of retries at 5 minutes; after that the admin presses Retry
PUSH_TIMEOUT = 20
HISTORY_ENTRIES = 25               # journey entries sent with a transfer (newest first)

table_ready = False
_lock = threading.Lock()           # one push at a time (the retry loop and the Retry button may race)
_started = False


# ----------------------------------------------------------------------------- configuration
def name() -> str:
    return (os.getenv("PARTNER_NAME") or "").strip()[:60] or "Niveshaay AIF"


def api_url() -> str:
    """The partner's address; '' unless it is a plain https URL (http only for a local test address)."""
    url = (os.getenv("PARTNER_API_URL") or "").strip().rstrip("/")
    if url.endswith("/api"):
        url = url[:-4]
    try:
        p = urlparse(url)
    except ValueError:
        return ""
    local = (p.hostname or "") in ("localhost", "127.0.0.1")
    if p.scheme != "https" and not (p.scheme == "http" and local):
        return ""
    if not p.hostname or p.query or p.fragment or p.username or p.password:
        return ""
    return url


def api_key() -> str:
    return (os.getenv("PARTNER_API_KEY") or "").strip()


def key_strong() -> bool:
    """A key short enough to guess is treated as no key at all."""
    return len(api_key()) >= 32


def connected() -> bool:
    """Leads we transfer can be pushed to the partner's CRM."""
    return bool(api_url() and key_strong())


def inbound_enabled() -> bool:
    return key_strong()


def key_ok(supplied: Optional[str]) -> bool:
    """The inbound key matches PARTNER_API_KEY (constant-time); never true while no usable key is set."""
    if not key_strong():
        return False
    return hmac.compare_digest(api_key().encode(), (supplied or "").strip().encode())


def notify_on_receive() -> list:
    raw = os.getenv("PARTNER_NOTIFY_ON_RECEIVE") or ""
    return [e.strip() for e in raw.replace(";", ",").split(",") if re.match(r"^[^@\s]+@[^@\s]+\.[^@\s]+$", e.strip())]


# ----------------------------------------------------------------------------- table
def ensure_table(session: Session) -> None:
    global table_ready
    if table_ready:
        return
    try:
        session.exec(text(f"""
            CREATE TABLE IF NOT EXISTS {T_PARTNER} (
                id SERIAL PRIMARY KEY,
                direction TEXT NOT NULL,              -- 'out' (we transferred) | 'in' (we received)
                ref TEXT NOT NULL,                    -- the transfer's id, shared by both CRMs
                client_id INTEGER,                    -- our lead (transferred for 'out', created for 'in')
                lead_name TEXT,
                lead_phone TEXT,
                lead_email TEXT,
                note TEXT,                            -- why it was passed on
                by_email TEXT,                        -- out: who transferred it here; in: who sent it there
                by_name TEXT,
                payload TEXT,                         -- out: the JSON pushed to the partner
                sync_status TEXT,                     -- out: pending / sent / failed
                attempts INTEGER DEFAULT 0,
                last_error TEXT,
                synced_at TIMESTAMP,
                mail_status TEXT,                     -- in: the notification mail: sent / skipped: ... / failed: ...
                match_client_id INTEGER,              -- in: a lead we already had with the same phone / e-mail
                assigned_by TEXT,                     -- in: the admin who gave the lead an owner
                assigned_at TIMESTAMP,
                created_at TIMESTAMP DEFAULT NOW()
            )
        """))
        session.exec(text(f"CREATE UNIQUE INDEX IF NOT EXISTS uq_ppl_direction_ref ON {T_PARTNER} (direction, ref)"))
        session.exec(text(f"CREATE INDEX IF NOT EXISTS idx_ppl_client ON {T_PARTNER} (client_id)"))
        session.exec(text(f"CREATE INDEX IF NOT EXISTS idx_ppl_sync ON {T_PARTNER} (direction, sync_status)"))
        session.commit()
        table_ready = True
    except Exception:
        session.rollback()
        logger.exception("Could not create %s", T_PARTNER)


# ----------------------------------------------------------------------------- out: what is sent
def lead_payload(session: Session, client: dict, ref: str, note: str, by_name: str, by_email: str) -> dict:
    """Everything the partner needs to pick the lead up: its details and the journey so far (newest first)."""
    rows = session.exec(text(f"""
        SELECT created_at, follow_up_status, message, entry_kind FROM {T_JOURNEY}
        WHERE client_id = :c ORDER BY created_at DESC, id DESC LIMIT :n
    """), params={"c": client["id"], "n": HISTORY_ENTRIES}).all()
    history = [{"at": r[0].isoformat(sep=" ", timespec="minutes") if r[0] else None, "status": (r[1] or None) and r[1][:60],
                "kind": (r[3] or None) and r[3][:20], "message": (r[2] or "")[:1000]} for r in rows]
    limits = {"name": 200, "contact": 40, "email": 200, "city": 120, "state": 120, "lead_type": 60,
              "category_interest": 60, "lead_temperature": 20, "professional_background": 2000, "remarks": 4000}
    lead = {}
    for k, n in limits.items():
        v = clean_text(client.get(k))
        lead[k] = v[:n] if v else None
    lead["name"] = lead["name"] or "Lead"
    lead["country"] = "India"
    return {"ref": ref, "lead": lead, "note": (note or "")[:2000] or None,
            "sent_by": {"name": (by_name or "")[:200] or None, "email": (by_email or "")[:200] or None}, "history": history}


def record_transfer(engine, session: Session, client: dict, note: str, by_name: str, by_email: str) -> Optional[int]:
    """After 'Transfer to AIF' is recorded: write the transfer row and push it in the background.
    Never raises: the transfer itself (status + e-mail) stands even if this part fails."""
    try:
        ensure_table(session)
        if not table_ready:
            return None
        ref = uuid.uuid4().hex
        payload = lead_payload(session, client, ref, note, by_name, by_email)
        row_id = session.exec(text(f"""
            INSERT INTO {T_PARTNER} (direction, ref, client_id, lead_name, lead_phone, lead_email, note, by_email, by_name, payload, sync_status)
            VALUES ('out', :ref, :c, :n, :ph, :em, :note, :be, :bn, :pl, 'pending') RETURNING id
        """), params={"ref": ref, "c": client["id"], "n": client.get("name"), "ph": client.get("contact"),
                      "em": clean_text(client.get("email")), "note": note or None, "be": by_email, "bn": by_name,
                      "pl": json.dumps(payload, default=str)}).one()[0]
        session.commit()
    except Exception:
        session.rollback()
        logger.exception("Could not record the AIF transfer of lead %s", client.get("id"))
        return None
    threading.Thread(target=_push_quietly, args=(engine, row_id), daemon=True, name="partner-push").start()
    return row_id


def _push_quietly(engine, row_id: int) -> None:
    try:
        push(engine, row_id)
    except Exception:
        logger.exception("Partner push of transfer %s failed", row_id)


def push(engine, row_id: int) -> str:
    """Send one transfer to the partner's CRM; returns the new sync_status. Safe to call twice."""
    with _lock, Session(engine) as session:
        row = session.exec(text(f"SELECT payload, sync_status FROM {T_PARTNER} WHERE id = :i AND direction = 'out'"),
                           params={"i": row_id}).first()
        if not row:
            return "missing"
        if row[1] == "sent":
            return "sent"
        if not connected():
            session.exec(text(f"UPDATE {T_PARTNER} SET sync_status = 'pending', last_error = :e WHERE id = :i"),
                         params={"i": row_id, "e": f"Waiting: the link to {name()} is not set up yet (PARTNER_API_URL / PARTNER_API_KEY)."})
            session.commit()
            return "pending"
        status, error = "failed", None
        try:
            r = httpx.post(f"{api_url()}/api/partner/leads", content=row[0], timeout=PUSH_TIMEOUT, follow_redirects=False,
                           headers={"X-Partner-Key": api_key(), "Content-Type": "application/json", "Accept": "application/json"})
            if r.status_code in (200, 201):
                status = "sent"
            else:
                error = f"{name()} answered {r.status_code}: {_detail(r)}"
        except Exception as ex:
            error = f"Could not reach {name()}: {type(ex).__name__}"
        session.exec(text(f"""
            UPDATE {T_PARTNER} SET sync_status = :s, attempts = COALESCE(attempts, 0) + 1, last_error = :e,
                   synced_at = CASE WHEN :s = 'sent' THEN NOW() ELSE synced_at END
            WHERE id = :i
        """), params={"s": status, "e": error, "i": row_id})
        session.commit()
        if error:
            logger.warning("Partner push of transfer %s failed: %s", row_id, error)
        return status


def _detail(r: httpx.Response) -> str:
    try:
        d = r.json()
        return str(d.get("detail") if isinstance(d, dict) else d)[:200]
    except Exception:
        return (r.text or "")[:200]


def _retry_loop(engine) -> None:
    while True:
        time.sleep(RETRY_SECONDS)
        if not connected():
            continue
        try:
            with Session(engine) as session:
                ensure_table(session)
                if not table_ready:
                    continue
                ids = [r[0] for r in session.exec(text(f"""
                    SELECT id FROM {T_PARTNER} WHERE direction = 'out' AND COALESCE(sync_status, 'pending') <> 'sent'
                      AND COALESCE(attempts, 0) < :m ORDER BY id LIMIT 50
                """), params={"m": MAX_ATTEMPTS}).all()]
            for i in ids:
                push(engine, i)
        except Exception:
            logger.exception("Partner retry loop failed")


def start_retry_loop(engine) -> None:
    """Background thread: unsent transfers are pushed again every RETRY_SECONDS."""
    global _started
    if _started or engine is None:
        return
    _started = True
    threading.Thread(target=_retry_loop, args=(engine,), daemon=True, name="partner-retry").start()


# ----------------------------------------------------------------------------- in
def digits10(phone: Optional[str]) -> str:
    d = re.sub(r"\D", "", phone or "")
    return d[-10:] if len(d) >= 10 else ""


def find_match(session: Session, phone: Optional[str], email: Optional[str]) -> Optional[dict]:
    """A lead we already have with the same phone (last 10 digits) or e-mail, or None."""
    p = digits10(phone)
    e = (clean_text(email) or "").lower()
    if not p and "@" not in e:
        return None
    conds, params = [], {}
    if p:
        conds.append("RIGHT(REGEXP_REPLACE(COALESCE(contact, ''), '[^0-9]', '', 'g'), 10) = :p")
        params["p"] = p
    if "@" in e:
        conds.append("LOWER(TRIM(COALESCE(email, ''))) = :e")
        params["e"] = e
    row = session.exec(text(f"""
        SELECT id, name, handled_by FROM {T_CLIENTS} WHERE {' OR '.join(conds)}
        ORDER BY id DESC LIMIT 1
    """), params=params).first()
    return {"id": row[0], "name": row[1], "handled_by": row[2]} if row else None


def mail_received(lead: dict, note: str, sent_by: str, assigned_to: Optional[str] = None) -> str:
    """PARTNER_NOTIFY_ON_RECEIVE (optional): a lead arrived from the partner."""
    to = notify_on_receive()
    if not to:
        return "skipped: no mailbox set"
    try:
        from mailer import Mailer, MailNotConfigured
    except Exception:
        return "skipped: mail unavailable"
    lines = [f"The {name()} team{(' (' + sent_by + ')') if sent_by else ''} has sent a lead to the CRM.",
             (f"It is on the CRM's From AIF page and has been assigned to {assigned_to}." if assigned_to
              else "It is on the CRM's From AIF page, waiting for the admin to assign it to an RM."), ""]
    for label, key in (("Name", "name"), ("Phone", "contact"), ("E-mail", "email"), ("City", "city"), ("State", "state")):
        if lead.get(key):
            lines.append(f"{label}: {lead[key]}")
    if note:
        lines += ["", f"Their note: {note}"]
    lines += ["", "— Niveshaay CRM"]
    msg = EmailMessage()
    msg["Subject"] = f"New lead from {name()}: {lead.get('name') or 'lead'}"
    msg["To"] = ", ".join(to)
    msg.set_content("\n".join(lines))
    try:
        Mailer().send(msg, archive=False)
        return "sent"
    except MailNotConfigured as ex:
        return f"skipped: {str(ex)[:150]}"
    except Exception as ex:
        logger.warning("Partner received-lead mail failed: %s", str(ex)[:200])
        return f"failed: {str(ex)[:150]}"


def after_receive(engine, row_id: int, lead: dict, note: str, sent_by: str, assigned_to: Optional[str] = None) -> None:
    status = mail_received(lead, note, sent_by, assigned_to)
    try:
        with Session(engine) as session:
            session.exec(text(f"UPDATE {T_PARTNER} SET mail_status = :m WHERE id = :i"), params={"m": status, "i": row_id})
            session.commit()
    except Exception:
        logger.exception("Could not store the mail status of received lead row %s", row_id)
