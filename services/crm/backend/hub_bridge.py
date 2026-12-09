"""Running as the CRM section of the Niveshaay dashboard (trusted-proxy mode).

The dashboard (apps/api, routes/crm.ts) signs people in and checks that they have the CRM section,
then forwards each request here, on 127.0.0.1 only, with TRUSTED_PROXY_SECRET and who the user is
(X-User-Email / X-User-Name / X-User-Admin). The CRM's own e-mail OTP login is switched off.

The team is the dashboard's: everyone with the CRM section. The dashboard sends that list to
POST /api/internal/team whenever it changes, and it is kept in dash_data.data_users, where the rest
of the CRM looks up names, roles and WhatsApp numbers. Roles: the dashboard's admin is 'admin' (sees
every lead); everyone else is 'rm' (their own leads plus the ones shared with them). People whose
CRM section is taken away stay in the table, marked out of the team, so their leads keep their owner.
"""
from __future__ import annotations

import hmac
import os
import re
from typing import List, Optional
from urllib.parse import unquote

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from pydantic import BaseModel
from sqlmodel import Session, text

from database import get_session

SCHEMA = "dash_data"
T_USERS = f"{SCHEMA}.data_users"

router = APIRouter(tags=["internal"])


def _secret() -> str:
    return os.getenv("TRUSTED_PROXY_SECRET", "")


def enabled() -> bool:
    return bool(_secret())


def secret_ok(value: Optional[str]) -> bool:
    secret = _secret()
    return bool(secret) and isinstance(value, str) and hmac.compare_digest(value.encode(), secret.encode())


def user_from_request(request: Request) -> dict:
    """The signed-in dashboard user this request was forwarded for; 401 unless it came from the dashboard."""
    if not secret_ok(request.headers.get("x-internal-secret")):
        raise HTTPException(status_code=401, detail="Not authenticated")
    email = (request.headers.get("x-user-email") or "").strip().lower()
    if not email:
        raise HTTPException(status_code=401, detail="Not authenticated")
    name = unquote(request.headers.get("x-user-name") or "").strip() or None
    role = "admin" if request.headers.get("x-user-admin") == "1" else "rm"
    return {"email_id": email, "role": role, "name": name}


def ensure_users_table(session: Session) -> None:
    """The schema and the team table (the AIF dashboard used to own this table; here the CRM does)."""
    session.exec(text(f"CREATE SCHEMA IF NOT EXISTS {SCHEMA}"))
    session.exec(text(f"""
        CREATE TABLE IF NOT EXISTS {T_USERS} (
            email_id TEXT PRIMARY KEY,
            name TEXT,
            role TEXT NOT NULL DEFAULT 'user',
            mob TEXT,
            is_aif BOOLEAN DEFAULT TRUE,
            is_prospect BOOLEAN DEFAULT FALSE,
            created_at TIMESTAMP DEFAULT NOW()
        )
    """))
    session.commit()


def _mobile(raw: Optional[str]) -> Optional[str]:
    """Digits with the country code (the CRM's format for data_users.mob), or None."""
    d = re.sub(r"\D", "", raw or "")
    if len(d) == 10:
        d = "91" + d
    return d if 11 <= len(d) <= 15 else None


class Member(BaseModel):
    email: str
    name: str
    admin: bool = False
    # Only a number the person has confirmed with a WhatsApp code; reminders and leads-by-WhatsApp use it.
    mobile: Optional[str] = None


class TeamBody(BaseModel):
    members: List[Member]


@router.post("/api/internal/team")
def sync_team(body: TeamBody, x_internal_secret: Optional[str] = Header(None),
              x_user_email: Optional[str] = Header(None), session: Session = Depends(get_session)):
    # Only the hub API's own team sync, never a request it forwards for a signed-in person (those
    # always carry X-User-Email): the secret alone isn't enough, as the proxy adds it to every request.
    if not secret_ok(x_internal_secret) or x_user_email is not None:
        raise HTTPException(status_code=404, detail="Not found")
    ensure_users_table(session)
    emails = []
    for m in body.members:
        email = m.email.strip().lower()
        if not re.match(r"^[^@\s]+@[^@\s]+\.[^@\s]+$", email):
            continue
        emails.append(email)
        session.exec(text(f"""
            INSERT INTO {T_USERS} (email_id, name, role, mob, is_aif, is_prospect)
            VALUES (:e, :n, :r, :m, TRUE, TRUE)
            ON CONFLICT (email_id) DO UPDATE SET name = EXCLUDED.name, role = EXCLUDED.role,
                mob = EXCLUDED.mob, is_aif = TRUE, is_prospect = TRUE
        """), params={"e": email, "n": m.name.strip()[:200], "r": "admin" if m.admin else "rm", "m": _mobile(m.mobile)})
    # Out of the team: no longer listed for sharing or reminders; their leads keep their owner.
    session.exec(text(f"""
        UPDATE {T_USERS} SET is_aif = FALSE, is_prospect = FALSE, role = 'user', mob = NULL
        WHERE NOT (LOWER(email_id) = ANY(:emails))
    """), params={"emails": emails})
    session.commit()
    return {"team": len(emails)}
