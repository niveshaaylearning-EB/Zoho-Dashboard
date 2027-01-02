"""Prospective leads: list / filters / add / upload / edit / reminders / delete.

Every lead is owned by the user who created or uploaded it (owner_email); see prospect_db.py
for the visibility rules. Closed leads (Not Interested / Subscribed = Confirmed) stay in the
list, flagged, so the team can still see them; the status filter narrows to one status.
"""
import csv
import io
import logging
from datetime import date, datetime, timedelta
from typing import List, Optional

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from pydantic import BaseModel, Field
from sqlmodel import Session, text

import handlers
import subscriber_check as SC
import website_leads as W
from auth_utils import get_current_user, require_admin
from database import get_session
from exports import Col, Sheet, build_workbook, describe_filters, mode_label, slot_12h, stamp, xlsx_response
from prospect_db import (CATEGORIES, LEAD_TYPES, T_CLIENTS, T_JOURNEY, TEMPERATURES,
                         accessible_owner_emails, clean_text, ensure_prospect_tables, latest_status_expr, next_followup_expr,
                         norm_category, pending_kind_expr, norm_lead_type, norm_temperature, require_client_owner)

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/prospects", tags=["prospects"], dependencies=[Depends(get_current_user)])


def _handler_for(session: Session, user: dict, given: Optional[str] = None) -> str:
    """Handled By is the signed-in user under their canonical full name (handlers.py). Admins may
    name someone else; that value is resolved to the same canonical name ("yugal" -> "Yugal Rathi")."""
    email = (user.get("email_id") or "").strip().lower()
    if user.get("role") == "admin" and (given or "").strip():
        return handlers.canonical_for(session, given, email)
    return handlers.name_for_user(email, user.get("name"))


SORTABLE = {"name", "contact", "email", "city", "state", "handled_by", "remarks", "last_contact_date_time",
            "profile", "follow_up_reminder", "action", "meeting_type", "lead_type", "category_interest",
            "lead_temperature", "created_at"}
STATUS_EXPR = latest_status_expr("t")
# Open leads first, then confirmed, then not interested (dimmed in the UI).
STATUS_RANK = (f"CASE COALESCE({STATUS_EXPR}, '') WHEN 'Transferred to AIF' THEN 3 WHEN 'Not Interested' THEN 2 "
               f"WHEN 'Subscribed' THEN 1 ELSE 0 END")
LAST_ENTRY_AT_EXPR = (f"(SELECT j.created_at FROM {T_JOURNEY} j WHERE j.client_id = t.id ORDER BY j.created_at DESC, j.id DESC LIMIT 1)")
LAST_ENTRY_BY_EXPR = (f"(SELECT j.created_by FROM {T_JOURNEY} j WHERE j.client_id = t.id ORDER BY j.created_at DESC, j.id DESC LIMIT 1)")
LAST_NOTE_EXPR = (f"(SELECT j.message FROM {T_JOURNEY} j WHERE j.client_id = t.id ORDER BY j.created_at DESC, j.id DESC LIMIT 1)")
NEXT_MEETING_EXPR = next_followup_expr("t")
# When, and by whom, the lead was confirmed (its latest 'Subscribed' entry): the Confirmed list.
CONFIRMED_AT_EXPR = (f"(SELECT j.created_at FROM {T_JOURNEY} j WHERE j.client_id = t.id AND j.follow_up_status = 'Subscribed' "
                     f"ORDER BY j.created_at DESC, j.id DESC LIMIT 1)")
CONFIRMED_BY_EXPR = (f"(SELECT j.created_by FROM {T_JOURNEY} j WHERE j.client_id = t.id AND j.follow_up_status = 'Subscribed' "
                     f"ORDER BY j.created_at DESC, j.id DESC LIMIT 1)")
# Derived columns the list can also be sorted by.
SORT_EXPR = {"next_meeting": "t.follow_up_reminder", "current_status": STATUS_EXPR, "confirmed_at": CONFIRMED_AT_EXPR}


def _serialize(row) -> dict:
    d = dict(row)
    for k in ("city", "state", "email", "remarks", "professional_background", "referred_by"):
        if k in d:
            d[k] = clean_text(d[k])
    if "sub_verdict" in d and d.get("current_status") != "Subscribed":
        for k in ("sub_verdict", "sub_matched_by", "sub_name_agrees", "sub_baskets", "sub_checked_at", "sub_first_verified_at"):
            d[k] = None
    for k in ("last_contact_date_time", "follow_up_reminder", "created_at", "last_entry_at", "expected_investment_date", "confirmed_at",
              "sub_checked_at", "sub_first_verified_at"):
        if d.get(k):
            d[k] = str(d[k])
    nm = d.pop("next_meeting", None)
    if nm and "|" in nm:
        when, mode, kind = (nm.split("|") + ["", ""])[:3]
        d["next_meeting_at"], d["next_meeting_mode"] = when.strip(), mode     # 'YYYY-MM-DD' alone for a date-only call-back
        # 'close': a follow-up asked for when the lead was confirmed / marked not interested (shown on a closed lead)
        d["next_meeting_kind"] = kind or None
    else:
        d["next_meeting_at"] = d["next_meeting_mode"] = d["next_meeting_kind"] = None
    return d


