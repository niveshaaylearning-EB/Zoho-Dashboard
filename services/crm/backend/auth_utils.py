"""JWT helpers and auth dependencies for the Prospect Portal.

Identity comes from the AIF dashboard's user table (dash_data.data_users): the same e-mail and
role. Who may sign in is decided in access.py (admins and RMs always; other AIF team members
once an admin or RM grants them portal access). Tokens carry a portal-specific audience, so an
AIF dashboard token is never accepted here and vice versa, even when both share JWT_SECRET.
"""
from __future__ import annotations

import os
from datetime import datetime, timedelta, timezone
from typing import Optional

import jwt
from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

import hub_bridge

JWT_ALGORITHM = "HS256"
AUDIENCE = "prospect-portal"
JWT_EXP_MINUTES = int(os.getenv("JWT_EXP_MINUTES", "2880"))  # 2 days

ROLES = ("admin", "rm", "user")


def normalize_role(role: Optional[str]) -> str:
    r = (role or "user").strip().lower()
    return r if r in ROLES else "user"


def _secret() -> str:
    secret = os.getenv("PROSPECT_JWT_SECRET") or os.getenv("JWT_SECRET")
    if not secret:
        raise RuntimeError("PROSPECT_JWT_SECRET (or JWT_SECRET) is not set")
    return secret


_bearer = HTTPBearer(auto_error=False)


def create_access_token(sub: str, role: str, name: Optional[str] = None, expires_minutes: Optional[int] = None) -> str:
    now = datetime.now(timezone.utc)
    payload = {
        "sub": sub,
        "role": normalize_role(role),
        "name": name,
        "aud": AUDIENCE,
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(minutes=expires_minutes or JWT_EXP_MINUTES)).timestamp()),
    }
    return jwt.encode(payload, _secret(), algorithm=JWT_ALGORITHM)


def decode_token(token: str) -> dict:
    try:
        return jwt.decode(token, _secret(), algorithms=[JWT_ALGORITHM], audience=AUDIENCE)
    except jwt.ExpiredSignatureError:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Token expired")
    except jwt.InvalidTokenError:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid token")


def get_current_user(request: Request, credentials: Optional[HTTPAuthorizationCredentials] = Depends(_bearer)) -> dict:
    # Inside the Niveshaay dashboard: only requests the dashboard forwarded (after its own login and
    # CRM section check) are accepted, and a token of the CRM's own is never trusted.
    if hub_bridge.enabled():
        return hub_bridge.user_from_request(request)
    if credentials is None or credentials.scheme.lower() != "bearer":
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Not authenticated",
                            headers={"WWW-Authenticate": "Bearer"})
    payload = decode_token(credentials.credentials)
    email = payload.get("sub")
    if not email:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid token")
    return {"email_id": email, "role": normalize_role(payload.get("role")), "name": payload.get("name")}


def is_admin(user: dict) -> bool:
    return user.get("role") == "admin"


def is_manager(user: dict) -> bool:
    """Admins and RMs: may grant portal access to other AIF team members."""
    return user.get("role") in ("admin", "rm")


def require_admin(user: dict = Depends(get_current_user)) -> dict:
    if not is_admin(user):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Admin role required")
    return user


def require_manager(user: dict = Depends(get_current_user)) -> dict:
    if not is_manager(user):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Admin or RM role required")
    return user
