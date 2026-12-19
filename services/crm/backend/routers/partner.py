"""The "From AIF" page: leads the AIF team's CRM sent us and leads we transferred to it. Logic and settings: partner.py.

    GET  /api/partner/config                   the link's state (signed in)
    GET  /api/partner/received                 leads AIF sent (admin: all; an RM: the ones assigned to them)
    POST /api/partner/received/{id}/assign     admin: give a received lead its RM (for now each lead is assigned on
                                               arrival to the CRM admin: access.AUTO_ASSIGN)
    GET  /api/partner/transferred              leads we transferred, with whether they reached AIF
    POST /api/partner/transferred/{id}/retry   admin: push an unsent transfer again now
    POST /api/partner/leads                    the AIF CRM posts a lead here (X-Partner-Key; no sign-in)
    GET  /api/partner/ping                     the AIF CRM checks the link (X-Partner-Key)

The last two are reached only through the dashboard's public gate (apps/api routes/partner.ts), which checks the key,
the size and the rate first and adds the internal secret; the browser path /crm-app/api/partner/leads is blocked.
"""
import logging
import threading
from typing import List, Optional

from fastapi import APIRouter, Depends, Header, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlmodel import Session, text

import handlers
import hub_bridge
import partner
from access import auto_assignee, team_users
from auth_utils import get_current_user, require_admin
from database import engine, get_session
from prospect_db import (T_CLIENTS, T_JOURNEY, accessible_owner_emails, clean_text, ensure_prospect_tables, latest_status_expr,
                         norm_category, norm_lead_type, norm_temperature)

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/partner", tags=["partner"])

T_PARTNER = partner.T_PARTNER
STATUS = latest_status_expr("c")


def _ready(session: Session) -> None:
    ensure_prospect_tables(session)
    partner.ensure_table(session)
    if not partner.table_ready:
        raise HTTPException(status_code=503, detail="The AIF link table is not available; see the server log.")


def _visible(session: Session, user: dict):
    """(where-clause, params) on the lead (alias c) for what this user may see."""
    owners = accessible_owner_emails(session, user)
    if owners is None:
        return "TRUE", {}
    return "LOWER(COALESCE(c.owner_email, '')) = ANY(:owners)", {"owners": owners}


def _iso(v):
    return v.isoformat(sep=" ", timespec="seconds") if v else None


def _page(page: int, limit: int):
    limit = max(1, min(int(limit), 200))
    page = max(1, int(page))
    return page, limit


# ----------------------------------------------------------------------------- signed in
@router.get("/config")
def config(session: Session = Depends(get_session), user: dict = Depends(get_current_user)):
    _ready(session)
    out = {"name": partner.name(), "connected": partner.connected(), "inbound_enabled": partner.inbound_enabled(),
           "is_admin": user.get("role") == "admin", "unassigned": 0, "unsent": 0}
    if user.get("role") == "admin":
        out["unassigned"] = int(session.exec(text(f"""
            SELECT COUNT(*) FROM {T_PARTNER} p JOIN {T_CLIENTS} c ON c.id = p.client_id
            WHERE p.direction = 'in' AND COALESCE(c.owner_email, '') = ''
        """)).one()[0])
        out["unsent"] = int(session.exec(text(f"""
            SELECT COUNT(*) FROM {T_PARTNER} WHERE direction = 'out' AND COALESCE(sync_status, 'pending') <> 'sent'
        """)).one()[0])
    return out