@router.get("/summary")
def summary(session: Session = Depends(get_session), user: dict = Depends(get_current_user)):
    """Counts for the strip above the list, within the caller's visibility."""
    ensure_prospect_tables(session)
    owners = accessible_owner_emails(session, user)
    scope, params = ("LOWER(COALESCE(t.owner_email, '')) = ANY(:acc_owners)", {"acc_owners": owners}) if owners is not None else ("1=1", {})
    row = session.exec(text(f"""
        WITH x AS (
            SELECT t.id, t.lead_temperature, t.follow_up_reminder, COALESCE({STATUS_EXPR}, '') AS st,
                   -- a follow-up asked for when the lead was closed still counts as due / overdue
                   (COALESCE({STATUS_EXPR}, '') NOT IN ('Subscribed', 'Not Interested', 'Transferred to AIF')
                    OR (t.follow_up_reminder IS NOT NULL AND {pending_kind_expr('t')} = 'close')) AS live_fu
            FROM {T_CLIENTS} t WHERE {scope}
        )
        SELECT COUNT(*) FILTER (WHERE st NOT IN ('Subscribed', 'Not Interested', 'Transferred to AIF')) AS open_leads,
               COUNT(*) FILTER (WHERE st NOT IN ('Subscribed', 'Not Interested', 'Transferred to AIF') AND lead_temperature = 'Hot') AS hot,
               COUNT(*) FILTER (WHERE st NOT IN ('Subscribed', 'Not Interested', 'Transferred to AIF') AND lead_temperature = 'Warm') AS warm,
               COUNT(*) FILTER (WHERE st NOT IN ('Subscribed', 'Not Interested', 'Transferred to AIF') AND lead_temperature = 'Cold') AS cold,
               COUNT(*) FILTER (WHERE live_fu AND follow_up_reminder = CURRENT_DATE) AS due_today,
               COUNT(*) FILTER (WHERE live_fu AND follow_up_reminder BETWEEN CURRENT_DATE AND CURRENT_DATE + 6) AS due_week,
               COUNT(*) FILTER (WHERE live_fu AND follow_up_reminder < CURRENT_DATE) AS overdue,
               COUNT(*) FILTER (WHERE st = 'Subscribed') AS confirmed,
               COUNT(*) FILTER (WHERE st = 'Not Interested') AS not_interested,
               COUNT(*) FILTER (WHERE st = 'Transferred to AIF') AS transferred_aif,
               COUNT(*) AS total
        FROM x
    """), params=params).one()
    month = session.exec(text(f"""
        SELECT COUNT(DISTINCT j.client_id) FROM {T_JOURNEY} j JOIN {T_CLIENTS} t ON t.id = j.client_id
        WHERE {scope} AND j.follow_up_status = 'Subscribed' AND j.created_at >= date_trunc('month', NOW())
    """), params=params).one()[0]
    meetings_today = session.exec(text(f"""
        SELECT COUNT(*), COUNT(*) FILTER (WHERE COALESCE(latest.meeting_mode, 'Call') = 'In-Person') FROM (
            SELECT DISTINCT ON (j.client_id) j.client_id, j.follow_up_date, j.time_slot, j.meeting_mode, j.follow_up_status
            FROM {T_JOURNEY} j JOIN {T_CLIENTS} t ON t.id = j.client_id WHERE {scope}
            ORDER BY j.client_id, j.created_at DESC, j.id DESC
        ) latest
        WHERE latest.follow_up_date = CURRENT_DATE AND latest.time_slot IS NOT NULL
          AND COALESCE(latest.follow_up_status, '') NOT IN ('Subscribed', 'Not Interested', 'Transferred to AIF')
    """), params=params).one()
    keys = ("open_leads", "hot", "warm", "cold", "due_today", "due_week", "overdue", "confirmed", "not_interested",
            "transferred_aif", "total")
    return {**{k: int(v or 0) for k, v in zip(keys, row)}, "confirmed_this_month": int(month or 0),
            "meetings_today": int(meetings_today[0] or 0), "in_person_today": int(meetings_today[1] or 0)}


INSIGHT_SOURCE_LABEL = {"portal": "Added in the CRM", "upload": "Excel / CSV upload", "whatsapp": "WhatsApp",
                        "partner": "From AIF team", "website": "Website forms",
                        "whatsapp_chat": "Transferred from WhatsApp",
                        "email_chat": "Transferred from Email"}


