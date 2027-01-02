"""Lead journey (follow-up history with 30-minute slots), the final actions (Confirm / Not
Interested / Transfer to AIF / Revive), and owner -> teammate sharing.

Booking a follow-up:
  * meeting_mode is Call, Online or In-Person; an in-person meeting needs the city and state
    (the Physical Meetings page lists these) and may carry a venue;
  * the prospect is told on WhatsApp straight away that the meeting is scheduled
    (messages.client_schedule_confirmation), unless notify_client is false;
  * 30 minutes before the slot both the RM and the prospect get a reminder (reminders.py).

A 'Subscribed' follow-up ("Confirmed" in the UI) closes the lead here and puts it on the CRM's
Confirmed list. Nothing is sent anywhere else: no AIF dashboard tranche or onboarding entry, and no
welcome message to the prospect.
"""
import logging
import re
import threading
from datetime import date, datetime
from email.message import EmailMessage
from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlmodel import Session, text

import aif_transfer_email
import crm_settings
import handlers
import messages
import partner
import reminders
import subscriber_check
import whatsapp_utils
from auth_utils import get_current_user
from database import engine, get_session
from mailer import Mailer, MailNotConfigured
from exports import STATUS_LABEL, Col, Sheet, as_date, as_datetime, build_workbook, fmt_phone, mode_label, slot_12h, slug, stamp, xlsx_response
from prospect_db import (ENTRY_KINDS, OUTCOME_STATUSES, SCHEMA, SLOT_STARTS, T_ACCESS, T_CLIENTS, T_JOURNEY, T_USERS,
                         TERMINAL_STATUSES, TRANSFERRED_AIF, accessible_owner_emails, clean_text, client_row, ensure_prospect_tables,
                         norm_mode, norm_temperature, require_client_access, require_client_owner, slot_label,
                         sync_follow_up_reminder)

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/prospects", tags=["journey"], dependencies=[Depends(get_current_user)])

# Statuses recorded without a meeting date / slot but which keep (or make) the lead open.
NOTE_ONLY_STATUSES = {"Revived"}


def _parse_date(value) -> date:
    try:
        return datetime.strptime(str(value), "%Y-%m-%d").date()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid date; expected YYYY-MM-DD")


def _remind_now() -> None:
    try:
        with Session(engine) as s:
            reminders.run_check(s)
    except Exception:
        logger.exception("Immediate follow-up reminder check failed")


def _notify_client_scheduled(entry_id: int, client: dict, d: date, slot: str, mode: str, venue, city, state,
                             booked_by: str, link: Optional[str] = None) -> None:
    """Background: tell the prospect the meeting is booked; record when it went out."""
    try:
        with Session(engine) as s:
            rm = handlers.contact_for(s, client.get("handled_by"), client.get("owner_email"), booked_by)
            text_msg = messages.client_schedule_confirmation(
                client_name=client.get("name"), rm_name=rm["name"], rm_phone=rm["phone"], meeting_date=d,
                time_slot=slot, mode=mode, venue=venue, city=city, state=state, link=link)
            if whatsapp_utils.send_whatsapp_text(client.get("contact"), text_msg):
                s.exec(text(f"UPDATE {T_JOURNEY} SET client_notified_at = NOW() WHERE id = :id"), params={"id": entry_id})
                s.commit()
    except Exception:
        logger.exception("Client schedule confirmation failed for journey entry %s", entry_id)


class JourneyEntryCreate(BaseModel):
    entry_kind: Optional[str] = None              # meeting | call | outcome | note (omitted by older clients: a booking)
    follow_up_status: Optional[str] = ""          # call / outcome: Interested | Call Back | Not Reachable | Not Interested
    message: str
    follow_up_date: Optional[str] = None          # meeting: the slot's date; call: an optional date-only "call back on"
    time_slot: Optional[str] = None
    meeting_mode: Optional[str] = "Call"          # Call | Online | In-Person
    meeting_city: Optional[str] = None            # In-Person only
    meeting_state: Optional[str] = None           # In-Person only
    meeting_venue: Optional[str] = None           # In-Person, optional
    meeting_link: Optional[str] = None            # Online: Zoom / Google Meet link, sent to the prospect
    notify_client: bool = True                    # WhatsApp the prospect that the meeting is booked
    outcome_for: Optional[int] = None             # outcome: the meeting entry it answers
    lead_temperature: Optional[str] = None        # call / outcome: the lead's temperature now (updates the lead)
    expected_investment_date: Optional[str] = None  # call / outcome: YYYY-MM-DD sets, '' clears, omitted leaves as is


