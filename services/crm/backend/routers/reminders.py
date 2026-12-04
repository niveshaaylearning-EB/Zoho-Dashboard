"""Reminder numbers (per signed-in user) and the follow-up reminder check."""
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel
from sqlmodel import Session

import daily_plan
import messages
import reminders
import whatsapp_utils
from auth_utils import get_current_user, require_admin
from database import get_session

router = APIRouter(prefix="/api/reminders", tags=["reminders"], dependencies=[Depends(get_current_user)])


class NumberBody(BaseModel):
    phone: str
    label: Optional[str] = None


def _me(user: dict) -> str:
    return (user.get("email_id") or "").strip().lower()


@router.get("/numbers")
def my_numbers(session: Session = Depends(get_session), user: dict = Depends(get_current_user)):
    base, key, instance = whatsapp_utils._config()
    return {"numbers": reminders.list_numbers(session, _me(user)),
            "whatsapp_configured": bool(base and key and instance),
            "enabled": reminders.enabled(), "lead_minutes": reminders.lead_minutes()}


@router.post("/numbers")
def add_number(body: NumberBody, session: Session = Depends(get_session), user: dict = Depends(get_current_user)):
    try:
        num = reminders.add_number(session, _me(user), body.phone, body.label)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return {"message": f"Reminders will also go to +{num}", "phone": num}


@router.delete("/numbers/{number_id}")
def remove_number(number_id: int, session: Session = Depends(get_session), user: dict = Depends(get_current_user)):
    if not reminders.remove_number(session, _me(user), number_id):
        raise HTTPException(status_code=404, detail="Number not found")
    return {"message": "Number removed"}


@router.post("/numbers/{number_id}/test")
def test_number(number_id: int, session: Session = Depends(get_session), user: dict = Depends(get_current_user)):
    row = next((n for n in reminders.list_numbers(session, _me(user)) if n["id"] == number_id), None)
    if not row:
        raise HTTPException(status_code=404, detail="Number not found")
    msg = messages.rm_test_reminder(reminders.lead_minutes())
    if not whatsapp_utils.send_whatsapp_text(row["phone"], msg):
        raise HTTPException(status_code=502, detail="WhatsApp send failed; check the Evolution API settings and the server log")
    return {"message": f"Test message sent to +{row['phone']}"}


@router.post("/run", dependencies=[Depends(require_admin)])
def run_now(session: Session = Depends(get_session)):
    """Admin: run every reminder check now (meeting reminders, meeting-over prompts, investment nudges,
    the morning plans in their window); only what has not been sent yet goes out."""
    return reminders.run_all(session)


@router.get("/daily-plan.pdf")
def my_daily_plan_pdf(session: Session = Depends(get_session), user: dict = Depends(get_current_user)):
    """My plan for today as the PDF the morning WhatsApp carries."""
    now = reminders.now_ist()
    data = daily_plan.render_pdf(daily_plan.plan_for(session, _me(user), now.date()), now.date(), now)
    return Response(content=data, media_type="application/pdf",
                    headers={"Content-Disposition": f'attachment; filename="Niveshaay-plan-{now.strftime("%d-%b-%Y")}.pdf"'})


@router.post("/daily-plan/test")
def my_daily_plan_test(session: Session = Depends(get_session), user: dict = Depends(get_current_user)):
    """Send me my plan for today on WhatsApp right now (what every RM gets at 9 AM)."""
    res = daily_plan.send_my_plan(session, _me(user))
    if res.get("status") == "no number on file":
        raise HTTPException(status_code=400, detail="Your mobile number is not on file; add it under Reminder numbers first")
    if res.get("status") == "send failed":
        raise HTTPException(status_code=502, detail="WhatsApp send failed; check the Evolution API settings and the server log")
    return res