@router.get("/insights")
def insights(weeks: int = 12, session: Session = Depends(get_session), user: dict = Depends(get_current_user)):
    """The charts above the Leads list, within the caller's visibility (the same leads the summary counts):
    leads added and confirmed per week, where open leads stand, where leads come from, the follow-ups of
    the next seven days and how many confirmed leads are really in the subscriber file. Read-only, and one
    round trip to the database: every lead's status is worked out once and every chart is counted from that."""
    ensure_prospect_tables(session)
    SC.ensure_tables(session)
    weeks = max(4, min(int(weeks or 12), 26))
    owners = accessible_owner_emails(session, user)
    scope, params = ("LOWER(COALESCE(t.owner_email, '')) = ANY(:acc_owners)", {"acc_owners": owners}) if owners is not None else ("1=1", {})
    closed = "('Subscribed', 'Not Interested', 'Transferred to AIF')"
    row = session.exec(text(f"""
        WITH x AS MATERIALIZED (
            SELECT t.id, t.created_at, COALESCE(NULLIF(TRIM(t.source), ''), 'portal') AS src, t.follow_up_reminder AS d,
                   COALESCE({STATUS_EXPR}, '') AS st,
                   CASE WHEN t.follow_up_reminder IS NOT NULL THEN {pending_kind_expr('t')} END AS pk
            FROM {T_CLIENTS} t WHERE {scope}
        ), y AS MATERIALIZED (
            -- open: not closed. live: its follow-up counts (an open lead's, or one asked for on closing),
            -- the same rule as the summary's Follow-ups today / Overdue.
            SELECT x.*, st NOT IN {closed} AS open, (st NOT IN {closed} OR (d IS NOT NULL AND pk = 'close')) AS live FROM x
        ), w AS (
            -- Weeks start on Monday; a lead counts as confirmed in the week of its first 'Subscribed' entry.
            SELECT generate_series(date_trunc('week', CURRENT_DATE) - INTERVAL '1 week' * (:weeks - 1),
                                   date_trunc('week', CURRENT_DATE), INTERVAL '1 week')::date AS wk
        ), conf AS (
            SELECT date_trunc('week', MIN(j.created_at))::date AS wk
            FROM {T_JOURNEY} j JOIN y ON y.id = j.client_id
            WHERE j.follow_up_status = 'Subscribed' GROUP BY j.client_id
        )
        SELECT
            CURRENT_DATE,
            (SELECT json_agg(json_build_array(w.wk::text,
                    (SELECT COUNT(*) FROM y WHERE date_trunc('week', y.created_at)::date = w.wk),
                    (SELECT COUNT(*) FROM conf WHERE conf.wk = w.wk)) ORDER BY w.wk) FROM w),
            (SELECT json_agg(json_build_array(s.st, s.n) ORDER BY s.n DESC, s.st NULLS FIRST)
               FROM (SELECT NULLIF(st, '') AS st, COUNT(*) AS n FROM y WHERE open GROUP BY 1) s),
            (SELECT json_agg(json_build_array(s.src, s.n, s.o) ORDER BY s.n DESC, s.src)
               FROM (SELECT src, COUNT(*) AS n, COUNT(*) FILTER (WHERE open) AS o FROM y GROUP BY src) s),
            (SELECT json_agg(json_build_array(f.d::text, f.n))
               FROM (SELECT d, COUNT(*) AS n FROM y WHERE live AND d BETWEEN CURRENT_DATE AND CURRENT_DATE + 6 GROUP BY d) f),
            (SELECT COUNT(*) FROM y WHERE live AND d < CURRENT_DATE),
            (SELECT COUNT(*) FILTER (WHERE k.verdict = 'subscribed') FROM y JOIN {SC.T_CHECK} k ON k.client_id = y.id WHERE y.st = 'Subscribed'),
            (SELECT COUNT(k.client_id) FROM y JOIN {SC.T_CHECK} k ON k.client_id = y.id WHERE y.st = 'Subscribed')
    """), params={**params, "weeks": weeks}).one()
    today, week_rows, stage_rows, source_rows, fu_rows, overdue, conf_sub, conf_checked = row
    by_day = {d: int(n) for d, n in (fu_rows or [])}
    upcoming = []
    for i in range(7):
        day = str(today + timedelta(days=i))
        upcoming.append({"date": day, "count": by_day.get(day, 0)})
    return {
        "today": str(today),
        "weeks": [{"week": wk, "added": int(a), "confirmed": int(c)} for wk, a, c in (week_rows or [])],
        "stages": [{"status": st, "count": int(n)} for st, n in (stage_rows or [])],
        "sources": [{"source": src, "label": INSIGHT_SOURCE_LABEL.get(src, src), "leads": int(n), "open": int(o)}
                    for src, n, o in (source_rows or [])],
        "upcoming": upcoming,
        "overdue": int(overdue or 0),
        "confirmed_subscribed": int(conf_sub or 0),
        "confirmed_checked": int(conf_checked or 0),
    }


@router.get("/options")
def options():
    """The fixed option lists (mirrored in the frontend; here for integrations and the upload help)."""
    return {"lead_types": LEAD_TYPES, "categories": CATEGORIES, "temperatures": TEMPERATURES}