class CloseBody(BaseModel):
    decision: str                                 # 'confirm' | 'not_interested' | 'transfer_aif' | 'revive'
    note: Optional[str] = Field(default=None, max_length=2000)   # the AIF link accepts up to 2000 characters
    # Transfer to AIF only: who gets the e-mail this time (default: the saved list), and (admin) save it as the list.
    aif_emails: Optional[List[str]] = Field(default=None, max_length=50)
    save_aif_emails: bool = False
    # Confirm / Not interested only: an optional date to follow up again (YYYY-MM-DD, today or later). It is
    # kept on the closing entry and shows as the lead's next follow-up, in Due / Overdue and the daily plan.
    follow_up_date: Optional[str] = Field(default=None, max_length=10)


class FollowUpDoneBody(BaseModel):
    note: Optional[str] = Field(default=None, max_length=2000)


@router.get("/journey/slots")
def slot_availability(date_str: str = Query(..., alias="date"), session: Session = Depends(get_session),
                      user: dict = Depends(get_current_user)):
    ensure_prospect_tables(session)
    d = _parse_date(date_str)
    rows = session.exec(text(f"""
        SELECT j.time_slot, j.client_id, c.name, c.owner_email
        FROM {T_JOURNEY} j LEFT JOIN {T_CLIENTS} c ON c.id = j.client_id
        WHERE j.follow_up_date = :d
    """), params={"d": d}).all()
    owners = accessible_owner_emails(session, user)
    booked = {}
    for slot, cid, cname, owner in rows:
        visible = owners is None or ((owner or "").strip().lower() in owners)
        booked[slot] = {"client_id": cid if visible else None, "client_name": cname if visible else "another lead"}
    return {"date": str(d), "slots": [{
        "slot": s, "label": slot_label(s), "booked": s in booked,
        "booked_by": booked.get(s, {}).get("client_name"), "booked_client_id": booked.get(s, {}).get("client_id"),
    } for s in SLOT_STARTS]}


def _kind_of(d: dict) -> str:
    """Older rows have no entry_kind: read it off the row."""
    if d.get("entry_kind"):
        return d["entry_kind"]
    st = d.get("follow_up_status") or ""
    if st in TERMINAL_STATUSES:
        return "close"
    if st in NOTE_ONLY_STATUSES:
        return "revive"
    return "meeting" if d.get("follow_up_date") else "note"


def _serialize_entry(r) -> dict:
    d = dict(r)
    d["follow_up_date"] = str(d["follow_up_date"]) if d.get("follow_up_date") else None
    d["expected_investment_date"] = str(d["expected_investment_date"]) if d.get("expected_investment_date") else None
    d["created_at"] = str(d["created_at"]) if d.get("created_at") else None
    d["client_notified_at"] = str(d["client_notified_at"]) if d.get("client_notified_at") else None
    d["slot_label"] = slot_label(d["time_slot"]) if (d.get("time_slot") or "") in SLOT_STARTS else d.get("time_slot")
    d["meeting_mode"] = d.get("meeting_mode") or ("Call" if d.get("follow_up_date") else None)
    d["entry_kind"] = _kind_of(d)
    return d


def _serialize_client(c) -> dict:
    d = dict(c)
    for k in ("created_at", "expected_investment_date"):
        if d.get(k):
            d[k] = str(d[k])
    return d


def _current_status(session: Session, client_id: int) -> Optional[str]:
    row = session.exec(text(f"SELECT follow_up_status FROM {T_JOURNEY} WHERE client_id = :c AND COALESCE(follow_up_status, '') <> '' "
                            f"ORDER BY created_at DESC, id DESC LIMIT 1"), params={"c": client_id}).first()
    return row[0] if row else None


