"""Confirmed vs really subscribed (subscriber_check.py): the counts for the Confirmed page and Analytics,
and the admin's "Check now". Every count stays within what the signed-in person can see."""
from fastapi import APIRouter, Depends
from sqlmodel import Session

import subscriber_check as SC
from auth_utils import get_current_user, require_admin
from database import get_session

router = APIRouter(prefix="/api/subscriber-check", tags=["subscriber-check"], dependencies=[Depends(get_current_user)])


@router.get("/summary")
def summary(session: Session = Depends(get_session), user: dict = Depends(get_current_user)):
    return SC.summary(session, user)


@router.post("/run")
def run_now(session: Session = Depends(get_session), user: dict = Depends(require_admin)):
    """Check every confirmed lead against the subscriber file now (it also runs daily and after each upload)."""
    result = SC.run(session)
    return {"result": result, "summary": SC.summary(session, user)}