@router.get("")
def list_prospects(
    session: Session = Depends(get_session),
    user: dict = Depends(get_current_user),
    page: int = 1,
    limit: int = 20,
    search: Optional[str] = None,
    city: Optional[str] = None,
    state: Optional[str] = None,
    handler: Optional[str] = None,
    status: Optional[str] = None,
    lead_type: Optional[str] = None,
    category: Optional[str] = None,
    temperature: Optional[str] = None,
    due: Optional[str] = None,                 # today | week | overdue: follow-up reminder date
    include_closed: bool = True,
    sort_by: str = "name",
    sort_order: str = "asc",
    referred_by: Optional[str] = None,         # comma-separated references (exact, any case)
    verified: Optional[str] = None,            # confirmed leads by subscriber check: subscribed,not_active,not_found,unchecked
):
    ensure_prospect_tables(session)
    SC.ensure_tables(session)
    where = ["1=1"]
    params: dict = {}
    owners = accessible_owner_emails(session, user)
    if owners is not None:
        where.append("LOWER(COALESCE(t.owner_email, '')) = ANY(:acc_owners)")
        params["acc_owners"] = owners
    if search:
        where.append("(t.name ILIKE :search OR t.contact ILIKE :search OR t.email ILIKE :search OR t.remarks ILIKE :search "
                     "OR t.professional_background ILIKE :search OR t.referred_by ILIKE :search)")
        params["search"] = f"%{search}%"
    if city:
        where.append("t.city ILIKE ANY(:cities)")
        params["cities"] = [f"%{c.strip()}%" for c in city.split(",")]
    if state:
        where.append("t.state ILIKE ANY(:states)")
        params["states"] = [f"%{s.strip()}%" for s in state.split(",")]
    if handler:
        where.append("t.handled_by ILIKE ANY(:handlers)")
        params["handlers"] = [f"%{h.strip()}%" for h in handler.split(",")]
    if lead_type:
        where.append("t.lead_type = ANY(:lead_types)")
        params["lead_types"] = [v.strip() for v in lead_type.split(",") if v.strip()]
    if category:
        # Leads interested in any of the chosen baskets (a lead may hold several).
        where.append("string_to_array(COALESCE(t.category_interest, ''), ', ') && CAST(:categories AS text[])")
        params["categories"] = [v.strip() for v in category.split(",") if v.strip()]
    if verified:
        picked = [v.strip() for v in verified.split(",") if v.strip() in (*SC.VERDICTS, "unchecked")]
        if picked:
            where.append(f"COALESCE((SELECT k.verdict FROM {SC.T_CHECK} k WHERE k.client_id = t.id), 'unchecked') = ANY(:verified)")
            params["verified"] = picked
    if referred_by:
        where.append("LOWER(TRIM(COALESCE(t.referred_by, ''))) = ANY(:refs)")
        params["refs"] = [v.strip().lower() for v in referred_by.split(",") if v.strip()]
    if temperature:
        where.append("t.lead_temperature = ANY(:temperatures)")
        params["temperatures"] = [v.strip() for v in temperature.split(",") if v.strip()]
    if due == "today":
        where.append("t.follow_up_reminder = CURRENT_DATE")
    elif due == "week":
        where.append("t.follow_up_reminder BETWEEN CURRENT_DATE AND CURRENT_DATE + 6")
    elif due == "overdue":
        where.append("t.follow_up_reminder < CURRENT_DATE")
    if status:
        if status == "__open__":
            where.append(f"COALESCE({STATUS_EXPR}, '') NOT IN ('Subscribed', 'Not Interested', 'Transferred to AIF')")
        elif status == "__none__":
            where.append(f"{STATUS_EXPR} IS NULL")
        else:
            where.append(f"{STATUS_EXPR} = :flt_status")
            params["flt_status"] = status
    elif not include_closed:
        where.append(f"COALESCE({STATUS_EXPR}, '') NOT IN ('Subscribed', 'Not Interested', 'Transferred to AIF')")
    where_str = " AND ".join(where)
    sort_key = SORT_EXPR.get(sort_by) or (sort_by if sort_by in SORTABLE else "name")
    order = "ASC" if sort_order.lower() == "asc" else "DESC"
    limit = max(1, min(int(limit), 10000))
    offset = (max(1, int(page)) - 1) * limit

    total = int(session.exec(text(f"SELECT COUNT(*) FROM {T_CLIENTS} t WHERE {where_str}"), params=params).one()[0])
    # A website lead: the form it came in through (the submission that made the lead; else the first one added).
    W.ensure_table(session)
    website_form = (f"CASE WHEN t.source = 'website' THEN (SELECT w.form_name FROM {W.T_WEB} w WHERE w.client_id = t.id "
                    f"ORDER BY (w.status = 'assigned') DESC, w.received_at, w.id LIMIT 1) END") if W.table_ready else "NULL"
    rows = session.exec(text(f"""
        SELECT t.id, t.name, t.contact, t.email, t.city, t.state, t.handled_by, t.remarks,
               t.last_contact_date_time, t.profile, t.follow_up_reminder, t.action, t.meeting_type,
               t.owner_email, t.lead_type, t.category_interest, t.lead_temperature, t.professional_background,
               t.created_at, t.source, t.expected_investment_date, t.referred_by, {STATUS_EXPR} AS current_status, {NEXT_MEETING_EXPR} AS next_meeting,
               {LAST_ENTRY_AT_EXPR} AS last_entry_at, {LAST_ENTRY_BY_EXPR} AS last_entry_by, {LAST_NOTE_EXPR} AS last_note,
               {CONFIRMED_AT_EXPR} AS confirmed_at, {CONFIRMED_BY_EXPR} AS confirmed_by, {website_form} AS website_form,
               k.verdict AS sub_verdict, k.matched_by AS sub_matched_by, k.name_agrees AS sub_name_agrees, k.baskets AS sub_baskets,
               k.checked_at AS sub_checked_at, k.first_verified_at AS sub_first_verified_at
        FROM {T_CLIENTS} t LEFT JOIN {SC.T_CHECK} k ON k.client_id = t.id
        WHERE {where_str}
        ORDER BY {STATUS_RANK}, {sort_key} {order} NULLS LAST, t.id
        LIMIT :limit OFFSET :offset
    """), params={**params, "limit": limit, "offset": offset}).mappings().all()
    return {"total": total, "totalPages": (total + limit - 1) // limit, "currentPage": page,
            "clients": [_serialize(r) for r in rows]}


VERDICT_LABEL = {"subscribed": "Subscribed", "not_active": "In file, not subscribed", "not_found": "Not in subscriber file",
                 "unchecked": "Not checked yet"}
STATUS_FILTER_LABEL = {"__open__": "Open leads", "__none__": "No follow-up yet", "Subscribed": "Confirmed"}
DUE_LABEL = {"today": "Due today", "week": "Due this week", "overdue": "Overdue"}


