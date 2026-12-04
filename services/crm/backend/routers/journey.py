"""Lead journey (follow-up history with 30-minute slots), the final Confirm / Not Interested
action, and owner -> teammate sharing.

Booking a follow-up:
  * meeting_mode is Call, Online or In-Person; an in-person meeting needs the city and state
    (the Physical Meetings page lists these) and may carry a venue;
  * the prospect is told on WhatsApp straight away that the meeting is scheduled
    (messages.client_schedule_confirmation), unless notify_client is false;
  * 30 minutes before the slot both the RM and the prospect get a reminder (reminders.py).

A 'Subscribed' follow-up ("Confirmed" in the UI) also files the lead as a 'New' entry in the AIF
dashboard's current tranche (same database) and sends the client the onboarding notifications
(DoubleTick onboarding bot + welcome mail, see onboarding.py), which puts the lead on the AIF
dashboard's Onboarding tab. Once per lead; both are best-effort.
"""
import calendar
import logging
import re
import threading
from datetime import date, datetime
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel
from sqlmodel import Session, text

import handlers
import messages
import onboarding
import reminders
import whatsapp_utils
from auth_utils import get_current_user
from database import engine, get_session
from exports import STATUS_LABEL, Col, Sheet, as_date, as_datetime, build_workbook, fmt_phone, mode_label, slot_12h, slug, stamp, xlsx_response
from prospect_db import (ENTRY_KINDS, OUTCOME_STATUSES, SCHEMA, SLOT_STARTS, T_ACCESS, T_CLIENTS, T_JOURNEY, T_USERS,
                         TERMINAL_STATUSES, accessible_owner_emails, clean_text, client_row, ensure_prospect_tables,
                         norm_mode, norm_temperature, require_client_access, require_client_owner, slot_label,
                         sync_follow_up_reminder)

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/prospects", tags=["journey"], dependencies=[Depends(get_current_user)])

# Statuses recorded without a meeting date / slot but which keep (or make) the lead open.
NOTE_ONLY_STATUSES = {"Revived"}
T_TRANCHE = f"{SCHEMA}.data_tranche_entries"
TRANCHE_NEW_FUND = "niveshaayhedgehogsfund"


def _parse_date(value) -> date:
    try:
        return datetime.strptime(str(value), "%Y-%m-%d").date()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid date; expected YYYY-MM-DD")


def _period_for(d: date):
    """The AIF dashboard's tranche window containing d: 1..15 or 16..end of month."""
    if d.day <= 15:
        return date(d.year, d.month, 1), date(d.year, d.month, 15)
    return date(d.year, d.month, 16), date(d.year, d.month, calendar.monthrange(d.year, d.month)[1])


def _fund_display_name(session: Session, fund_code: str) -> str:
    try:
        row = session.exec(text("SELECT display_name FROM dash_data.fund_metadata WHERE fund_code = :c LIMIT 1"),
                           params={"c": fund_code}).first()
        return (row[0] if row and row[0] else None) or fund_code
    except Exception:
        session.rollback()
        return fund_code


def _already_subscribed(session: Session, client_id: int, exclude_entry_id: int) -> bool:
    """True when an earlier journey entry already marked this lead Subscribed (onboarding was sent then)."""
    return session.exec(text(
        f"SELECT 1 FROM {T_JOURNEY} WHERE client_id = :c AND follow_up_status = 'Subscribed' AND id <> :x LIMIT 1"
    ), params={"c": client_id, "x": exclude_entry_id}).first() is not None


def auto_add_tranche_entry(session: Session, prospect: dict, created_by: str) -> Optional[int]:
    """File a 'New' tranche entry for a lead that just subscribed (skipped if already filed)."""
    if not session.exec(text("SELECT to_regclass(:t) IS NOT NULL"), params={"t": T_TRANCHE}).one()[0]:
        return None
    has_pid = session.exec(text(
        "SELECT 1 FROM information_schema.columns WHERE table_schema = 'dash_data' AND table_name = 'data_tranche_entries' AND column_name = 'prospect_id'"
    )).first() is not None
    if has_pid:
        if session.exec(text(f"SELECT id FROM {T_TRANCHE} WHERE prospect_id = :p LIMIT 1"), params={"p": prospect["id"]}).first():
            return None
    start, end = _period_for(date.today())
    dup = session.exec(text(f"""
        SELECT id FROM {T_TRANCHE}
        WHERE entry_type = 'New' AND period_start = :ps AND LOWER(client_name) = LOWER(:name)
          AND COALESCE(LOWER(email), '') = COALESCE(LOWER(:email), '') LIMIT 1
    """), params={"ps": start, "name": prospect.get("name") or "", "email": prospect.get("email")}).first()
    if dup:
        return None
    cols = "period_start, period_end, entry_type, fund_code, client_name, handled_by, email, phone, created_by"
    vals = ":ps, :pe, 'New', :fund, :name, :hb, :email, :phone, :by"
    params = {"ps": start, "pe": end, "fund": TRANCHE_NEW_FUND, "name": prospect.get("name") or "—",
              "hb": prospect.get("handled_by"), "email": prospect.get("email"), "phone": prospect.get("contact"),
              "by": created_by}
    if has_pid:
        cols += ", prospect_id"
        vals += ", :pid"
        params["pid"] = prospect["id"]
    row = session.exec(text(f"INSERT INTO {T_TRANCHE} ({cols}) VALUES ({vals}) RETURNING id"), params=params).first()
    session.commit()
    return row[0]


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
    decision: str                                 # 'confirm' | 'not_interested' | 'revive'
    note: Optional[str] = None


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
    return {"client": {**_serialize_client(client), "current_status": _current_status(session, client_id)},
            "entries": [_serialize_entry(r) for r in rows]}


