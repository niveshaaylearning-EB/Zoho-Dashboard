"""Physical (in-person) meetings: every journey entry booked with meeting_mode = In-Person, with
its city / state / venue, date and slot, within the caller's lead visibility. Feeds the Physical
Meetings page and its Excel export."""
from datetime import date, datetime
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlmodel import Session, text

import handlers
from auth_utils import get_current_user
from database import get_session
from exports import Col, Sheet, build_workbook, describe_filters, mode_label, stamp, xlsx_response
from prospect_db import SLOT_STARTS, T_CLIENTS, T_JOURNEY, accessible_owner_emails, ensure_prospect_tables, slot_label

router = APIRouter(prefix="/api/meetings", tags=["meetings"], dependencies=[Depends(get_current_user)])

LATEST_ID_EXPR = f"(SELECT j2.id FROM {T_JOURNEY} j2 WHERE j2.client_id = j.client_id ORDER BY j2.created_at DESC, j2.id DESC LIMIT 1)"


def _parse(d: Optional[str]) -> Optional[date]:
    if not d:
        return None
    try:
        return datetime.strptime(d, "%Y-%m-%d").date()
    except ValueError:
        raise HTTPException(status_code=400, detail="Dates must be YYYY-MM-DD")


@router.get("")
def list_meetings(session: Session = Depends(get_session), user: dict = Depends(get_current_user),
                  scope: str = Query("upcoming"),          # upcoming | past | all
                  date_from: Optional[str] = Query(None, alias="from"), date_to: Optional[str] = Query(None, alias="to"),
                  city: Optional[str] = None, state: Optional[str] = None, handler: Optional[str] = None,
                  search: Optional[str] = None, mode: str = "In-Person", limit: int = 2000):
    ensure_prospect_tables(session)
    where = ["j.follow_up_date IS NOT NULL", "j.time_slot IS NOT NULL"]
    params: dict = {}
    if mode and mode.lower() != "all":
        where.append("COALESCE(j.meeting_mode, 'Call') = :mode")
        params["mode"] = mode
    owners = accessible_owner_emails(session, user)
    if owners is not None:
        where.append("LOWER(COALESCE(c.owner_email, '')) = ANY(:owners)")
        params["owners"] = owners
    today = date.today()
    if scope == "upcoming":
        where.append("j.follow_up_date >= :today")
        params["today"] = today
    elif scope == "past":
        where.append("j.follow_up_date < :today")
        params["today"] = today
    f, t = _parse(date_from), _parse(date_to)
    if f:
        where.append("j.follow_up_date >= :f")
        params["f"] = f
    if t:
        where.append("j.follow_up_date <= :t")
        params["t"] = t
    if city:
        where.append("j.meeting_city ILIKE ANY(:cities)")
        params["cities"] = [f"%{x.strip()}%" for x in city.split(",") if x.strip()]
    if state:
        where.append("j.meeting_state ILIKE ANY(:states)")
        params["states"] = [f"%{x.strip()}%" for x in state.split(",") if x.strip()]
    if handler:
        where.append("c.handled_by ILIKE ANY(:handlers)")
        params["handlers"] = [f"%{x.strip()}%" for x in handler.split(",") if x.strip()]
    if search:
        where.append("(c.name ILIKE :q OR c.contact ILIKE :q OR j.meeting_venue ILIKE :q OR j.message ILIKE :q)")
        params["q"] = f"%{search}%"
    rows = session.exec(text(f"""
        SELECT j.id AS entry_id, j.client_id, j.follow_up_date, j.time_slot, j.meeting_mode, j.meeting_city, j.meeting_state,
               j.meeting_venue, j.meeting_link, j.message, j.follow_up_status, j.created_by, j.created_at, j.client_notified_at,
               c.name, c.contact, c.email, c.city AS lead_city, c.state AS lead_state, c.handled_by, c.lead_type,
               c.category_interest, c.lead_temperature, c.professional_background,
               (j.id = {LATEST_ID_EXPR}) AS is_latest
        FROM {T_JOURNEY} j JOIN {T_CLIENTS} c ON c.id = j.client_id
        WHERE {' AND '.join(where)}
        ORDER BY j.follow_up_date {'ASC' if scope == 'upcoming' else 'DESC'}, j.time_slot, c.name
        LIMIT :limit
    """), params={**params, "limit": max(1, min(limit, 10000))}).mappings().all()
    out = []
    for r in rows:
        d = dict(r)
        d["follow_up_date"] = str(d["follow_up_date"])
        d["created_at"] = str(d["created_at"]) if d.get("created_at") else None
        d["client_notified_at"] = str(d["client_notified_at"]) if d.get("client_notified_at") else None
        d["slot_label"] = slot_label(d["time_slot"]) if d["time_slot"] in SLOT_STARTS else d["time_slot"]
        d["meeting_mode"] = d.get("meeting_mode") or "Call"
        d["is_today"] = str(r["follow_up_date"]) == str(today)
        out.append(d)
    return {"meetings": out, "total": len(out), "today": str(today)}