@router.get("/{client_id}/journey")
def get_journey(client_id: int, session: Session = Depends(get_session), user: dict = Depends(get_current_user)):
    ensure_prospect_tables(session)
    client = client_row(session, client_id)
    if not client:
        raise HTTPException(status_code=404, detail="Prospective lead not found")
    require_client_access(session, user, dict(client))
    rows = session.exec(text(f"""
        SELECT j.id, j.follow_up_status, j.message, j.follow_up_date, j.time_slot, j.created_by, j.created_at,
               j.meeting_mode, j.meeting_city, j.meeting_state, j.meeting_venue, j.meeting_link, j.client_notified_at,
               j.entry_kind, j.outcome_for, j.lead_temperature, j.expected_investment_date,
               (SELECT o.id FROM {T_JOURNEY} o WHERE o.outcome_for = j.id ORDER BY o.id DESC LIMIT 1) AS outcome_id,
               (SELECT o.follow_up_status FROM {T_JOURNEY} o WHERE o.outcome_for = j.id ORDER BY o.id DESC LIMIT 1) AS outcome_status
        FROM {T_JOURNEY} j WHERE j.client_id = :c
        ORDER BY j.created_at DESC, j.id DESC
    """), params={"c": client_id}).mappings().all()
    current = _current_status(session, client_id)
    return {"client": {**_serialize_client(client), "current_status": current, **subscriber_check.for_lead(session, client_id, current)},
            "entries": [_serialize_entry(r) for r in rows]}


KIND_LABEL = {"meeting": "Meeting booked", "call": "Call logged", "outcome": "Meeting outcome", "note": "Note",
              "close": "Lead closed", "revive": "Lead revived"}
SOURCE_LABEL = {"portal": "Added in the CRM", "upload": "Excel / CSV upload", "whatsapp": "WhatsApp", "partner": "From AIF team",
                "website": "Website forms", "whatsapp_chat": "Transferred from WhatsApp",
                "email_chat": "Transferred from Email"}


@router.get("/{client_id}/export")
def export_lead(client_id: int, session: Session = Depends(get_session), user: dict = Depends(get_current_user)):
    """One lead with its whole journey as an Excel file (two sheets)."""
    data = get_journey(client_id, session, user)
    c, entries = data["client"], data["entries"]
    status = c.get("current_status")
    lead_sheet = ("pairs", "Lead", [("Lead", [
        ("Name", c.get("name")), ("Phone", fmt_phone(c.get("contact"))), ("Email", clean_text(c.get("email"))),
        ("City", clean_text(c.get("city"))), ("State", clean_text(c.get("state"))), ("Handled by", c.get("handled_by")),
        ("Temperature", c.get("lead_temperature")), ("Lead type", c.get("lead_type")), ("Category", c.get("category_interest")),
        ("Status", STATUS_LABEL.get(status, status) or "No follow-up yet"), ("Expected investment", as_date(c.get("expected_investment_date"))),
        ("Professional background", c.get("professional_background")), ("Reference", clean_text(c.get("referred_by"))),
        ("Notes", clean_text(c.get("remarks"))),
        ("Added on", as_datetime(c.get("created_at"))), ("Source", SOURCE_LABEL.get(c.get("source"), c.get("source") or "")),
    ])])
    journey = Sheet("Journey", entries, [
        Col("Added on", "created_at", 16, "datetime"), Col("Entry", "entry_kind", 16, get=lambda e: KIND_LABEL.get(e.get("entry_kind"), "Note")),
        Col("Date", "follow_up_date", 12, "date"), Col("Time", "time_slot", 10, get=lambda e: slot_12h(e.get("time_slot"))),
        Col("Mode", "meeting_mode", 11, get=lambda e: mode_label(e.get("meeting_mode")) if e.get("follow_up_date") else ""),
        Col("Status", "follow_up_status", 15, "status"), Col("Temperature", "lead_temperature", 12, "temp"),
        Col("Expected investment", "expected_investment_date", 18, "date"), Col("Notes", "message", 50, "wrap"),
        Col("Venue / link", "meeting_venue", 30, get=lambda e: ", ".join(x for x in (e.get("meeting_venue"), e.get("meeting_city"), e.get("meeting_state")) if x) or (e.get("meeting_link") or "")),
        Col("By", "created_by", 26), Col("Prospect notified", "client_notified_at", 16, get=lambda e: "Yes" if e.get("client_notified_at") else "No"),
    ])
    info = [("Exported on", datetime.now()), ("Exported by", handlers.name_for_user(user["email_id"], user.get("name"))),
            ("Lead", c.get("name")), ("Journey entries", len(entries))]
    return xlsx_response(build_workbook([lead_sheet, journey], info), f"Niveshaay-CRM-{slug(c.get('name'))}-{stamp()}.xlsx")