@router.get("/received")
def received(search: Optional[str] = None, page: int = 1, limit: int = 20,
             session: Session = Depends(get_session), user: dict = Depends(get_current_user)):
    _ready(session)
    where, params = _visible(session, user)
    conds = ["p.direction = 'in'", where]
    if (search or "").strip():
        conds.append("(c.name ILIKE :q OR c.contact ILIKE :q OR c.email ILIKE :q OR p.note ILIKE :q)")
        params["q"] = f"%{search.strip()[:100]}%"
    w = " AND ".join(conds)
    page, limit = _page(page, limit)
    total = int(session.exec(text(f"SELECT COUNT(*) FROM {T_PARTNER} p JOIN {T_CLIENTS} c ON c.id = p.client_id WHERE {w}"),
                             params=params).one()[0])
    rows = session.exec(text(f"""
        SELECT p.id, p.client_id, c.name, c.contact, c.email, c.city, c.state, c.handled_by, c.owner_email,
               c.lead_type, c.category_interest, c.lead_temperature, p.note, p.by_name, p.created_at,
               p.assigned_by, p.assigned_at, p.match_client_id, m.name AS match_name, m.handled_by AS match_handled_by,
               {STATUS} AS current_status
        FROM {T_PARTNER} p JOIN {T_CLIENTS} c ON c.id = p.client_id
        LEFT JOIN {T_CLIENTS} m ON m.id = p.match_client_id
        WHERE {w}
        ORDER BY (COALESCE(c.owner_email, '') = '') DESC, p.created_at DESC, p.id DESC
        LIMIT :lim OFFSET :off
    """), params={**params, "lim": limit, "off": (page - 1) * limit}).mappings().all()
    out = []
    for r in rows:
        d = dict(r)
        d["created_at"], d["assigned_at"] = _iso(d["created_at"]), _iso(d["assigned_at"])
        d["unassigned"] = not (d.get("owner_email") or "").strip()
        out.append(d)
    return {"rows": out, "total": total, "page": page, "totalPages": (total + limit - 1) // limit}


class AssignBody(BaseModel):
    email: str = Field(..., max_length=200)


@router.post("/received/{row_id}/assign")
def assign(row_id: int, body: AssignBody, session: Session = Depends(get_session), user: dict = Depends(require_admin)):
    _ready(session)
    return _assign_received(session, row_id, body.email, user["email_id"], user.get("name"))


def _assign_received(session: Session, row_id: int, email: Optional[str], actor_email: Optional[str],
                     actor_name: Optional[str]) -> dict:
    """Give a received lead its RM. actor_email None = assigned on arrival (access.AUTO_ASSIGN). Commits."""
    auto = actor_email is None
    row = session.exec(text(f"""
        SELECT p.client_id FROM {T_PARTNER} p JOIN {T_CLIENTS} c ON c.id = p.client_id WHERE p.id = :i AND p.direction = 'in'
    """), params={"i": row_id}).first()
    if not row:
        raise HTTPException(status_code=404, detail="Received lead not found")
    email = (email or "").strip().lower()
    member = next((u for u in team_users(session) if (u["email_id"] or "").lower() == email and u["portal_access"]), None)
    if not member:
        raise HTTPException(status_code=400, detail="Pick someone on the CRM team")
    handler = member["handler_name"]
    by = actor_email or f"{partner.name()} CRM"
    line = f"Assigned to {handler} automatically." if auto else \
        f"Assigned to {handler} by {handlers.name_for_user(actor_email, actor_name)}."
    try:
        session.exec(text(f"UPDATE {T_CLIENTS} SET owner_email = :o, handled_by = :h WHERE id = :c"),
                     params={"o": email, "h": handler, "c": row[0]})
        session.exec(text(f"UPDATE {T_PARTNER} SET assigned_by = :b, assigned_at = NOW() WHERE id = :i"),
                     params={"b": actor_email or "auto", "i": row_id})
        session.exec(text(f"""
            INSERT INTO {T_JOURNEY} (client_id, follow_up_status, message, created_by, entry_kind)
            VALUES (:c, '', :m, :by, 'note')
        """), params={"c": row[0], "m": line, "by": by})
        session.commit()
    except Exception:
        session.rollback()
        logger.exception("Assigning received lead row %s failed", row_id)
        raise HTTPException(status_code=500, detail="The lead could not be assigned")
    return {"message": f"Assigned to {handler}", "handled_by": handler, "owner_email": email}


@router.get("/transferred")
def transferred(search: Optional[str] = None, page: int = 1, limit: int = 20,
                session: Session = Depends(get_session), user: dict = Depends(get_current_user)):
    _ready(session)
    where, params = _visible(session, user)
    conds = ["p.direction = 'out'", where]
    if (search or "").strip():
        conds.append("(p.lead_name ILIKE :q OR p.lead_phone ILIKE :q OR p.lead_email ILIKE :q OR p.note ILIKE :q)")
        params["q"] = f"%{search.strip()[:100]}%"
    w = " AND ".join(conds)
    page, limit = _page(page, limit)
    base = f"FROM {T_PARTNER} p LEFT JOIN {T_CLIENTS} c ON c.id = p.client_id WHERE {w}"
    total = int(session.exec(text(f"SELECT COUNT(*) {base}"), params=params).one()[0])
    rows = session.exec(text(f"""
        SELECT p.id, p.client_id, p.lead_name AS name, p.lead_phone AS contact, p.lead_email AS email, c.city, c.state,
               c.handled_by, c.owner_email, p.note, p.by_name, p.created_at, p.sync_status, p.attempts, p.last_error, p.synced_at
        {base}
        ORDER BY p.created_at DESC, p.id DESC LIMIT :lim OFFSET :off
    """), params={**params, "lim": limit, "off": (page - 1) * limit}).mappings().all()
    out = []
    for r in rows:
        d = dict(r)
        d["created_at"], d["synced_at"] = _iso(d["created_at"]), _iso(d["synced_at"])
        out.append(d)
    return {"rows": out, "total": total, "page": page, "totalPages": (total + limit - 1) // limit}


@router.post("/transferred/{row_id}/retry")
def retry(row_id: int, session: Session = Depends(get_session), user: dict = Depends(require_admin)):
    _ready(session)
    if not session.exec(text(f"SELECT 1 FROM {T_PARTNER} WHERE id = :i AND direction = 'out'"), params={"i": row_id}).first():
        raise HTTPException(status_code=404, detail="Transfer not found")
    if not partner.connected():
        raise HTTPException(status_code=400, detail=f"The link to {partner.name()} is not set up yet (PARTNER_API_URL / PARTNER_API_KEY).")
    session.commit()          # end this request's read transaction before the push writes from its own session
    status = partner.push(engine, row_id)
    err = session.exec(text(f"SELECT last_error FROM {T_PARTNER} WHERE id = :i"), params={"i": row_id}).first()
    return {"sync_status": status, "last_error": err[0] if err else None}


# ----------------------------------------------------------------------------- from the AIF CRM (key, no sign-in)
class InLead(BaseModel):
    name: str = Field(..., max_length=200)
    contact: Optional[str] = Field(None, max_length=40)
    email: Optional[str] = Field(None, max_length=200)
    city: Optional[str] = Field(None, max_length=120)
    state: Optional[str] = Field(None, max_length=120)
    country: Optional[str] = Field(None, max_length=120)
    lead_type: Optional[str] = Field(None, max_length=60)
    category_interest: Optional[str] = Field(None, max_length=60)
    lead_temperature: Optional[str] = Field(None, max_length=20)
    professional_background: Optional[str] = Field(None, max_length=2000)
    remarks: Optional[str] = Field(None, max_length=4000)
    lead_tag: Optional[str] = Field(None, max_length=60)


class InSender(BaseModel):
    name: Optional[str] = Field(None, max_length=200)
    email: Optional[str] = Field(None, max_length=200)


class InHistory(BaseModel):
    at: Optional[str] = Field(None, max_length=40)
    status: Optional[str] = Field(None, max_length=60)
    kind: Optional[str] = Field(None, max_length=20)
    message: Optional[str] = Field(None, max_length=1000)


class InTransfer(BaseModel):
    ref: str = Field(..., min_length=8, max_length=64, pattern=r"^[A-Za-z0-9_-]+$")
    lead: InLead
    note: Optional[str] = Field(None, max_length=2000)
    sent_by: Optional[InSender] = None
    history: List[InHistory] = Field(default_factory=list, max_length=50)


def _history_text(history: List[InHistory]) -> str:
    lines = []
    for h in history[:15]:
        what = " · ".join(x for x in ((h.status or "").strip(), (h.message or "").strip()) if x)
        if what:
            lines.append(f"{(h.at or '')[:16]} {what}".strip())
    return "\n".join(lines)


def _gate(x_partner_key: Optional[str] = Header(None), x_internal_secret: Optional[str] = Header(None),
          x_user_email: Optional[str] = Header(None)) -> None:
    """Runs before the body is read: only through the dashboard's public gate (when running inside the dashboard),
    never for a request forwarded for a signed-in person, and only with the shared key."""
    if x_user_email is not None:
        raise HTTPException(status_code=404, detail="Not found")
    if hub_bridge.enabled() and not hub_bridge.secret_ok(x_internal_secret):
        raise HTTPException(status_code=404, detail="Not found")
    if not partner.inbound_enabled():
        raise HTTPException(status_code=503, detail="Receiving leads is not set up here yet (PARTNER_API_KEY).")
    if not partner.key_ok(x_partner_key):
        raise HTTPException(status_code=401, detail="Invalid partner key")


@router.post("/leads", status_code=201, dependencies=[Depends(_gate)])
def receive(body: InTransfer, session: Session = Depends(get_session)):
    """A lead the AIF CRM hands over. Answers 200 (not 201) with duplicate=true for a ref it already has."""
    _ready(session)
    lead = body.lead
    name_val = clean_text(lead.name)
    if not name_val:
        raise HTTPException(status_code=400, detail="The lead needs a name")
    email_val = clean_text(lead.email)
    if email_val and "@" not in email_val:
        email_val = None
    if not clean_text(lead.contact) and not email_val:
        raise HTTPException(status_code=400, detail="The lead needs a phone number or an e-mail address")
    existing = session.exec(text(f"SELECT client_id FROM {T_PARTNER} WHERE direction = 'in' AND ref = :r"), params={"r": body.ref}).first()
    if existing:
        return JSONResponse({"duplicate": True, "id": existing[0], "message": "Already received"}, status_code=200)
    sender = clean_text(body.sent_by.name if body.sent_by else None) or clean_text(body.sent_by.email if body.sent_by else None) or ""
    note = clean_text(body.note) or ""
    history = _history_text(body.history)
    match = partner.find_match(session, lead.contact, email_val)
    remarks = clean_text(lead.remarks)
    country = clean_text(lead.country)
    if country and country.lower() not in ("india", "in", "ind"):
        remarks = f"{remarks}\nCountry: {country}" if remarks else f"Country: {country}"
    try:
        client_id = session.exec(text(f"""
            INSERT INTO {T_CLIENTS} (name, contact, email, city, state, handled_by, remarks, owner_email, lead_type,
                                     category_interest, lead_temperature, professional_background, source, created_at)
            VALUES (:name, :contact, :email, :city, :state, NULL, :remarks, NULL, :lt, :cat, :temp, :bg, :src, NOW())
            RETURNING id
        """), params={"name": name_val, "contact": clean_text(lead.contact), "email": email_val,
                      "city": clean_text(lead.city), "state": clean_text(lead.state), "remarks": remarks,
                      "lt": norm_lead_type(lead.lead_type), "cat": norm_category(lead.category_interest),
                      "temp": norm_temperature(lead.lead_temperature), "bg": clean_text(lead.professional_background),
                      "src": partner.SOURCE}).one()[0]
        message = (f"Received from {partner.name()}" + (f" (sent by {sender})" if sender else "") + "."
                   + (f" Note: {note}" if note else "")
                   + (f"\n\nAlready in the CRM as lead #{match['id']} ({match['name']}"
                      + (f", handled by {match['handled_by']}" if match.get("handled_by") else "") + ")." if match else "")
                   + (f"\n\nTheir journey so far:\n{history}" if history else ""))
        session.exec(text(f"""
            INSERT INTO {T_JOURNEY} (client_id, follow_up_status, message, created_by, entry_kind)
            VALUES (:c, '', :m, :by, 'note')
        """), params={"c": client_id, "m": message[:8000], "by": f"{partner.name()} CRM"})
        row_id = session.exec(text(f"""
            INSERT INTO {T_PARTNER} (direction, ref, client_id, lead_name, lead_phone, lead_email, note, by_email, by_name, match_client_id)
            VALUES ('in', :ref, :c, :n, :ph, :em, :note, :be, :bn, :m) RETURNING id
        """), params={"ref": body.ref, "c": client_id, "n": name_val, "ph": clean_text(lead.contact), "em": email_val,
                      "note": note or None, "be": clean_text(body.sent_by.email if body.sent_by else None), "bn": sender or None,
                      "m": match["id"] if match else None}).one()[0]
        session.commit()
    except Exception:
        session.rollback()
        # Two pushes of the same ref at once: the unique index stops the second; answer it as a duplicate.
        again = session.exec(text(f"SELECT client_id FROM {T_PARTNER} WHERE direction = 'in' AND ref = :r"), params={"r": body.ref}).first()
        if again:
            return JSONResponse({"duplicate": True, "id": again[0], "message": "Already received"}, status_code=200)
        logger.exception("Receiving a partner lead failed")
        raise HTTPException(status_code=500, detail="The lead could not be saved")
    # For now: straight to the CRM admin (access.AUTO_ASSIGN). Never fails the hand-over: on any problem the
    # lead simply waits on the From AIF page as before.
    assigned_to = None
    try:
        who = auto_assignee(session)
        if who:
            assigned_to = _assign_received(session, row_id, who["email_id"], None, None)["handled_by"]
    except Exception:
        session.rollback()
        logger.exception("Auto-assigning received lead row %s failed; it waits on From AIF", row_id)
    logger.info("Lead received from %s: row %s, lead %s%s", partner.name(), row_id, client_id,
                f" (assigned to {assigned_to})" if assigned_to else "")
    lead_dict = {"name": name_val, "contact": clean_text(lead.contact), "email": email_val,
                 "city": clean_text(lead.city), "state": clean_text(lead.state)}
    threading.Thread(target=partner.after_receive, args=(engine, row_id, lead_dict, note, sender, assigned_to), daemon=True).start()
    return {"duplicate": False, "id": client_id, "message": "Lead received"}


@router.get("/ping", dependencies=[Depends(_gate)])
def ping():
    """For the AIF CRM to check the link: 200 with the right key."""
    return {"ok": True, "name": "Niveshaay CRM (Smallcase)"}
