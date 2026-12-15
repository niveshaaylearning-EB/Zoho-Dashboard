"""The sender's own Microsoft 365 mailbox, for "Email distributor".

Signed in once from the app (Microsoft's device sign-in: a code entered at microsoft.com/devicelogin), with
the company's Microsoft app (MS_TENANT_ID / MS_CLIENT_ID). The sign-in is kept in the database, encrypted
with SECRET_KEY, and is only accepted for the configured sender's own address. Messages are sent from that
mailbox through Microsoft Graph, so each one is in its Sent Items and replies come back to it.
"""

import base64
import hashlib
import logging
import threading
import time
from datetime import datetime, timezone

import httpx
import msal
from cryptography.fernet import Fernet, InvalidToken
from sqlalchemy.orm import Session

from ..config import get_settings
from ..models import AppSetting

log = logging.getLogger(__name__)
GRAPH = "https://graph.microsoft.com/v1.0"
SCOPES = ["Mail.Send", "Mail.ReadWrite", "User.Read"]  # ReadWrite: drafts, for attachments over 3 MB
SETTING_KEY = "direct_email_mailbox"  # never in governance.DEFAULT_SETTINGS; written here only, never audited
SMALL_ATTACHMENT = 3 * 1024 * 1024
CHUNK = 320 * 1024 * 10  # upload sessions take multiples of 320 KB

_lock = threading.Lock()
_pending: dict = {}  # the device sign-in in progress: user_code, verification_uri, expires_at, error


class MailboxError(RuntimeError):
    pass


def configured() -> bool:
    s = get_settings()
    return bool(s.ms_tenant_id and s.ms_client_id)


def _fernet() -> Fernet:
    return Fernet(base64.urlsafe_b64encode(hashlib.sha256(("ms-mailbox:" + get_settings().secret_key).encode()).digest()))


def _load(db: Session) -> dict:
    row = db.get(AppSetting, SETTING_KEY)
    return dict(row.value) if row and row.value else {}


def _store(db: Session, value: dict) -> None:
    row = db.get(AppSetting, SETTING_KEY)
    if row is None:
        db.add(AppSetting(key=SETTING_KEY, value=value))
    else:
        row.value = value


def _app(cache: msal.SerializableTokenCache) -> msal.PublicClientApplication:
    s = get_settings()
    return msal.PublicClientApplication(s.ms_client_id, authority=f"https://login.microsoftonline.com/{s.ms_tenant_id}",
                                        token_cache=cache)


def _cache(db: Session) -> msal.SerializableTokenCache:
    cache = msal.SerializableTokenCache()
    saved = _load(db).get("cache")
    if saved:
        try:
            cache.deserialize(_fernet().decrypt(saved.encode()).decode())
        except InvalidToken:
            log.warning("The saved mailbox sign-in can't be decrypted (SECRET_KEY changed?); connect the mailbox again")
    return cache


def _save_cache(db: Session, cache: msal.SerializableTokenCache, account: str | None = None) -> None:
    value = _load(db)
    value["cache"] = _fernet().encrypt(cache.serialize().encode()).decode()
    if account:
        value["account"], value["connected_at"] = account, datetime.now(timezone.utc).isoformat()
    _store(db, value)
    db.commit()


def status(db: Session, expected: str | None) -> dict:
    with _lock:
        pending = dict(_pending) if _pending else None
    if pending and pending.get("expires_at", 0) < time.time() and not pending.get("error"):
        pending = None
    value = _load(db)
    account = value.get("account")
    return {"configured": configured(), "connected": bool(account and value.get("cache") and account == (expected or "").lower()),
            "account": account, "connected_at": value.get("connected_at"),
            "pending": {k: pending[k] for k in ("user_code", "verification_uri", "error") if k in pending} if pending else None}


def disconnect(db: Session) -> None:
    _store(db, {})
    db.commit()


def start_sign_in(expected: str, session_factory) -> dict:
    """Starts Microsoft's device sign-in; a background thread waits for it and keeps the sign-in only if
    it is `expected`'s own mailbox. Returns the code to enter at the verification address."""
    if not configured():
        raise MailboxError("The Microsoft app is not set up (MS_TENANT_ID / MS_CLIENT_ID)")
    cache = msal.SerializableTokenCache()
    app = _app(cache)
    flow = app.initiate_device_flow(scopes=SCOPES)
    if "user_code" not in flow:
        raise MailboxError(f"Microsoft sign-in could not start: {flow.get('error_description', flow.get('error', ''))[:300]}")
    with _lock:
        _pending.clear()
        _pending.update(user_code=flow["user_code"], verification_uri=flow["verification_uri"],
                        expires_at=time.time() + int(flow.get("expires_in", 900)))

    def wait() -> None:
        result = app.acquire_token_by_device_flow(flow)
        error = None
        if "access_token" not in result:
            error = f"Sign-in failed: {result.get('error_description') or result.get('error')}"[:400]
        else:
            claims = result.get("id_token_claims") or {}
            who = (claims.get("preferred_username") or claims.get("email") or "").lower()
            if who != expected.lower():
                error = f"Signed in as {who or 'another account'}; sign in as {expected} instead"
            else:
                with session_factory() as db:
                    _save_cache(db, cache, who)
        with _lock:
            if _pending.get("user_code") == flow["user_code"]:
                if error:
                    _pending["error"] = error
                else:
                    _pending.clear()

    threading.Thread(target=wait, daemon=True, name="ms-mailbox-sign-in").start()
    return {"user_code": flow["user_code"], "verification_uri": flow["verification_uri"]}


