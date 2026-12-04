"""Incoming WhatsApp (Evolution API webhook) -> leads, and the intake status for the UI.

Register the webhook on the Evolution instance (Evolution Manager -> instance -> Webhook, or
POST /webhook/set/{instance}) with the URL
    https://<this app>/api/webhooks/evolution?token=<EVOLUTION_WEBHOOK_SECRET>
and the MESSAGES_UPSERT event. The token in the URL (or an `apikey` header with the same value)
authenticates the call.
"""
import logging
import os
from typing import Optional

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request
from sqlmodel import Session

import lead_intake
import messages
import whatsapp_utils
from auth_utils import get_current_user
from database import get_session

logger = logging.getLogger(__name__)
webhook_router = APIRouter(prefix="/api/webhooks", tags=["webhooks"])
router = APIRouter(prefix="/api/intake", tags=["intake"], dependencies=[Depends(get_current_user)])


def _secret() -> str:
    return (os.getenv("EVOLUTION_WEBHOOK_SECRET") or "").strip()


def _public_base(request: Request) -> str:
    base = str(request.base_url).rstrip("/")
    host = request.url.hostname or ""
    if base.startswith("http://") and host not in ("localhost", "127.0.0.1"):
        base = "https://" + base[len("http://"):]
    return base


@webhook_router.post("/evolution")
async def evolution_webhook(request: Request, session: Session = Depends(get_session),
                            token: Optional[str] = Query(None), apikey: Optional[str] = Header(default=None)):
    secret = _secret()
    if not secret:
        raise HTTPException(status_code=503, detail="WhatsApp lead intake is not configured (EVOLUTION_WEBHOOK_SECRET)")
    supplied = (token or apikey or "").strip()
    if supplied != secret:
        raise HTTPException(status_code=401, detail="Invalid webhook token")
    try:
        payload = await request.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Body must be JSON")
    results = []
    for message_id, sender, body in lead_intake.extract_text_messages(payload):
        try:
            results.append(lead_intake.handle_message(session, message_id, sender, body))
        except Exception:
            logger.exception("WhatsApp lead intake failed for message %s", message_id)
            session.rollback()
            results.append({"handled": False, "status": "error"})
    return {"received": len(results), "results": results}


@router.get("/status")
def intake_status(request: Request, session: Session = Depends(get_session), user: dict = Depends(get_current_user)):
    """What the signed-in RM needs to send leads from their phone (and, for admins, who else can)."""
    my_phone = lead_intake.handlers.user_phone(session, user.get("email_id"))
    return {
        "configured": whatsapp_utils.is_configured() and (bool(_secret()) or lead_intake.poll_seconds() > 0),
        "poll_seconds": lead_intake.poll_seconds(),
        "whatsapp_configured": whatsapp_utils.is_configured(),
        "secret_set": bool(_secret()),
        "intake_number": (os.getenv("EVOLUTION_INTAKE_NUMBER") or "").strip() or None,
        "webhook_url": f"{_public_base(request)}/api/webhooks/evolution?token=<EVOLUTION_WEBHOOK_SECRET>",
        "template": messages.INTAKE_TEMPLATE,
        "free_example": messages.INTAKE_FREE_EXAMPLE,
        "note": messages.INTAKE_REQUIRED_NOTE,
        "my_phone": my_phone,
        "my_phone_known": bool(my_phone),
        # admins see every team member who may send leads and whether their number is on file
        "senders": lead_intake.sender_roster(session) if user.get("role") == "admin" else None,
    }