def _validate_booking(body: JourneyEntryCreate):
    """Date, slot, mode and the mode's details for a meeting booked from the portal."""
    d = _parse_date(body.follow_up_date)
    if d < date.today():
        raise HTTPException(status_code=400, detail="Follow-up date must be today or a future date")
    slot = (body.time_slot or "").strip()
    if slot not in SLOT_STARTS:
        raise HTTPException(status_code=400, detail="Invalid time slot")
    mode = norm_mode(body.meeting_mode) or "Call"
    venue = city = state = link = None
    if mode == "In-Person":
        city = (body.meeting_city or "").strip() or None
        state = (body.meeting_state or "").strip() or None
        venue = (body.meeting_venue or "").strip() or None
        if not city or not state:
            raise HTTPException(status_code=400, detail="City and State are required for an in-person meeting")
    elif mode == "Online":
        link = (body.meeting_link or "").strip() or None
        if not link:
            raise HTTPException(status_code=400, detail="Paste the Zoom / Google Meet link for an online meeting; it is sent to the prospect")
        if not re.match(r"^(https?://|meet\.google\.com|zoom\.us|teams\.|[a-z0-9.-]+\.[a-z]{2,}/)", link, re.I):
            raise HTTPException(status_code=400, detail="That does not look like a meeting link")
        if not link.lower().startswith("http"):
            link = "https://" + link
    return d, slot, mode, city, state, venue, link


def _pending_meeting_or_400(session: Session, client_id: int, entry_id: Optional[int]) -> int:
    """The booked meeting an outcome answers: must belong to this lead, have a date, and have no outcome yet."""
    if not entry_id:
        raise HTTPException(status_code=400, detail="Which meeting is this the outcome of? (outcome_for is required)")
    row = session.exec(text(f"SELECT id, follow_up_date FROM {T_JOURNEY} WHERE id = :i AND client_id = :c"),
                       params={"i": entry_id, "c": client_id}).first()
    if not row or not row[1]:
        raise HTTPException(status_code=400, detail="That meeting was not found on this lead")
    if session.exec(text(f"SELECT 1 FROM {T_JOURNEY} WHERE outcome_for = :i LIMIT 1"), params={"i": entry_id}).first():
        raise HTTPException(status_code=409, detail="An outcome is already recorded for that meeting")
    return row[0]


UNCHANGED = object()   # "leave the lead's expected investment date as it is"