@router.get("/export")
def export_prospects(
    session: Session = Depends(get_session),
    user: dict = Depends(get_current_user),
    search: Optional[str] = None,
    city: Optional[str] = None,
    state: Optional[str] = None,
    handler: Optional[str] = None,
    status: Optional[str] = None,
    lead_type: Optional[str] = None,
    category: Optional[str] = None,
    temperature: Optional[str] = None,
    due: Optional[str] = None,
    include_closed: bool = True,
    sort_by: str = "name",
    sort_order: str = "asc",
    referred_by: Optional[str] = None,
    verified: Optional[str] = None,
):
    """The list as an Excel file, with the same filters and order as on screen (admins only)."""
    if user.get("role") != "admin":
        raise HTTPException(status_code=403, detail="Only an admin can export the lead list")
    data = list_prospects(session, user, page=1, limit=10000, search=search, city=city, state=state, handler=handler,
                          status=status, lead_type=lead_type, category=category, temperature=temperature, due=due,
                          include_closed=include_closed, sort_by=sort_by, sort_order=sort_order, referred_by=referred_by,
                          verified=verified)
    rows = data["clients"]
    today = str(date.today())

    def nm_day(r):
        return (r.get("next_meeting_at") or "")[:10] or None

    def nm_time(r):
        v = r.get("next_meeting_at") or ""
        return slot_12h(v[11:16]) if len(v) > 11 else ""

    def nm_tone(r):
        d = nm_day(r)
        if not d or (r.get("current_status") or "") in ("Subscribed", "Not Interested", "Transferred to AIF"):
            return None
        return "green" if d == today else "amber" if d < today else None

    sheet = Sheet("Leads", rows, [
        Col("Name", "name", 24), Col("Phone", "contact", 14, "phone"), Col("Email", "email", 26),
        Col("City", "city", 14), Col("State", "state", 14), Col("Handled by", "handled_by", 18),
        Col("Temperature", "lead_temperature", 12, "temp"), Col("Lead type", "lead_type", 13), Col("Baskets", "category_interest", 26),
        Col("Reference", "referred_by", 20), Col("Status", "current_status", 15, "status"),
        Col("Next follow-up", "next_meeting_at", 14, "date", get=nm_day, tone=nm_tone), Col("Time", "next_meeting_time", 9, get=nm_time),
        Col("Mode", "next_meeting_mode", 11, get=lambda r: mode_label(r.get("next_meeting_mode")) if r.get("next_meeting_at") else ""),
        Col("Expected investment", "expected_investment_date", 18, "date"),
        Col("Last note", "last_note", 44, "wrap"), Col("Background", "professional_background", 36, "wrap"),
        Col("Notes", "remarks", 36, "wrap"), Col("Added on", "created_at", 12, "date"),
    ] + ([
        # The Confirmed list: did they really subscribe (subscriber_check.py)?
        Col("Subscriber check", "sub_verdict", 22, get=lambda r: VERDICT_LABEL.get(r.get("sub_verdict") or "unchecked")),
        Col("Matched by", "sub_matched_by", 13, get=lambda r: (r.get("sub_matched_by") or "").replace("+", " + ")),
        Col("In the subscriber file", "sub_baskets", 40, "wrap"), Col("Checked on", "sub_checked_at", 16, "datetime"),
    ] if status == "Subscribed" else []))
    info = [
        ("Exported on", datetime.now()), ("Exported by", handlers.name_for_user(user["email_id"], user.get("name"))),
        ("Leads", len(rows)),
        ("Filters", describe_filters([("Search", search), ("Status", STATUS_FILTER_LABEL.get(status, status)), ("Temperature", temperature),
                                      ("Lead type", lead_type), ("Baskets", category), ("Handled by", handler), ("State", state),
                                      ("City", city), ("Reference", referred_by), ("Follow-up", DUE_LABEL.get(due))])),
        ("Sorted by", f"{sort_by} ({sort_order})"),
    ]
    label = {"Not Interested": "Not-interested", "Subscribed": "Confirmed", "Transferred to AIF": "Transferred-to-AIF"}.get(status, "Leads")
    return xlsx_response(build_workbook([sheet], info), f"Niveshaay-CRM-{label}-{stamp()}.xlsx")


def _distinct(session: Session, column: str, upper: bool = True):
    ensure_prospect_tables(session)
    rows = session.exec(text(f"SELECT DISTINCT {column} FROM {T_CLIENTS} WHERE {column} IS NOT NULL AND {column} != '' ORDER BY {column}")).all()
    vals = {(r[0].strip().upper() if upper else r[0].strip()) for r in rows if clean_text(r[0])}
    return sorted(vals)


@router.get("/states")
def get_states(session: Session = Depends(get_session)):
    return _distinct(session, "state")


@router.get("/cities")
def get_cities(session: Session = Depends(get_session)):
    return _distinct(session, "city")


@router.get("/handlers")
def get_handlers(session: Session = Depends(get_session)):
    return _distinct(session, "handled_by", upper=False)


@router.get("/references")
def get_references(session: Session = Depends(get_session), user: dict = Depends(get_current_user)):
    """Who has referred leads, among the leads this person can see (for the Reference box and filter)."""
    ensure_prospect_tables(session)
    owners = accessible_owner_emails(session, user)
    where, params = ("TRUE", {}) if owners is None else ("LOWER(COALESCE(owner_email, '')) = ANY(:acc_owners)", {"acc_owners": owners})
    rows = session.exec(text(f"""
        SELECT MIN(TRIM(referred_by)), COUNT(*) FROM {T_CLIENTS}
        WHERE {where} AND NULLIF(TRIM(referred_by), '') IS NOT NULL
        GROUP BY LOWER(TRIM(referred_by)) ORDER BY 1
    """), params=params).all()
    return [{"name": r[0], "count": int(r[1])} for r in rows if clean_text(r[0])]


@router.get("/reminders")
def get_reminders(session: Session = Depends(get_session), user: dict = Depends(get_current_user)):
    """Leads whose follow-up is due today, within the caller's visibility."""
    ensure_prospect_tables(session)
    where = "follow_up_reminder = :today"
    params: dict = {"today": date.today()}
    owners = accessible_owner_emails(session, user)
    if owners is not None:
        where += " AND LOWER(COALESCE(owner_email, '')) = ANY(:acc_owners)"
        params["acc_owners"] = owners
    rows = session.exec(text(f"""
        SELECT id, name, contact, email, city, state, handled_by, remarks, lead_temperature, lead_type,
               last_contact_date_time, profile, follow_up_reminder
        FROM {T_CLIENTS} WHERE {where} ORDER BY name
    """), params=params).mappings().all()
    out = []
    for r in rows:
        d = dict(r)
        for k in ("last_contact_date_time", "follow_up_reminder"):
            if d.get(k):
                d[k] = str(d[k])
        out.append(d)
    return out