KIND_LABEL = {"meeting": "Meeting booked", "call": "Call logged", "outcome": "Meeting outcome", "note": "Note",
              "close": "Lead closed", "revive": "Lead revived"}
SOURCE_LABEL = {"portal": "Added in the CRM", "upload": "Excel / CSV upload", "whatsapp": "WhatsApp"}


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
        ("Professional background", c.get("professional_background")), ("Notes", clean_text(c.get("remarks"))),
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
    elif kind == "close" and status_val not in TERMINAL_STATUSES:
        raise HTTPException(status_code=400, detail="A closing entry needs the status Subscribed or Not Interested")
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

    tranche_entry_id = None
    onboarding_result = None
    if status_val == "Subscribed":
        try:
            tranche_entry_id = auto_add_tranche_entry(session, dict(client), user["email_id"])
        except Exception:
            session.rollback()
            logger.exception("Failed to auto-add subscribed lead %s to the tranche", client_id)
        # Onboarding notifications go out the first time a lead is marked Subscribed / Confirmed.
        try:
            if _already_subscribed(session, client_id, new_id):
                onboarding_result = {"message": "The welcome was already sent when this lead was first confirmed."}
            else:
                onboarding_result = onboarding.onboard(session, name=client["name"], email=client["email"],
                                                       phone=client["contact"], fund=_fund_display_name(session, TRANCHE_NEW_FUND),
                                                       handled_by=client["handled_by"], source="prospect",
                                                       prospect_id=client_id, created_by=user["email_id"],
                                                       welcome_only=True)
                onboarding_result.pop("lead", None)
        except Exception:
            session.rollback()
            logger.exception("Onboarding notifications failed for lead %s", client_id)
            onboarding_result = {"message": "Onboarding notifications failed; see the server log."}
    return {"id": new_id, "entry_kind": kind, "tranche_entry_id": tranche_entry_id, "onboarding": onboarding_result,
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


@router.post("/{client_id}/close")
def close_lead(client_id: int, body: CloseBody, session: Session = Depends(get_session),
               user: dict = Depends(get_current_user)):
    """The final action on a lead. 'confirm' = Subscribed: goes to the AIF dashboard (Onboarding tab +
    current tranche). 'not_interested': stays in the CRM, shown greyed out. 'revive': reopens a
    not-interested lead (e.g. the client comes back months later) with a 'Revived' journey entry."""
    ensure_prospect_tables(session)
    client = client_row(session, client_id)
    if not client:
        raise HTTPException(status_code=404, detail="Prospective lead not found")
    require_client_owner(session, user, dict(client))
    decision = (body.decision or "").strip().lower()
    who = handlers.name_for_user(user["email_id"], user.get("name"))
    if decision == "confirm":
        status_val, default_note = "Subscribed", f"Confirmed by {who} — sent to the AIF dashboard for onboarding."
    elif decision in ("not_interested", "not-interested", "notinterested"):
        status_val, default_note = "Not Interested", f"Marked not interested by {who}."
    elif decision == "revive":
        if _current_status(session, client_id) != "Not Interested":
            raise HTTPException(status_code=400, detail="Only a lead marked Not Interested can be revived")
        status_val, default_note = "Revived", f"Revived by {who} — the lead is open again."
    else:
        raise HTTPException(status_code=400, detail="decision must be 'confirm', 'not_interested' or 'revive'")
    note = (body.note or "").strip() or default_note
    result = _add_entry(session, user, dict(client), JourneyEntryCreate(follow_up_status=status_val, message=note))
    result["status"] = status_val
    return result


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