def _add_entry(session: Session, user: dict, client: dict, body: JourneyEntryCreate) -> dict:
    client_id = client["id"]
    message = (body.message or "").strip()
    if not message:
        raise HTTPException(status_code=400, detail="Message / notes is required")
    status_val = (body.follow_up_status or "").strip()
    kind = (body.entry_kind or "").strip().lower()
    if not kind:   # older callers: a closing status, a revive, otherwise a booking
        kind = "close" if status_val in TERMINAL_STATUSES else "revive" if status_val in NOTE_ONLY_STATUSES else "meeting"
    if kind not in ENTRY_KINDS:
        raise HTTPException(status_code=400, detail="entry_kind must be meeting, call, outcome or note")
    d = slot = None
    mode = venue = city = state = link = None
    outcome_for = temperature = None
    expected = UNCHANGED
    if kind == "meeting":
        d, slot, mode, city, state, venue, link = _validate_booking(body)
    elif kind in ("call", "outcome", "note"):
        if kind != "note" and status_val not in OUTCOME_STATUSES:
            raise HTTPException(status_code=400, detail="Pick an outcome: Interested, Call Back, Not Reachable or Not Interested")
        if kind == "outcome":
            outcome_for = _pending_meeting_or_400(session, client_id, body.outcome_for)
        elif kind == "call" and (body.follow_up_date or "").strip() and status_val not in TERMINAL_STATUSES:
            d = _parse_date(body.follow_up_date)         # a date-only "call back on": no slot, nothing sent to the prospect
            if d < date.today():
                raise HTTPException(status_code=400, detail="The call-back date must be today or a future date")
            mode = "Call"
        if (body.lead_temperature or "").strip():
            temperature = norm_temperature(body.lead_temperature)
            if not temperature:
                raise HTTPException(status_code=400, detail="Temperature must be Hot, Warm or Cold")
        if body.expected_investment_date is not None:
            expected = _parse_date(body.expected_investment_date) if body.expected_investment_date.strip() else None
            if expected and expected < date.today():
                raise HTTPException(status_code=400, detail="The expected investment date must be today or later")
    elif kind == "close":
        if status_val not in TERMINAL_STATUSES:
            raise HTTPException(status_code=400, detail="A closing entry needs the status Subscribed, Not Interested or Transferred to AIF")
        if (body.follow_up_date or "").strip():
            # Confirm / Not interested with a date to follow up again: date only, nothing sent to the prospect.
            if status_val not in ("Subscribed", "Not Interested"):
                raise HTTPException(status_code=400, detail="A follow-up date can only be set when confirming or marking not interested")
            d = _parse_date(body.follow_up_date)
            if d < date.today():
                raise HTTPException(status_code=400, detail="The follow-up date must be today or a future date")
            mode = "Call"
    try:
        new_id = session.exec(text(f"""
            INSERT INTO {T_JOURNEY} (client_id, follow_up_status, message, follow_up_date, time_slot, created_by,
                                     meeting_mode, meeting_city, meeting_state, meeting_venue, meeting_link,
                                     entry_kind, outcome_for, lead_temperature, expected_investment_date)
            VALUES (:c, :st, :msg, :d, :s, :by, :mode, :city, :state, :venue, :link, :kind, :ofor, :temp, :exp) RETURNING id
        """), params={"c": client_id, "st": status_val, "msg": message, "d": d, "s": slot, "by": user["email_id"],
                      "mode": mode, "city": city, "state": state, "venue": venue, "link": link, "kind": kind,
                      "ofor": outcome_for, "temp": temperature, "exp": None if expected is UNCHANGED else expected}).first()[0]
        sets, params = ["last_contact_date_time = NOW()"], {"c": client_id}
        if temperature:
            sets.append("lead_temperature = :temp")
            params["temp"] = temperature
        if expected is not UNCHANGED:
            sets.append("expected_investment_date = :exp")
            params["exp"] = expected
        session.exec(text(f"UPDATE {T_CLIENTS} SET {', '.join(sets)} WHERE id = :c"), params=params)
        sync_follow_up_reminder(session, client_id)
        if outcome_for:
            reminders.mark_outcome_answered(session, outcome_for, new_id)
        session.commit()
    except HTTPException:
        raise
    except Exception:
        session.rollback()
        logger.exception("Failed to add journey entry")
        raise HTTPException(status_code=500, detail="Failed to add journey entry")

    client_notified = None
    if slot:
        # Tell the prospect the meeting is booked (its own thread, so the response is never blocked).
        if body.notify_client and whatsapp_utils.is_configured() and whatsapp_utils.normalize_number(client.get("contact")):
            threading.Thread(target=_notify_client_scheduled, daemon=True,
                             args=(new_id, dict(client), d, slot, mode, venue, city, state, user["email_id"], link)).start()
            client_notified = "queued"
        elif body.notify_client:
            client_notified = "skipped: no WhatsApp number" if not whatsapp_utils.normalize_number(client.get("contact")) \
                else "skipped: WhatsApp not configured"
        else:
            client_notified = "off"
        # A slot booked less than 30 minutes ahead would fall between two scheduled checks: check now.
        if reminders.enabled():
            threading.Thread(target=_remind_now, daemon=True).start()

    # A Confirmed lead stays in the CRM (Confirmed list); nothing is filed or sent elsewhere.
    return {"id": new_id, "entry_kind": kind,
            "client_notified": client_notified, "meeting_mode": mode, "lead_temperature": temperature,
            "expected_investment_date": None if expected in (UNCHANGED, None) else str(expected)}


