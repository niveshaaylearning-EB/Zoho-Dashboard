"""Outbound mail for the client flows on the Uploads page (confirmation / top-up / redemption).

The flows build a standard EmailMessage (HTML body, text alternative, PDF attachments) and hand
it to Mailer.send(). The transport is chosen by MAIL_TRANSPORT:

    zeptomail   Zoho ZeptoMail REST API (transactional mail; attachments supported)
                ZEPTOMAIL_TOKEN       Send Mail token of the Mail Agent (the "Zoho-enczapikey " prefix is optional)
                ZEPTOMAIL_API_URL     default https://api.zeptomail.in/v1.1/email (India DC; cpaas.zoho.in works too)
                ZEPTOMAIL_FROM_EMAIL  default BANK_MAIL_DEFAULT_SENDER, then BANK_MAIL_USERNAME; must be a verified sender
                ZEPTOMAIL_FROM_NAME   default "Niveshaay"
    smtp        MAIL_SERVER / MAIL_PORT with BANK_MAIL_USERNAME / BANK_MAIL_PASSWORD (Office 365 until Oct-2026)

When MAIL_TRANSPORT is unset, zeptomail is used if ZEPTOMAIL_TOKEN is set, otherwise smtp.

MAIL_ARCHIVE_BCC (optional, comma-separated): mailboxes blind-copied on every client mail so a
copy lands in Outlook again — ZeptoMail does not pass through the Office 365 mailbox, so nothing
is filed in its Sent Items any more. Login OTPs are never copied (send(..., archive=False)).
"""
import base64
import logging
import os
import smtplib
from email.message import EmailMessage
from email.utils import formataddr, getaddresses

import httpx

logger = logging.getLogger(__name__)

DEFAULT_ZEPTOMAIL_URL = "https://api.zeptomail.in/v1.1/email"


class MailNotConfigured(Exception):
    """The chosen transport lacks credentials; the caller turns this into a 500 for the UI."""


class Mailer:
    """One mail transport for a dispatch. Use as a context manager or call open()/close()."""

    def __init__(self):
        token = (os.getenv("ZEPTOMAIL_TOKEN") or "").strip()
        self.transport = (os.getenv("MAIL_TRANSPORT") or ("zeptomail" if token else "smtp")).strip().lower()
        self.from_name = (os.getenv("ZEPTOMAIL_FROM_NAME") or os.getenv("MAIL_FROM_NAME") or "Niveshaay").strip()
        self._smtp = None

        if self.transport == "zeptomail":
            if not token:
                raise MailNotConfigured("ZeptoMail token (ZEPTOMAIL_TOKEN) is not configured on the server.")
            if token.lower().startswith("zoho-enczapikey "):
                token = token.split(" ", 1)[1].strip()
            self._token = token
            self.api_url = (os.getenv("ZEPTOMAIL_API_URL") or DEFAULT_ZEPTOMAIL_URL).strip()
            self.from_address = (os.getenv("ZEPTOMAIL_FROM_EMAIL") or os.getenv("BANK_MAIL_DEFAULT_SENDER")
                                 or os.getenv("BANK_MAIL_USERNAME") or "").strip()
            if not self.from_address:
                raise MailNotConfigured("ZeptoMail sender address (ZEPTOMAIL_FROM_EMAIL) is not configured on the server.")
        elif self.transport == "smtp":
            self.host = os.getenv("MAIL_SERVER", "smtp.office365.com")
            self.port = int(os.getenv("MAIL_PORT", "587"))
            self.user = os.getenv("BANK_MAIL_USERNAME")
            self.password = os.getenv("BANK_MAIL_PASSWORD")
            if not self.user or not self.password:
                raise MailNotConfigured("SMTP credentials (BANK_MAIL_USERNAME/BANK_MAIL_PASSWORD) are not configured on the server.")
            self.from_address = self.user
        else:
            raise MailNotConfigured(f"Unknown MAIL_TRANSPORT {self.transport!r} (use zeptomail or smtp).")

    @property
    def from_header(self) -> str:
        return formataddr((self.from_name, self.from_address))

    def open(self):
        if self.transport == "smtp" and self._smtp is None:
            self._smtp = smtplib.SMTP(self.host, self.port)
            self._smtp.starttls()
            self._smtp.login(str(self.user), str(self.password))
        return self

    def close(self) -> None:
        if self._smtp is not None:
            try:
                self._smtp.quit()
            except Exception:
                pass
            self._smtp = None

    def __enter__(self):
        return self.open()

    def __exit__(self, *exc):
        self.close()

    def send(self, msg: EmailMessage, archive: bool = True) -> None:
        """Deliver one message; raises on failure so the caller can count it.
        archive=True adds the MAIL_ARCHIVE_BCC mailboxes as blind copies (not for OTPs)."""
        if archive:
            extra = [a for a in archive_bcc() if a.lower() not in {x.lower() for _, x in getaddresses(
                [msg["To"] or "", msg["Cc"] or "", msg["Bcc"] or ""])}]
            if extra:
                existing = [a for _, a in getaddresses([msg["Bcc"] or ""]) if a]
                del msg["Bcc"]
                msg["Bcc"] = ", ".join(existing + extra)
        if self.transport == "smtp":
            self.open()
            self._smtp.send_message(msg)
            return
        payload = zeptomail_payload(msg, self.from_address, self.from_name)
        r = httpx.post(self.api_url, json=payload, timeout=60, headers={
            "Authorization": "Zoho-enczapikey " + self._token,
            "Accept": "application/json",
            "Content-Type": "application/json",
        })
        if r.status_code >= 400:
            raise RuntimeError(f"ZeptoMail {r.status_code}: {_zeptomail_error(r)}")