@router.get("/export")
def export_meetings(session: Session = Depends(get_session), user: dict = Depends(get_current_user),
                    scope: str = Query("upcoming"),
                    date_from: Optional[str] = Query(None, alias="from"), date_to: Optional[str] = Query(None, alias="to"),
                    city: Optional[str] = None, state: Optional[str] = None, handler: Optional[str] = None,
                    search: Optional[str] = None, mode: str = "In-Person"):
    """The meetings list as an Excel file, same filters as on screen."""
    data = list_meetings(session, user, scope=scope, date_from=date_from, date_to=date_to, city=city, state=state,
                         handler=handler, search=search, mode=mode, limit=10000)
    rows = data["meetings"]
    title = "Physical meetings" if mode == "In-Person" else "Meetings"
    sheet = Sheet(title, rows, [
        Col("Date", "follow_up_date", 12, "date", tone=lambda r: "green" if r.get("is_today") else None),
        Col("Time", "slot_label", 16), Col("Lead", "name", 24), Col("Phone", "contact", 14, "phone"),
        Col("Handled by", "handled_by", 18), Col("City", "meeting_city", 14), Col("State", "meeting_state", 14),
        Col("Venue", "meeting_venue", 28, "wrap"), Col("Mode", "meeting_mode", 11, get=lambda r: mode_label(r.get("meeting_mode"))),
        Col("Lead type", "lead_type", 13), Col("Temperature", "lead_temperature", 12, "temp"),
        Col("Status", "follow_up_status", 15, "status"), Col("Notes", "message", 44, "wrap"), Col("Booked by", "created_by", 26),
        Col("Prospect notified", "client_notified_at", 16, get=lambda r: "Yes" if r.get("client_notified_at") else "No"),
    ])
    info = [("Exported on", datetime.now()), ("Exported by", handlers.name_for_user(user["email_id"], user.get("name"))),
            ("Meetings", len(rows)), ("Scope", scope.capitalize()),
            ("Filters", describe_filters([("Search", search), ("From", date_from), ("To", date_to), ("State", state), ("City", city),
                                          ("Handled by", handler)]))]
    return xlsx_response(build_workbook([sheet], info), f"Niveshaay-CRM-{title.replace(' ', '-')}-{scope}-{stamp()}.xlsx")


@router.get("/locations")
def meeting_locations(session: Session = Depends(get_session)):
    """Cities and states already used on in-person meetings (for the filters)."""
    ensure_prospect_tables(session)
    cities = [r[0] for r in session.exec(text(f"SELECT DISTINCT meeting_city FROM {T_JOURNEY} WHERE COALESCE(meeting_city, '') <> '' ORDER BY 1")).all()]
    states = [r[0] for r in session.exec(text(f"SELECT DISTINCT meeting_state FROM {T_JOURNEY} WHERE COALESCE(meeting_state, '') <> '' ORDER BY 1")).all()]
    return {"cities": cities, "states": states}