def record_from_whatsapp(session: Session, user_email: str, client: dict, kind: str, status: str, message: str,
                         outcome_for: Optional[int] = None, temperature: Optional[str] = None,
                         expected: Optional[date] = None) -> dict:
    """lead_intake.py: an RM's WhatsApp reply becomes an outcome (or note) on the lead's journey."""
    body = JourneyEntryCreate(entry_kind=kind, follow_up_status=status or "", message=message, outcome_for=outcome_for,
                              lead_temperature=temperature, expected_investment_date=str(expected) if expected else None)
    return _add_entry(session, {"email_id": user_email}, client, body)


@router.post("/{client_id}/journey")
def add_journey_entry(client_id: int, body: JourneyEntryCreate, session: Session = Depends(get_session),
                      user: dict = Depends(get_current_user)):
    ensure_prospect_tables(session)
    client = client_row(session, client_id)
    if not client:
        raise HTTPException(status_code=404, detail="Prospective lead not found")
    require_client_owner(session, user, dict(client))
    return _add_entry(session, user, dict(client), body)


def aif_team_emails() -> list:
    """Where a lead handed over to the AIF team is mailed: the list saved in the dashboard (crm_settings.py),
    else AIF_TEAM_EMAIL, else the built-in default."""
    return crm_settings.emails("aif_transfer_emails")


def _email_aif_team(session: Session, client: dict, user: dict, who: str, reason: str, to: Optional[list] = None,
                    skip_entry: Optional[int] = None) -> str:
    """Mail the AIF team the lead's details and its recent journey (aif_transfer_email.py: branded HTML with a
    plain-text copy); the RM is copied and is the reply-to.
    reason: what was typed in the Transfer to AIF box ('' = none, no Reason block).
    to: the addresses picked in the Transfer to AIF box (default: the saved list).
    skip_entry: the journey entry the transfer itself just added (left out of the history).
    Returns 'sent' or why it was not sent (the transfer itself is already recorded)."""
    to = to if to is not None else aif_team_emails()
    if not to:
        return "not sent: no AIF team address (AIF_TEAM_EMAIL)"
    rows = session.exec(text(f"""
        SELECT created_at, follow_up_status, message, created_by FROM {T_JOURNEY}
        WHERE client_id = :c AND id <> :skip ORDER BY created_at DESC, id DESC LIMIT 10
    """), params={"c": client["id"], "skip": skip_entry or 0}).all()
    lead = dict(client)
    for k in ("city", "state", "email", "professional_background", "referred_by"):
        lead[k] = clean_text(lead.get(k))
    subject, plain, html = aif_transfer_email.build(lead, who, user["email_id"], reason,
                                                     [tuple(r) for r in rows])
    msg = EmailMessage()
    msg["Subject"] = subject
    msg["To"] = ", ".join(to)
    msg["Cc"] = user["email_id"]
    msg["Reply-To"] = user["email_id"]
    msg.set_content(plain)
    msg.add_alternative(html, subtype="html")
    try:
        Mailer().send(msg, archive=False)
        return "sent"
    except MailNotConfigured:
        return "not sent: mail is not set up for the CRM"
    except Exception as e:  # noqa: BLE001 — reported back to the person who transferred
        logger.exception("AIF transfer e-mail failed for lead %s", client.get("id"))
        return f"not sent: {str(e)[:160]}"