# ----------------------------------------------------------------------------- dates without pandas
_DT_FORMATS = ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%Y-%m-%d", "%Y-%m-%dT%H:%M:%S", "%Y-%m-%dT%H:%M",
               "%d-%m-%Y %H:%M:%S", "%d-%m-%Y %H:%M", "%d-%m-%Y", "%d/%m/%Y %H:%M:%S", "%d/%m/%Y %H:%M", "%d/%m/%Y",
               "%d.%m.%Y", "%d-%b-%Y", "%d %b %Y", "%d %B %Y", "%b %d, %Y", "%m/%d/%Y")


def parse_dt(val) -> Optional[datetime]:
    """Datetime from a form value or a spreadsheet cell; None when blank or unreadable."""
    if val is None:
        return None
    if isinstance(val, datetime):
        return val
    if isinstance(val, date):
        return datetime(val.year, val.month, val.day)
    s = str(val).strip()
    if not s or s.lower() in ("nan", "nat", "none"):
        return None
    try:
        return datetime.fromisoformat(s.replace("Z", ""))
    except ValueError:
        pass
    for fmt in _DT_FORMATS:
        try:
            return datetime.strptime(s, fmt)
        except ValueError:
            continue
    try:  # Excel serial number
        serial = float(s)
        if 20000 < serial < 80000:
            from datetime import timedelta
            return datetime(1899, 12, 30) + timedelta(days=serial)
    except ValueError:
        pass
    return None


# ----------------------------------------------------------------------------- upload (openpyxl / xlrd / csv)
COLUMN_MAP = {
    "name": "name", "client name": "name", "contact": "contact", "phone": "contact", "mobile": "contact",
    "email": "email", "e-mail": "email", "city": "city", "state": "state",
    "handled by": "handled_by", "handled_by": "handled_by", "rm": "handled_by",
    "remarks": "remarks", "description": "remarks", "notes": "remarks",
    "date": "last_contact_date_time", "last contact": "last_contact_date_time",
    "last contact date & time": "last_contact_date_time", "last_contact_date_time": "last_contact_date_time",
    "profile": "profile", "action": "action", "meeting type": "meeting_type", "meeting_type": "meeting_type",
    "lead type": "lead_type", "lead_type": "lead_type", "type": "lead_type",
    "category": "category_interest", "category interested": "category_interest", "category_interest": "category_interest",
    "basket": "category_interest", "baskets": "category_interest", "basket interested": "category_interest",
    "baskets interested": "category_interest", "product": "category_interest", "products": "category_interest",
    "smallcase": "category_interest", "smallcases": "category_interest",
    "temperature": "lead_temperature", "lead temperature": "lead_temperature", "temp": "lead_temperature",
    "lead_temperature": "lead_temperature",
    "professional background": "professional_background", "professional_background": "professional_background",
    "background": "professional_background", "profession": "professional_background", "occupation": "professional_background",
    "reference": "referred_by", "referred by": "referred_by", "referred_by": "referred_by", "referral": "referred_by",
    "referred": "referred_by", "ref": "referred_by", "reference by": "referred_by", "referrer": "referred_by",
}
REQUIRED = {"name": "Name", "contact": "Phone"}          # Email, City and State are optional
OPTIONAL_COLS = ("email", "city", "state", "handled_by", "remarks", "last_contact_date_time", "profile", "action",
                 "meeting_type", "lead_type", "category_interest", "lead_temperature", "professional_background", "referred_by")


def _read_rows(content: bytes, filename: str) -> List[dict]:
    """[{header: value}] from the first sheet of an .xlsx / .xls, or a CSV; headers lower-cased."""
    name = (filename or "").lower()
    if name.endswith(".csv"):
        textdata = content.decode("utf-8-sig", errors="replace")
        reader = csv.reader(io.StringIO(textdata))
        rows = [r for r in reader]
    elif name.endswith(".xls"):
        import xlrd
        book = xlrd.open_workbook(file_contents=content)
        sheet = book.sheet_by_index(0)
        rows = []
        for i in range(sheet.nrows):
            row = []
            for j in range(sheet.ncols):
                cell = sheet.cell(i, j)
                if cell.ctype == xlrd.XL_CELL_DATE:
                    row.append(datetime(*xlrd.xldate_as_tuple(cell.value, book.datemode)))
                elif cell.ctype == xlrd.XL_CELL_NUMBER and float(cell.value).is_integer():
                    row.append(str(int(cell.value)))
                else:
                    row.append(cell.value)
            rows.append(row)
    else:
        from openpyxl import load_workbook
        wb = load_workbook(io.BytesIO(content), read_only=True, data_only=True)
        ws = wb.worksheets[0]
        rows = [list(r) for r in ws.iter_rows(values_only=True)]
    rows = [r for r in rows if any(c not in (None, "") for c in r)]
    if not rows:
        return []
    headers = [str(h or "").strip().lower() for h in rows[0]]
    out = []
    for r in rows[1:]:
        d = {}
        for h, v in zip(headers, list(r) + [None] * (len(headers) - len(r))):
            if h and h not in d:          # first occurrence wins on duplicate headers
                d[h] = v
        out.append(d)
    return out


def _cell(row: dict, col: str) -> str:
    val = row.get(col)
    if val is None:
        return ""
    if isinstance(val, float) and val.is_integer():
        val = int(val)
    s = str(val).strip()
    return clean_text(s) or ""