def archive_bcc() -> list:
    return [a.strip() for a in (os.getenv("MAIL_ARCHIVE_BCC") or "").split(",") if a.strip()]


def _recipients(header_value) -> list:
    return [{"email_address": ({"address": addr, "name": name} if name else {"address": addr})}
            for name, addr in getaddresses([header_value or ""]) if addr]


def zeptomail_payload(msg: EmailMessage, from_address: str, from_name: str) -> dict:
    """Translate an EmailMessage (alternative HTML/text + attachments) into ZeptoMail's JSON."""
    payload = {
        "from": {"address": from_address, "name": from_name},
        "to": _recipients(msg["To"]),
        "subject": msg["Subject"] or "",
    }
    cc = _recipients(msg["Cc"]) if msg["Cc"] else []
    if cc:
        payload["cc"] = cc
    bcc = _recipients(msg["Bcc"]) if msg["Bcc"] else []
    if bcc:
        payload["bcc"] = bcc
    if msg["Reply-To"]:
        payload["reply_to"] = [r["email_address"] for r in _recipients(msg["Reply-To"])]
    html = msg.get_body(preferencelist=("html",))
    text = msg.get_body(preferencelist=("plain",))
    if html is not None:
        payload["htmlbody"] = html.get_content()
    if text is not None:
        payload["textbody"] = text.get_content()
    attachments = []
    for part in msg.iter_attachments():
        attachments.append({
            "name": part.get_filename() or "attachment",
            "mime_type": part.get_content_type(),
            "content": base64.b64encode(part.get_payload(decode=True)).decode("ascii"),
        })
    if attachments:
        payload["attachments"] = attachments
    return payload


def _zeptomail_error(r: httpx.Response) -> str:
    try:
        body = r.json()
        err = body.get("error") or body.get("data") or {}
        if isinstance(err, dict):
            details = err.get("details") or []
            if details and isinstance(details, list):
                return "; ".join(f"{d.get('target', '')}: {d.get('message', '')}".strip(": ") for d in details)
            return err.get("message") or body.get("message") or r.text[:200]
        return body.get("message") or r.text[:200]
    except Exception:
        return r.text[:200]