@router.post("/{client_id}/close")
def close_lead(client_id: int, body: CloseBody, session: Session = Depends(get_session),
               user: dict = Depends(get_current_user)):
    """The final action on a lead, all kept in the CRM with the lead's history:
      'confirm'       = Subscribed: listed on the Confirmed page (nothing goes to the AIF dashboard);
      'not_interested': shown greyed out on Not Interested;
      'transfer_aif'  : handed over to the AIF team — listed on Transferred to AIF, and the AIF team is
                        e-mailed the lead's details and recent history (the RM copied);
      'revive'        : reopens a Not Interested or transferred lead with a 'Revived' journey entry."""
    ensure_prospect_tables(session)
    client = client_row(session, client_id)
    if not client:
        raise HTTPException(status_code=404, detail="Prospective lead not found")
    require_client_owner(session, user, dict(client))
    decision = (body.decision or "").strip().lower()
    who = handlers.name_for_user(user["email_id"], user.get("name"))
    if decision == "confirm":
        status_val, default_note = "Subscribed", f"Confirmed for onboarding by {who}."
    elif decision in ("not_interested", "not-interested", "notinterested"):
        status_val, default_note = "Not Interested", f"Marked not interested by {who}."
    elif decision in ("transfer_aif", "transfer-aif", "aif"):
        status_val, default_note = TRANSFERRED_AIF, f"Transferred to the AIF team by {who}."
    elif decision == "revive":
        if _current_status(session, client_id) not in ("Not Interested", TRANSFERRED_AIF):
            raise HTTPException(status_code=400, detail="Only a lead marked Not Interested or transferred to AIF can be revived")
        status_val, default_note = "Revived", f"Revived by {who} — the lead is open again."
    else:
        raise HTTPException(status_code=400, detail="decision must be 'confirm', 'not_interested', 'transfer_aif' or 'revive'")
    note = (body.note or "").strip() or default_note
    follow_up = (body.follow_up_date or "").strip() or None
    if follow_up and status_val not in ("Subscribed", "Not Interested"):
        raise HTTPException(status_code=400, detail="A follow-up date can only be set when confirming or marking not interested")
    aif_to = None
    if status_val == TRANSFERRED_AIF and body.aif_emails is not None:
        # Checked before anything is recorded, so a typo does not leave a half-done transfer.
        try:
            aif_to = crm_settings.check_emails(body.aif_emails, user.get("email_id"))
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e))
        if body.save_aif_emails and user.get("role") != "admin":
            raise HTTPException(status_code=403, detail="Only an admin can save the e-mail list")
    result = _add_entry(session, user, dict(client),
                        JourneyEntryCreate(follow_up_status=status_val, message=note, follow_up_date=follow_up))
    result["status"] = status_val
    result["follow_up_date"] = follow_up
    if status_val == "Subscribed":
        # Is the lead in the subscriber file yet? Checked now, again daily and after each new file.
        result["subscriber_check"] = subscriber_check.check_lead_quietly(session, client_id)
    if status_val == TRANSFERRED_AIF:
        to = aif_to if aif_to is not None else aif_team_emails()
        result["aif_email"] = _email_aif_team(session, dict(client), user, who, (body.note or "").strip(), to,
                                              skip_entry=result.get("id"))
        result["aif_email_to"] = to
        if aif_to is not None and body.save_aif_emails:
            try:
                crm_settings.save_emails(session, "aif_transfer_emails", aif_to, user.get("email_id"))
                result["aif_emails_saved"] = True
            except Exception:
                session.rollback()
                logger.exception("Could not save the AIF e-mail list")
                result["aif_emails_saved"] = False
        # The AIF CRM gets the lead too (partner.py): pushed now, retried until it gets through.
        row_id = partner.record_transfer(engine, session, dict(client), note, who, user["email_id"])
        result["aif_link"] = "queued" if row_id and partner.connected() else "waiting" if row_id else "failed"
    return result


@router.post("/{client_id}/journey/{entry_id}/done")
def follow_up_done(client_id: int, entry_id: int, body: FollowUpDoneBody, session: Session = Depends(get_session),
                   user: dict = Depends(get_current_user)):
    """Tick off a follow-up that was asked for when the lead was confirmed / marked not interested: a note
    that answers it (outcome_for), so it leaves Due / Overdue and the daily plan. The lead's status stays."""
    ensure_prospect_tables(session)
    client = client_row(session, client_id)
    if not client:
        raise HTTPException(status_code=404, detail="Prospective lead not found")
    require_client_owner(session, user, dict(client))
    row = session.exec(text(f"""
        SELECT id, follow_up_date, follow_up_status, entry_kind FROM {T_JOURNEY} WHERE id = :i AND client_id = :c
    """), params={"i": entry_id, "c": client_id}).mappings().first()
    if not row or not row["follow_up_date"]:
        raise HTTPException(status_code=404, detail="That follow-up was not found on this lead")
    if _kind_of(dict(row)) != "close":
        raise HTTPException(status_code=400, detail="Only a follow-up set when the lead was closed is marked done here")
    who = handlers.name_for_user(user["email_id"], user.get("name"))
    message = (body.note or "").strip() or f"Follow-up done by {who}."
    try:
        new = session.exec(text(f"""
            INSERT INTO {T_JOURNEY} (client_id, follow_up_status, message, created_by, entry_kind, outcome_for)
            SELECT :c, '', :msg, :by, 'note', :ofor
            WHERE NOT EXISTS (SELECT 1 FROM {T_JOURNEY} o WHERE o.outcome_for = :ofor)
            RETURNING id
        """), params={"c": client_id, "msg": message, "by": user["email_id"], "ofor": entry_id}).first()
        if not new:
            session.rollback()
            raise HTTPException(status_code=409, detail="This follow-up is already marked done")
        session.exec(text(f"UPDATE {T_CLIENTS} SET last_contact_date_time = NOW() WHERE id = :c"), params={"c": client_id})
        sync_follow_up_reminder(session, client_id)
        session.commit()
    except HTTPException:
        raise
    except Exception:
        session.rollback()
        logger.exception("Failed to mark follow-up %s done", entry_id)
        raise HTTPException(status_code=500, detail="Failed to mark the follow-up done")
    return {"id": new[0], "entry_kind": "note", "outcome_for": entry_id}