@router.post("/upload")
async def upload_prospects(file: UploadFile = File(...), session: Session = Depends(get_session),
                           user: dict = Depends(get_current_user)):
    """Append-only Excel/CSV import; rows are stamped with the uploader as owner and handler."""
    ensure_prospect_tables(session)
    owner_email = (user.get("email_id") or "").strip().lower()
    is_admin = user.get("role") == "admin"
    try:
        content = await file.read()
        try:
            raw_rows = _read_rows(content, file.filename or "")
        except Exception as e:
            raise HTTPException(status_code=400, detail=f"Could not read the file: {e}")
        if not raw_rows:
            raise HTTPException(status_code=400, detail="The file has no data rows")
        rows = []
        for r in raw_rows:
            mapped = {}
            for k, v in r.items():
                col = COLUMN_MAP.get(k)
                if col and col not in mapped:
                    mapped[col] = v
            rows.append(mapped)
        present = set().union(*(r.keys() for r in rows))
        missing_cols = [label for col, label in REQUIRED.items() if col not in present]
        if missing_cols:
            raise HTTPException(status_code=400, detail=f"File is missing required columns: {', '.join(missing_cols)}")

        bad = []
        for i, row in enumerate(rows):
            miss = [label for col, label in REQUIRED.items() if not _cell(row, col)]
            if miss:
                bad.append(f"row {i + 2}: {', '.join(miss)}")
        if bad:
            shown = "; ".join(bad[:5]) + (f" (and {len(bad) - 5} more)" if len(bad) > 5 else "")
            raise HTTPException(status_code=400, detail=f"Name and Phone are required on every row. Fix these rows: {shown}")

        existing = session.exec(text(
            f"SELECT LOWER(COALESCE(email,'')), LOWER(COALESCE(name,'')) || '|' || COALESCE(contact,'') FROM {T_CLIENTS}"
        )).all()
        emails = {r[0] for r in existing if r[0]}
        name_contact = {r[1].lower() for r in existing}

        inserted = skipped = 0
        for row in rows:
            email_val, name_val, contact_val = _cell(row, "email"), _cell(row, "name"), _cell(row, "contact")
            key_nc = f"{name_val.lower()}|{contact_val}"
            # A blank e-mail is not a duplicate of another blank e-mail.
            if (email_val and email_val.lower() in emails) or key_nc in name_contact:
                skipped += 1
                continue
            if email_val:
                emails.add(email_val.lower())
            name_contact.add(key_nc)
            lc = parse_dt(row.get("last_contact_date_time"))
            session.exec(text(f"""
                INSERT INTO {T_CLIENTS}
                (name, contact, email, city, state, handled_by, remarks, last_contact_date_time, profile, follow_up_reminder,
                 action, meeting_type, owner_email, lead_type, category_interest, lead_temperature, professional_background,
                 referred_by, source, created_at)
                VALUES (:name, :contact, :email, :city, :state, :handled_by, :remarks, :lc, :profile, NULL,
                        :action, :meeting_type, :owner, :lead_type, :category, :temperature, :background,
                        :referred_by, 'upload', COALESCE(:lc, NOW()))
            """), params={
                "name": name_val, "contact": contact_val, "email": email_val or None, "city": _cell(row, "city") or None,
                "state": _cell(row, "state") or None,
                "handled_by": _handler_for(session, user, _cell(row, "handled_by") if is_admin else None),
                "remarks": _cell(row, "remarks") or None, "lc": lc, "profile": _cell(row, "profile") or None,
                "action": _cell(row, "action") or None, "meeting_type": _cell(row, "meeting_type") or None, "owner": owner_email,
                "lead_type": norm_lead_type(_cell(row, "lead_type")), "category": norm_category(_cell(row, "category_interest")),
                "temperature": norm_temperature(_cell(row, "lead_temperature")),
                "background": _cell(row, "professional_background") or None,
                "referred_by": (_cell(row, "referred_by") or "")[:MAX_REFERENCE] or None,
            })
            inserted += 1
        session.commit()
        msg = f"{inserted} new prospective lead(s) added." + (f" {skipped} skipped (already exist)." if skipped else "")
        return {"message": msg, "inserted": inserted, "skipped": skipped}
    except HTTPException:
        raise
    except Exception as e:
        session.rollback()
        logger.exception("Error uploading prospects")
        raise HTTPException(status_code=500, detail=f"Failed to process upload: {e}")


# ----------------------------------------------------------------------------- add / edit
MAX_REFERENCE = 200


class ProspectCreate(BaseModel):
    name: str
    contact: Optional[str] = None
    email: Optional[str] = None
    city: Optional[str] = None
    state: Optional[str] = None
    handled_by: Optional[str] = None
    remarks: Optional[str] = None
    last_contact_date_time: Optional[str] = None
    profile: Optional[str] = None
    follow_up_reminder: Optional[str] = None
    action: Optional[str] = None
    meeting_type: Optional[str] = None
    lead_type: Optional[str] = None
    category_interest: Optional[str] = None
    lead_temperature: Optional[str] = None
    professional_background: Optional[str] = None
    referred_by: Optional[str] = Field(default=None, max_length=MAX_REFERENCE)   # who referred the lead


class ProspectUpdate(BaseModel):
    name: Optional[str] = None
    contact: Optional[str] = None
    email: Optional[str] = None
    city: Optional[str] = None
    state: Optional[str] = None
    handled_by: Optional[str] = None
    remarks: Optional[str] = None
    last_contact_date_time: Optional[str] = None
    profile: Optional[str] = None
    follow_up_reminder: Optional[str] = None
    action: Optional[str] = None
    meeting_type: Optional[str] = None
    lead_type: Optional[str] = None
    category_interest: Optional[str] = None
    lead_temperature: Optional[str] = None
    professional_background: Optional[str] = None
    referred_by: Optional[str] = Field(default=None, max_length=MAX_REFERENCE)
    expected_investment_date: Optional[str] = None   # YYYY-MM-DD, or '' to clear


def _clean(val):
    return clean_text(val)


def _choice_or_400(val, normalizer, label: str):
    """Blank -> None; a value that is not one of the options -> 400."""
    if val is None or not str(val).strip():
        return None
    out = normalizer(val)
    if out is None:
        raise HTTPException(status_code=400, detail=f"Invalid {label}: {val}")
    return out


