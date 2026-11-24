import hmac
import secrets
from datetime import datetime, timedelta, timezone
from urllib.parse import unquote

import bcrypt
import jwt
from fastapi import Depends, HTTPException, Request, status
from fastapi.security import OAuth2PasswordBearer
from sqlalchemy.orm import Session

from .config import get_settings
from .db import get_db
from .enums import Role
from .models import User

# auto_error off: behind the Niveshaay app there is no bearer token at all (see signed_in_user).
oauth2 = OAuth2PasswordBearer(tokenUrl="/api/auth/otp/verify", auto_error=False)


def hash_password(pw: str) -> str:
    return bcrypt.hashpw(pw.encode(), bcrypt.gensalt()).decode()


def create_token(user: User) -> str:
    s = get_settings()
    payload = {"sub": str(user.id), "role": user.role, "exp": datetime.now(timezone.utc) + timedelta(minutes=s.access_token_minutes)}
    return jwt.encode(payload, s.secret_key, algorithm="HS256")


def _user_from_trusted_proxy(request: Request, db: Session, secret: str) -> User:
    """Behind the Niveshaay app: the app has already signed the user in (email + WhatsApp code) and
    checked they have the Distributor section. Trust only a request carrying the shared secret."""
    given = request.headers.get("x-internal-secret", "")
    if not given or not hmac.compare_digest(given.encode(), secret.encode()):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Not authenticated")
    login = (request.headers.get("x-user-email") or "").strip().lower()
    if not login:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Not authenticated")
    user = db.query(User).filter(User.email == login).first()
    if user is None:
        # First visit: create the Distributor account. The Niveshaay admin (sent as X-User-Admin
        # by the app) is admin here too; everyone else starts read-only (viewer) until the admin
        # raises their role in Settings -> Users.
        user = User(
            email=login,
            full_name=(unquote(request.headers.get("x-user-name") or "") or login.split("@")[0])[:200],
            password_hash=hash_password(secrets.token_urlsafe(32)),  # unusable: no password login
            role=Role.ADMIN if request.headers.get("x-user-admin") == "1" else Role.VIEWER,
            is_active=True,
        )
        db.add(user)
    # The app requires a verified WhatsApp number before anyone can reach this section.
    phone = (request.headers.get("x-user-phone") or "").strip() or None
    if phone and user.whatsapp_phone != phone:
        user.whatsapp_phone = phone
    if user.whatsapp_verified_at is None:
        user.whatsapp_verified_at = datetime.now(timezone.utc)
    user.last_login_at = datetime.now(timezone.utc)
    db.commit()
    db.refresh(user)
    if not user.is_active:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Your Distributor account is deactivated. Ask the admin.")
    return user


def signed_in_user(request: Request, token: str | None = Depends(oauth2), db: Session = Depends(get_db)) -> User:
    """A valid session, WhatsApp not yet required. Only for the profile and WhatsApp-verification endpoints."""
    proxy_secret = get_settings().trusted_proxy_secret
    if proxy_secret:
        return _user_from_trusted_proxy(request, db, proxy_secret)
    if not token:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Not authenticated", headers={"WWW-Authenticate": "Bearer"})
    try:
        payload = jwt.decode(token, get_settings().secret_key, algorithms=["HS256"])
    except jwt.PyJWTError:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid or expired token", headers={"WWW-Authenticate": "Bearer"})
    user = db.get(User, int(payload["sub"]))
    if not user or not user.is_active:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Inactive user")
    return user


WHATSAPP_REQUIRED = "Verify your WhatsApp number to continue"


def current_user(user: User = Depends(signed_in_user)) -> User:
    """Every data endpoint: the account must have a verified WhatsApp number."""
    if user.whatsapp_verified_at is None:
        raise HTTPException(status.HTTP_403_FORBIDDEN, WHATSAPP_REQUIRED)
    return user


def require(*roles: Role):
    """Dependency factory: admin always passes; otherwise the user's role must be listed."""

    def dep(user: User = Depends(current_user)) -> User:
        if user.role != Role.ADMIN and user.role not in roles:
            raise HTTPException(status.HTTP_403_FORBIDDEN, f"Requires role: {', '.join(roles) or 'admin'}")
        return user

    return dep


# Common role groups
can_manage = require(Role.MANAGER)
can_review = require(Role.COMPLIANCE, Role.MANAGER)
can_edit_pipeline = require(Role.MANAGER, Role.RM)
can_export = require(Role.MANAGER, Role.COMPLIANCE)
can_compliance = require(Role.COMPLIANCE)