@router.delete("/journey/{entry_id}")
def delete_journey_entry(entry_id: int, session: Session = Depends(get_session), user: dict = Depends(get_current_user)):
    ensure_prospect_tables(session)
    if user.get("role") != "admin":
        raise HTTPException(status_code=403, detail="Only an admin can delete journey entries")
    if not session.exec(text(f"SELECT id FROM {T_JOURNEY} WHERE id = :id"), params={"id": entry_id}).first():
        raise HTTPException(status_code=404, detail="Journey entry not found")
    session.exec(text(f"DELETE FROM {T_JOURNEY} WHERE id = :id"), params={"id": entry_id})
    session.commit()
    return {"message": "Journey entry deleted"}


# ---------- lead sharing: owner -> teammate (view only) ----------

class GrantBody(BaseModel):
    grantee_email: str


@router.get("/access")
def my_access(session: Session = Depends(get_session), user: dict = Depends(get_current_user)):
    ensure_prospect_tables(session)
    me = (user["email_id"] or "").strip().lower()
    rows = session.exec(text(f"""
        SELECT a.grantee_email, u.name, a.created_at
        FROM {T_ACCESS} a LEFT JOIN {T_USERS} u ON LOWER(u.email_id) = LOWER(a.grantee_email)
        WHERE LOWER(a.owner_email) = :me ORDER BY a.created_at
    """), params={"me": me}).all()
    return {"grants": [{"grantee_email": r[0], "name": handlers.canonical_name(r[0], r[1]), "granted_at": str(r[2])} for r in rows]}


@router.post("/access")
def grant_access(body: GrantBody, session: Session = Depends(get_session), user: dict = Depends(get_current_user)):
    ensure_prospect_tables(session)
    me = (user["email_id"] or "").strip().lower()
    grantee = (body.grantee_email or "").strip().lower()
    if not grantee:
        raise HTTPException(status_code=400, detail="grantee_email is required")
    if grantee == me:
        raise HTTPException(status_code=400, detail="You already have access to your own leads")
    if not session.exec(text(f"SELECT 1 FROM {T_USERS} WHERE LOWER(email_id) = :e AND COALESCE(is_aif, TRUE) = TRUE"),
                        params={"e": grantee}).first():
        raise HTTPException(status_code=400, detail="Grantee must be an AIF team member")
    session.exec(text(f"""
        INSERT INTO {T_ACCESS} (owner_email, grantee_email) VALUES (:o, :g)
        ON CONFLICT (LOWER(owner_email), LOWER(grantee_email)) DO NOTHING
    """), params={"o": me, "g": grantee})
    session.commit()
    return {"message": f"Access granted to {grantee}"}


@router.delete("/access/{grantee_email}")
def revoke_access(grantee_email: str, session: Session = Depends(get_session), user: dict = Depends(get_current_user)):
    ensure_prospect_tables(session)
    me = (user["email_id"] or "").strip().lower()
    session.exec(text(f"DELETE FROM {T_ACCESS} WHERE LOWER(owner_email) = :o AND LOWER(grantee_email) = :g"),
                 params={"o": me, "g": (grantee_email or "").strip().lower()})
    session.commit()
    return {"message": "Access revoked"}
