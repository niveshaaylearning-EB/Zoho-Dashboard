"""Leads transferred from the dashboard's WhatsApp inbox ("Transfer to Jay").

When someone writing to one of the business WhatsApp numbers is interested in the equity baskets, the
person answering the chat (Jay or Pari) presses Transfer to Jay on the dashboard. The dashboard's API
(apps/api routes/whatsapp.ts) posts the chat here, on 127.0.0.1 only, with the engine secret and no
signed-in user, the same way it sends the team list (hub_bridge.py).

- No lead with that mobile (last 10 digits) or e-mail yet: a new lead, owned and handled by Jay, source
  'whatsapp_chat' ("Transferred from WhatsApp"), its remarks naming the business number, and a journey
  note with who transferred it, the customer's recent messages and their client status.
- A lead already there: the same note is added to its journey; the lead keeps its owner, and the
  dashboard says whose lead it is.
"""
from __future__ import annotations

import logging
import re
from typing import List, Optional

from fastapi import APIRouter, Depends, Header, HTTPException
from pydantic import BaseModel, Field
from sqlmodel import Session, text

import website_leads as W
from access import team_users
from database import get_session
from hub_bridge import secret_ok
from prospect_db import T_CLIENTS, T_JOURNEY, clean_text, ensure_prospect_tables

logger = logging.getLogger(__name__)
router = APIRouter(tags=["internal"])

SOURCE = "whatsapp_chat"            # prospective_clients.source of a lead transferred from the WhatsApp inbox
SOURCE_LABEL = "Transferred from WhatsApp"


class TransferBody(BaseModel):
    owner_email: str = Field(max_length=200)          # Jay: the dashboard's admin
    name: Optional[str] = Field(default=None, max_length=200)
    phone: str = Field(max_length=30)
    email: Optional[str] = Field(default=None, max_length=200)
    business_number: str = Field(max_length=60)       # e.g. "+91 78629 66004 · SalesIQ"
    transferred_by: str = Field(max_length=200)       # the dashboard user who pressed the button
    note: Optional[str] = Field(default=None, max_length=2000)
    client_status: Optional[str] = Field(default=None, max_length=1000)
    recent_messages: List[str] = Field(default_factory=list, max_length=10)


def _pretty(phone: str) -> str:
    d = re.sub(r"\D", "", phone or "")
    if len(d) == 12 and d.startswith("91"):
        d = d[2:]
    if len(d) == 10:
        return f"+91 {d[:5]} {d[5:]}"
    return f"+{d}" if d else phone


@router.post("/api/internal/whatsapp-transfer")
def transfer(body: TransferBody, x_internal_secret: Optional[str] = Header(None),
             x_user_email: Optional[str] = Header(None), session: Session = Depends(get_session)):
    # Only the dashboard API's own call, never a request it forwards for a signed-in person (those
    # always carry X-User-Email): the secret alone isn't enough, as the proxy adds it to every request.
    if not secret_ok(x_internal_secret) or x_user_email is not None:
        raise HTTPException(status_code=404, detail="Not found")
    ensure_prospect_tables(session)
    owner = body.owner_email.strip().lower()
    member = next((u for u in team_users(session) if (u["email_id"] or "").lower() == owner and u["portal_access"]), None)
    if not member:
        raise HTTPException(status_code=409, detail="Jay isn't on the CRM team list yet")
    handler = member["handler_name"]
    digits = re.sub(r"\D", "", body.phone)
    if len(digits) < 10:
        raise HTTPException(status_code=400, detail="This chat has no usable mobile number")
    # Stored as the CRM stores Indian mobiles (lead_intake._valid_phone): 10 digits, no country code.
    contact = digits[2:] if len(digits) == 12 and digits.startswith("91") else digits
    email = clean_text(body.email)
    if email and not re.match(r"^[^@\s]+@[^@\s]+\.[^@\s]+$", email):
        email = None
    name = clean_text(body.name) or _pretty(contact)

    lines = [f"{SOURCE_LABEL} ({body.business_number}) by {clean_text(body.transferred_by) or 'the WhatsApp team'}.",
             f"Customer: {name}, {_pretty(contact)}."]
    if body.client_status:
        lines.append(f"Client file: {clean_text(body.client_status)}")
    if clean_text(body.note):
        lines.append(f"\nNote: {clean_text(body.note)}")
    msgs = [clean_text(m) for m in body.recent_messages if clean_text(m)]
    if msgs:
        lines.append("\nRecent messages from the customer:\n" + "\n".join(f"- {m[:500]}" for m in msgs))
    note = "\n".join(lines)[:8000]

    existing = W.find_match(session, contact, email)
    if existing:
        row = session.exec(text(f"SELECT handled_by FROM {T_CLIENTS} WHERE id = :c"), params={"c": existing}).first()
        session.exec(text(f"""
            INSERT INTO {T_JOURNEY} (client_id, follow_up_status, message, created_by, entry_kind)
            VALUES (:c, '', :m, :by, 'note')
        """), params={"c": existing, "m": note, "by": "WhatsApp inbox"})
        session.exec(text(f"UPDATE {T_CLIENTS} SET last_contact_date_time = NOW() WHERE id = :c"), params={"c": existing})
        session.commit()
        logger.info("WhatsApp chat added to existing lead %s", existing)
        return {"created": False, "client_id": existing, "handled_by": row[0] if row else None}

    client_id = session.exec(text(f"""
        INSERT INTO {T_CLIENTS} (name, contact, email, handled_by, remarks, last_contact_date_time, owner_email, source, created_at)
        VALUES (:n, :ph, :em, :h, :rem, NOW(), :o, :src, NOW()) RETURNING id
    """), params={"n": name[:200], "ph": contact, "em": email, "h": handler,
                  "rem": f"{SOURCE_LABEL} ({body.business_number})"[:500], "o": owner, "src": SOURCE}).one()[0]
    session.exec(text(f"""
        INSERT INTO {T_JOURNEY} (client_id, follow_up_status, message, created_by, entry_kind)
        VALUES (:c, '', :m, :by, 'note')
    """), params={"c": client_id, "m": note, "by": "WhatsApp inbox"})
    session.commit()
    logger.info("WhatsApp chat transferred to %s as lead %s", owner, client_id)
    return {"created": True, "client_id": client_id, "handled_by": handler}
