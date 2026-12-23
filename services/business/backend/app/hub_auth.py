"""Who is asking (trusted-proxy mode).

The dashboard (apps/api) signs people in and checks they have the Business analysis section, then
forwards each request here on 127.0.0.1 with TRUSTED_PROXY_SECRET and who the user is (X-User-Email,
X-User-Name URL-encoded, X-User-Admin "1"/"0"). Nothing else gets in: no secret, no service.

Role: the dashboard's admin is "admin"; anyone else has the role of their ACTIVE account in the
Equity Business Dashboard's own users table (matched by e-mail), or "viewer" without one.
"""
import hmac
import threading
import time
from dataclasses import dataclass
from typing import Optional
from urllib.parse import unquote

from fastapi import HTTPException, Request

from app import db
from app.config import UPLOAD_ROLES, settings

_ROLE_TTL = 60.0
_role_cache: dict[str, tuple[float, Optional[tuple]]] = {}
_role_lock = threading.Lock()


@dataclass
class HubUser:
    email: str
    name: Optional[str]
    hub_admin: bool
    role: str
    nia_id: Optional[str]        # the matching Analyser account (active or not), for upload/audit rows
    nia_full_name: Optional[str]

    @property
    def can_upload(self) -> bool:
        return self.role in UPLOAD_ROLES


def secret_ok(value: Optional[str]) -> bool:
    secret = settings.trusted_proxy_secret
    return bool(secret) and isinstance(value, str) and hmac.compare_digest(value.encode(), secret.encode())


def _nia_account(email: str) -> Optional[tuple]:
    """(id, role, is_active, full_name) of the Analyser account with this e-mail, cached for a minute."""
    now = time.monotonic()
    with _role_lock:
        hit = _role_cache.get(email)
        if hit and hit[0] > now:
            return hit[1]
    with db.conn() as c:
        row = c.execute(
            f"SELECT id, role, is_active, full_name FROM {db.S}.users WHERE lower(email) = %s "
            "ORDER BY is_active DESC LIMIT 1", (email,)).fetchone()
    with _role_lock:
        _role_cache[email] = (now + _ROLE_TTL, row)
    return row


def current_user(request: Request) -> HubUser:
    """The signed-in dashboard user this request was forwarded for; 401 unless it came from the dashboard."""
    if not secret_ok(request.headers.get("x-internal-secret")):
        raise HTTPException(status_code=401, detail="Not authenticated")
    email = (request.headers.get("x-user-email") or "").strip().lower()
    if not email or "@" not in email:
        raise HTTPException(status_code=401, detail="Not authenticated")
    name = unquote(request.headers.get("x-user-name") or "").strip() or None
    hub_admin = request.headers.get("x-user-admin") == "1"
    acct = _nia_account(email)
    nia_id, nia_role, nia_active, nia_name = acct if acct else (None, None, False, None)
    role = "admin" if hub_admin else (nia_role if nia_active and nia_role else "viewer")
    return HubUser(email=email, name=name, hub_admin=hub_admin, role=role, nia_id=nia_id, nia_full_name=nia_name)


def require_roles(*roles: str):
    def dep(request: Request) -> HubUser:
        user = current_user(request)
        if user.role not in roles:
            raise HTTPException(status_code=403, detail="Insufficient permissions")
        return user
    return dep


def client_ip(request: Request) -> Optional[str]:
    fwd = request.headers.get("x-forwarded-for")
    if fwd:
        return fwd.split(",")[0].strip()[:50] or None
    return request.client.host if request.client else None
