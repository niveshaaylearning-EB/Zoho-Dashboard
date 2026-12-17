"""Dashboard settings (crm_settings.py): who the Transfer to AIF e-mail goes to.

GET  /api/settings/aif-emails   anyone signed in (the Transfer to AIF box shows the list)
PUT  /api/settings/aif-emails   admin only: save the list for future transfers
"""
from typing import List

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlmodel import Session

import crm_settings
from auth_utils import get_current_user, require_admin
from database import get_session

router = APIRouter(prefix="/api/settings", tags=["settings"])
KEY = "aif_transfer_emails"


class EmailList(BaseModel):
    emails: List[str] = Field(default_factory=list, max_length=50)


def _out(user: dict) -> dict:
    d = crm_settings.describe(KEY)
    return {**d, "domain": crm_settings.domain_of(user.get("email_id")), "max": crm_settings.MAX_EMAILS,
            "can_save": user.get("role") == "admin"}


@router.get("/aif-emails")
def get_aif_emails(user: dict = Depends(get_current_user)):
    return _out(user)


@router.put("/aif-emails")
def save_aif_emails(body: EmailList, session: Session = Depends(get_session), user: dict = Depends(require_admin)):
    try:
        addresses = crm_settings.check_emails(body.emails, user.get("email_id"))
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    crm_settings.save_emails(session, KEY, addresses, user.get("email_id"))
    return {**_out(user), "message": "Saved"}
