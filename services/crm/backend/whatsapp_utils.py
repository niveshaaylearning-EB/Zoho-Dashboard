"""Send WhatsApp messages through an Evolution API instance.

Configured via environment variables (read at call time so they can be changed
without a code deploy):
    EVOLUTION_API_URL   base URL of the Evolution API server (https://...)
    EVOLUTION_API_KEY   the instance API key
    EVOLUTION_INSTANCE  the instance name

If any of the three is missing the send helpers become no-ops (logged as a
warning) so the app keeps working without WhatsApp.
"""
import base64
import logging
import os
import re
import threading

import httpx

logger = logging.getLogger(__name__)


def _config():
    return (
        (os.getenv("EVOLUTION_API_URL") or "").strip().rstrip("/"),
        (os.getenv("EVOLUTION_API_KEY") or "").strip(),
        (os.getenv("EVOLUTION_INSTANCE") or "").strip(),
    )


def is_configured() -> bool:
    base, key, instance = _config()
    return bool(base and key and instance)


def normalize_number(raw) -> str | None:
    """Digits only; 10-digit numbers get the India country code (91) prefixed."""
    digits = re.sub(r"\D", "", str(raw or ""))
    if not digits:
        return None
    if len(digits) == 10:
        digits = "91" + digits
    return digits


def send_whatsapp_text(number, text: str) -> bool:
    base, key, instance = _config()
    if not (base and key and instance):
        logger.warning("Evolution API not configured (EVOLUTION_API_URL/KEY/INSTANCE); skipping WhatsApp message")
        return False
    num = normalize_number(number)
    if not num:
        logger.info("No valid WhatsApp number (%r); skipping", number)
        return False
    url = f"{base}/message/sendText/{instance}"
    headers = {"apikey": key}
    try:
        r = httpx.post(url, json={"number": num, "text": text}, headers=headers,
                       timeout=20, follow_redirects=True)
        if r.status_code >= 400:
            # Evolution API v1 payload shape as a fallback
            r = httpx.post(url, json={"number": num, "textMessage": {"text": text}},
                           headers=headers, timeout=20, follow_redirects=True)
        if r.status_code >= 400:
            logger.error("WhatsApp send to %s failed (%s): %s", num[:4] + "****", r.status_code, r.text[:300])
            return False
        return True
    except Exception:
        logger.exception("WhatsApp send failed")
        return False


def send_whatsapp_document(number, data: bytes, filename: str, caption: str = "", mimetype: str = "application/pdf") -> bool:
    """Send a file (PDF by default) with a caption, the way the daily plan goes out."""
    base, key, instance = _config()
    if not (base and key and instance):
        logger.warning("Evolution API not configured (EVOLUTION_API_URL/KEY/INSTANCE); skipping WhatsApp document")
        return False
    num = normalize_number(number)
    if not num:
        logger.info("No valid WhatsApp number (%r); skipping", number)
        return False
    url = f"{base}/message/sendMedia/{instance}"
    headers = {"apikey": key}
    media = base64.b64encode(data).decode("ascii")
    try:
        r = httpx.post(url, json={"number": num, "mediatype": "document", "mimetype": mimetype, "caption": caption,
                                  "media": media, "fileName": filename}, headers=headers, timeout=60, follow_redirects=True)
        if r.status_code >= 400:
            # Evolution API v1 payload shape as a fallback
            r = httpx.post(url, json={"number": num, "mediaMessage": {"mediatype": "document", "mimetype": mimetype, "caption": caption,
                                                                     "media": media, "fileName": filename}},
                           headers=headers, timeout=60, follow_redirects=True)
        if r.status_code >= 400:
            logger.error("WhatsApp document to %s failed (%s): %s", num[:4] + "****", r.status_code, r.text[:300])
            return False
        return True
    except Exception:
        logger.exception("WhatsApp document send failed")
        return False


def fetch_recent_messages(limit: int = 60) -> list:
    """The newest messages stored on the instance (any chat), newest first; [] when not configured or
    on error. Lets the CRM pick up leads by polling when no webhook can reach it."""
    base, key, instance = _config()
    if not (base and key and instance):
        return []
    try:
        r = httpx.post(f"{base}/chat/findMessages/{instance}", json={"limit": int(limit)}, headers={"apikey": key},
                       timeout=20, follow_redirects=True)
        if r.status_code >= 300:
            logger.warning("Evolution findMessages failed: %s %s", r.status_code, r.text[:200])
            return []
        data = r.json()
    except Exception as e:
        logger.warning("Evolution findMessages failed: %s", e)
        return []
    records = data.get("messages", {}).get("records") if isinstance(data, dict) else data
    return records if isinstance(records, list) else []


def send_whatsapp_text_async(number, text: str) -> None:
    """Fire-and-forget so API responses are never blocked on the WhatsApp gateway."""
    threading.Thread(target=send_whatsapp_text, args=(number, text), daemon=True).start()