@router.post("")
def create_prospect(data: ProspectCreate, session: Session = Depends(get_session), user: dict = Depends(get_current_user)):
    ensure_prospect_tables(session)
    name_val = (data.name or "").strip()
    if not name_val:
        raise HTTPException(status_code=400, detail="Name is required")
    if not (data.contact or "").strip():
        raise HTTPException(status_code=400, detail="Phone is required")   # Email, City and State are optional
    lc = parse_dt(data.last_contact_date_time)
    fu = parse_dt(data.follow_up_reminder)
    lead_type = _choice_or_400(data.lead_type, norm_lead_type, "lead type")
    category = _choice_or_400(data.category_interest, norm_category, "basket (choose from: " + ", ".join(CATEGORIES) + ")")
    temperature = _choice_or_400(data.lead_temperature, norm_temperature, "lead temperature")
    try:
        new_id = session.exec(text(f"""
            INSERT INTO {T_CLIENTS}
            (name, contact, email, city, state, handled_by, remarks, last_contact_date_time, profile, follow_up_reminder,
             action, meeting_type, owner_email, lead_type, category_interest, lead_temperature, professional_background,
             referred_by, source, created_at)
            VALUES (:name, :contact, :email, :city, :state, :handled_by, :remarks, :lc, :profile, :fu,
                    :action, :meeting_type, :owner, :lead_type, :category, :temperature, :background, :referred_by, 'portal', NOW())
            RETURNING id
        """), params={
            "owner": (user.get("email_id") or "").strip().lower(), "name": name_val, "contact": _clean(data.contact),
            "email": _clean(data.email), "city": _clean(data.city), "state": _clean(data.state),
            "handled_by": _handler_for(session, user, data.handled_by), "remarks": _clean(data.remarks), "lc": lc,
            "profile": _clean(data.profile), "fu": fu.date() if fu else None, "action": _clean(data.action),
            "meeting_type": _clean(data.meeting_type), "lead_type": lead_type, "category": category,
            "temperature": temperature, "background": _clean(data.professional_background), "referred_by": _clean(data.referred_by),
        }).one()[0]
        session.commit()
        return {"message": "Prospective lead added successfully", "id": new_id}
    except HTTPException:
        raise
    except Exception as e:
        session.rollback()
        raise HTTPException(status_code=500, detail=f"Failed to add prospective lead: {e}")


@router.patch("/{client_id}")
def update_prospect(client_id: int, data: ProspectUpdate, session: Session = Depends(get_session),
                    user: dict = Depends(get_current_user)):
    ensure_prospect_tables(session)
    client = session.exec(text(f"SELECT * FROM {T_CLIENTS} WHERE id = :id"), params={"id": client_id}).mappings().first()
    if not client:
        raise HTTPException(status_code=404, detail="Prospective lead not found")
    require_client_owner(session, user, dict(client))
    sets, params = [], {"id": client_id}
    updates = data.model_dump(exclude_unset=True)
    if user.get("role") != "admin":
        updates.pop("handled_by", None)   # the handler is the lead's owner; only admins reassign
    elif "handled_by" in updates:
        updates["handled_by"] = handlers.canonical_for(session, updates["handled_by"], client.get("owner_email"))
    for field, val in updates.items():
        if field == "last_contact_date_time":
            params[field] = parse_dt(val) if val else None
        elif field in ("follow_up_reminder", "expected_investment_date"):
            dt = parse_dt(val) if val else None
            params[field] = dt.date() if dt else None
        elif field == "lead_type":
            params[field] = _choice_or_400(val, norm_lead_type, "lead type")
        elif field == "category_interest":
            params[field] = _choice_or_400(val, norm_category, "basket (choose from: " + ", ".join(CATEGORIES) + ")")
        elif field == "lead_temperature":
            params[field] = _choice_or_400(val, norm_temperature, "lead temperature")
        else:
            params[field] = _clean(val) if isinstance(val, str) else val
        sets.append(f"{field} = :{field}")
    if not sets:
        return {"message": "No fields to update"}
    try:
        session.exec(text(f"UPDATE {T_CLIENTS} SET {', '.join(sets)} WHERE id = :id"), params=params)
        session.commit()
        return {"message": "Prospective lead updated successfully"}
    except Exception as e:
        session.rollback()
        raise HTTPException(status_code=500, detail=f"Failed to update prospective lead: {e}")


@router.delete("/{client_id}", dependencies=[Depends(require_admin)])
def delete_prospect(client_id: int, session: Session = Depends(get_session)):
    ensure_prospect_tables(session)
    if not session.exec(text(f"SELECT id FROM {T_CLIENTS} WHERE id = :id"), params={"id": client_id}).first():
        raise HTTPException(status_code=404, detail="Prospective lead not found")
    session.exec(text(f"DELETE FROM {T_JOURNEY} WHERE client_id = :id"), params={"id": client_id})
    session.exec(text(f"DELETE FROM {T_CLIENTS} WHERE id = :id"), params={"id": client_id})
    session.commit()
    return {"message": "Prospective lead deleted successfully"}


class BulkDelete(BaseModel):
    ids: List[int]


@router.post("/delete-bulk", dependencies=[Depends(require_admin)])
def delete_bulk(data: BulkDelete, session: Session = Depends(get_session)):
    ensure_prospect_tables(session)
    if not data.ids:
        raise HTTPException(status_code=400, detail="No lead IDs provided")
    session.exec(text(f"DELETE FROM {T_JOURNEY} WHERE client_id = ANY(:ids)"), params={"ids": data.ids})
    session.exec(text(f"DELETE FROM {T_CLIENTS} WHERE id = ANY(:ids)"), params={"ids": data.ids})
    session.commit()
    return {"message": f"Successfully deleted {len(data.ids)} prospective leads"}