class Mailbox:
    """Sends from the connected mailbox. One per batch (or test): reads the sign-in once, saves it if renewed."""

    def __init__(self, db: Session, expected: str):
        value = _load(db)
        if not configured():
            raise MailboxError("The Microsoft app is not set up (MS_TENANT_ID / MS_CLIENT_ID)")
        if value.get("account") != expected.lower() or not value.get("cache"):
            raise MailboxError(f"Connect the {expected} mailbox first")
        self.db, self.cache = db, _cache(db)
        self.app = _app(self.cache)
        self.http = httpx.Client(timeout=60)

    def _token(self) -> str:
        accounts = self.app.get_accounts()
        result = self.app.acquire_token_silent(SCOPES, account=accounts[0]) if accounts else None
        if self.cache.has_state_changed:
            _save_cache(self.db, self.cache)
            self.cache.has_state_changed = False
        if not result or "access_token" not in result:
            raise MailboxError("The mailbox sign-in has expired: connect the mailbox again")
        return result["access_token"]

    def _call(self, method: str, path: str, **kw) -> httpx.Response:
        for attempt in range(5):
            r = self.http.request(method, path if path.startswith("http") else f"{GRAPH}{path}",
                                  headers={"Authorization": f"Bearer {self._token()}"}, **kw)
            if r.status_code in (429, 503, 504) and attempt < 4:
                time.sleep(min(60, int(r.headers.get("Retry-After", "5") or 5)))
                continue
            if r.status_code >= 300:
                try:
                    err = r.json().get("error", {})
                    detail = f"{err.get('code', '')}: {err.get('message', '')}"
                except ValueError:
                    detail = r.text
                raise MailboxError(f"Microsoft returned {r.status_code} {detail}"[:400])
            return r
        raise MailboxError("Microsoft kept refusing (too many requests); try again later")

    def send(self, to: str, subject: str, html: str, attachment: tuple[str, str, bytes] | None,
             inline: list[tuple[str, str, str, bytes]] | None = None) -> str:
        """Sends one message; returns its id. attachment = (name, mime type, bytes); inline = pictures the
        HTML shows as cid:<content id>, [(content id, name, mime type, bytes)] (small, e.g. the signature logo)."""
        draft = self._call("POST", "/me/messages", json={
            "subject": subject, "body": {"contentType": "HTML", "content": html},
            "toRecipients": [{"emailAddress": {"address": to}}]}).json()
        mid = draft["id"]
        try:
            for cid, name, mime, data in inline or []:
                self._call("POST", f"/me/messages/{mid}/attachments", json={
                    "@odata.type": "#microsoft.graph.fileAttachment", "name": name, "contentType": mime,
                    "contentBytes": base64.b64encode(data).decode(), "isInline": True, "contentId": cid})
            self._attach_and_send(mid, attachment)
        except Exception:
            try:  # don't leave a half-made draft in the Drafts folder
                self._call("DELETE", f"/me/messages/{mid}")
            except Exception:  # noqa: BLE001
                pass
            raise
        return mid

    def _attach_and_send(self, mid: str, attachment: tuple[str, str, bytes] | None) -> None:
        if attachment:
            name, mime, data = attachment
            if len(data) <= SMALL_ATTACHMENT:
                self._call("POST", f"/me/messages/{mid}/attachments", json={
                    "@odata.type": "#microsoft.graph.fileAttachment", "name": name, "contentType": mime,
                    "contentBytes": base64.b64encode(data).decode()})
            else:
                url = self._call("POST", f"/me/messages/{mid}/attachments/createUploadSession", json={
                    "AttachmentItem": {"attachmentType": "file", "name": name, "size": len(data), "contentType": mime}}).json()["uploadUrl"]
                for start in range(0, len(data), CHUNK):
                    part = data[start:start + CHUNK]
                    r = self.http.put(url, content=part, headers={
                        "Content-Type": "application/octet-stream", "Content-Length": str(len(part)),
                        "Content-Range": f"bytes {start}-{start + len(part) - 1}/{len(data)}"})
                    if r.status_code >= 300:
                        raise MailboxError(f"Attachment upload failed ({r.status_code})")
        self._call("POST", f"/me/messages/{mid}/send")
