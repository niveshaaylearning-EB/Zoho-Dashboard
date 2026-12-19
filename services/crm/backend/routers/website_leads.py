"""The Website Leads page: Zoho Forms submissions from the website (logic and table: website_leads.py).

    POST /api/website-leads/intake            a submission (only through the dashboard's webhook gate; secret key)
    GET  /api/website-leads/summary           counts for the menu badge (signed in)
    GET  /api/website-leads                   the list (admin: all; an RM: the ones that became their leads)
    GET  /api/website-leads/forms             the forms seen so far, for the filter
    GET  /api/website-leads/analytics         tracking: per form, per day, UTM / referrer, conversion, speed
    GET  /api/website-leads/export            the list as Excel (admin)
    GET  /api/website-leads/{id}              one submission with every answer
    POST /api/website-leads/{id}/assign       admin: make it an RM's lead, or add it to the lead we already have
                                              (for now every new submission is assigned on arrival: access.AUTO_ASSIGN)
    POST /api/website-leads/import            admin: past entries from a Zoho Forms export (Excel / CSV), one form per file
    POST /api/website-leads/{id}/ignore       admin: spam / test
    POST /api/website-leads/{id}/restore      admin: back to New
"""
import csv
import io
import logging
import re
from datetime import date, datetime, timedelta
from typing import Optional

from fastapi import APIRouter, Depends, File, Form, Header, HTTPException, Query, Request, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlmodel import Session, text

import handlers
import hub_bridge
import website_leads as W
from access import auto_assignee, team_users
from auth_utils import get_current_user, require_admin
from database import engine, get_session
from exports import Col, Sheet, build_workbook, describe_filters, stamp, xlsx_response
from prospect_db import T_CLIENTS, T_JOURNEY, accessible_owner_emails, ensure_prospect_tables, latest_status_expr

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/website-leads", tags=["website-leads"])

T_WEB = W.T_WEB
STATUS = latest_status_expr("c")
MAX_BODY = 256 * 1024
# The referring site's host ("https://www.google.com/search?q=x" -> "google.com"). No "(?:" groups: a colon
# followed by a word would be read as a query parameter.
REFERRER_HOST = ("split_part(split_part(split_part(split_part(regexp_replace(regexp_replace(TRIM(w.referrer), '^[a-zA-Z]+://', ''), "
                 "'^www[.]', ''), '/', 1), '?', 1), '#', 1), ':', 1)")


def _ready(session: Session) -> None:
    ensure_prospect_tables(session)
    W.ensure_table(session)
    if not W.table_ready:
        raise HTTPException(status_code=503, detail="The website leads table is not available; see the server log.")


def _scope(session: Session, user: dict):
    """(where-clause on w / c, params): admin sees every submission; others only those that became leads they can see."""
    owners = accessible_owner_emails(session, user)
    if owners is None:
        return "TRUE", {}
    return "w.client_id IS NOT NULL AND LOWER(COALESCE(c.owner_email, '')) = ANY(:owners)", {"owners": owners}


def _iso(v):
    return v.isoformat(sep=" ", timespec="seconds") if v else None


# ----------------------------------------------------------------------------- intake (no sign-in; the gate's secret)
def _gate(x_webhook_secret: Optional[str] = Header(None), x_internal_secret: Optional[str] = Header(None),
          x_user_email: Optional[str] = Header(None)) -> None:
    if x_user_email is not None:                     # never a request forwarded for a signed-in person
        raise HTTPException(status_code=404, detail="Not found")
    if hub_bridge.enabled() and not hub_bridge.secret_ok(x_internal_secret):
        raise HTTPException(status_code=404, detail="Not found")
    if not W.enabled():
        raise HTTPException(status_code=503, detail="The Zoho Forms webhook is not set up yet (ZOHO_FORMS_WEBHOOK_SECRET).")
    if not W.secret_ok(x_webhook_secret):
        raise HTTPException(status_code=401, detail="Invalid webhook secret")


# For now every new submission is assigned on arrival to the CRM admin (access.AUTO_ASSIGN): added to the
# lead we already have when it matches one, else a new lead. Zoho's "Test" samples are left as New.
ZOHO_TEST_NAME = "this is a test submission"


def _auto_assign(session: Session, row_id: int) -> Optional[str]:
    """Assign a just-stored submission; returns 'assigned' / 'merged', or None when it is left as New.
    Never raises: the submission is already stored, so the webhook still succeeds."""
    try:
        row = session.exec(text(f"SELECT status, name, match_client_id FROM {T_WEB} WHERE id = :i"), params={"i": row_id}).mappings().first()
        if not row or row["status"] != "new" or (row["name"] or "").strip().lower() == ZOHO_TEST_NAME:
            return None
        who = auto_assignee(session)
        if not who:
            return None
        merge = bool(row["match_client_id"]) and bool(session.exec(
            text(f"SELECT 1 FROM {T_CLIENTS} WHERE id = :c"), params={"c": row["match_client_id"]}).first())
        _assign_row(session, row_id, who["email_id"], merge, actor_email=None, actor_name=None)
        return "merged" if merge else "assigned"
    except Exception:
        session.rollback()
        logger.exception("Auto-assigning website lead %s failed; it stays New", row_id)
        return None


def _intake_sync(body: bytes, content_type: str, form: Optional[str], form_name: Optional[str]):
    with Session(engine) as session:
        _ready(session)
        payload = W.parse_body(body, content_type)
        row_id, created = W.store(session, payload, form, form_name)
        auto = _auto_assign(session, row_id) if created else None
        return row_id, created, auto


@router.post("/intake", dependencies=[Depends(_gate)])
async def intake(request: Request, form: Optional[str] = Query(None, max_length=120),
                 form_name: Optional[str] = Query(None, max_length=200)):
    body = await request.body()
    if len(body) > MAX_BODY:
        raise HTTPException(status_code=413, detail="The submission is too large")
    try:
        row_id, created, auto = await run_in_threadpool(_intake_sync, body, request.headers.get("content-type", ""), form, form_name)
    except W.Invalid as ex:
        logger.warning("Website form submission refused (form=%s): %s", form or "-", ex)
        raise HTTPException(status_code=400, detail=str(ex))
    except HTTPException:
        raise
    except Exception:
        logger.exception("Storing a website form submission failed (form=%s)", form or "-")
        raise HTTPException(status_code=500, detail="The submission could not be stored")
    if not created:
        logger.info("Website form submission %s was already stored", row_id)
        return JSONResponse({"status": "duplicate", "id": row_id, "message": "Already received"}, status_code=200)
    logger.info("Website form submission stored: %s%s", row_id, f" ({auto})" if auto else "")
    return JSONResponse({"status": "stored", "id": row_id, "message": "Submission received"}, status_code=201)


# ----------------------------------------------------------------------------- signed in
@router.get("/summary")
def summary(session: Session = Depends(get_session), user: dict = Depends(get_current_user)):
    _ready(session)
    out = {"enabled": W.enabled(), "new": 0, "is_admin": user.get("role") == "admin"}
    if out["is_admin"]:
        out["new"] = int(session.exec(text(f"SELECT COUNT(*) FROM {T_WEB} WHERE status = 'new'")).one()[0])
    return out


@router.get("/counts")
def counts(form_id: Optional[str] = None, session: Session = Depends(get_session), user: dict = Depends(get_current_user)):
    """All-time totals for the tiles and tabs on the Website Leads page (what this person can see; optionally one
    or more forms): how many came in, are waiting, went to RMs, and what became of those leads."""
    _ready(session)
    where, params = _scope(session, user)
    if (form_id or "").strip():
        where += " AND w.form_id = ANY(:forms)"
        params["forms"] = [f.strip() for f in form_id.split(",") if f.strip()][:50]
    # 'Today' / 'this month' by the database's clock: India time on the server (database.py), like received_at.
    r = session.exec(text(f"""
        SELECT COUNT(*),
               COUNT(*) FILTER (WHERE w.status = 'new'),
               COUNT(*) FILTER (WHERE w.status = 'assigned'),
               COUNT(*) FILTER (WHERE w.status = 'merged'),
               COUNT(*) FILTER (WHERE w.status = 'ignored'),
               COUNT(*) FILTER (WHERE w.client_id IS NOT NULL AND COALESCE({STATUS}, '') = 'Subscribed'),
               COUNT(*) FILTER (WHERE w.client_id IS NOT NULL AND COALESCE({STATUS}, '') = 'Not Interested'),
               COUNT(*) FILTER (WHERE w.client_id IS NOT NULL AND COALESCE({STATUS}, '') = 'Transferred to AIF'),
               COUNT(*) FILTER (WHERE w.received_at >= CURRENT_DATE),
               COUNT(*) FILTER (WHERE w.received_at >= date_trunc('month', CURRENT_DATE))
        FROM {T_WEB} w LEFT JOIN {T_CLIENTS} c ON c.id = w.client_id WHERE {where}
    """), params=params).one()
    total, new, assigned, merged, ignored, confirmed, not_int, aif, n_today, n_month = (int(x or 0) for x in r)
    with_rm = assigned + merged
    return {"total": total, "new": new, "assigned": assigned, "merged": merged, "ignored": ignored,
            "with_rm": with_rm, "confirmed": confirmed, "not_interested": not_int, "transferred_aif": aif,
            "in_progress": max(0, with_rm - confirmed - not_int - aif), "today": n_today, "this_month": n_month}


def _filters(session, user, status, form_id, search, date_from, date_to):
    where, params = _scope(session, user)
    conds = [where]
    if status in W.STATUSES:
        conds.append("w.status = :st")
        params["st"] = status
    if (form_id or "").strip():
        conds.append("w.form_id = ANY(:forms)")
        params["forms"] = [f.strip() for f in form_id.split(",") if f.strip()][:50]
    if (search or "").strip():
        conds.append("(w.name ILIKE :q OR w.email ILIKE :q OR w.mobile ILIKE :q OR w.company ILIKE :q OR w.fields::text ILIKE :q)")
        params["q"] = f"%{search.strip()[:100]}%"
    for key, val, op in (("d0", date_from, ">="), ("d1", date_to, "<")):
        if val:
            try:
                d = datetime.strptime(val, "%Y-%m-%d").date()
            except ValueError:
                raise HTTPException(status_code=400, detail="Dates must be YYYY-MM-DD")
            params[key] = d if op == ">=" else d + timedelta(days=1)
            conds.append(f"w.received_at {op} :{key}")
    return " AND ".join(conds), params


LIST_COLS = (f"w.id, w.form_id, w.form_name, w.submission_id, w.submitted_at, w.received_at, w.name, w.email, w.mobile, w.company, "
             f"w.city, w.utm_source, w.utm_medium, w.utm_campaign, w.referrer, w.page_url, w.status, w.client_id, w.match_client_id, "
             f"w.assigned_to, w.assigned_at, c.handled_by, m.name AS match_name, m.handled_by AS match_handled_by, {STATUS} AS lead_status")
JOINS = f"FROM {T_WEB} w LEFT JOIN {T_CLIENTS} c ON c.id = w.client_id LEFT JOIN {T_CLIENTS} m ON m.id = w.match_client_id"


def _row(r) -> dict:
    d = dict(r)
    for k in ("submitted_at", "received_at", "assigned_at"):
        d[k] = _iso(d.get(k))
    return d


@router.get("")
def list_submissions(status: Optional[str] = None, form_id: Optional[str] = None, search: Optional[str] = None,
                     date_from: Optional[str] = None, date_to: Optional[str] = None, page: int = 1, limit: int = 20,
                     session: Session = Depends(get_session), user: dict = Depends(get_current_user)):
    _ready(session)
    w, params = _filters(session, user, status, form_id, search, date_from, date_to)
    limit, page = max(1, min(int(limit), 200)), max(1, int(page))
    total = int(session.exec(text(f"SELECT COUNT(*) {JOINS} WHERE {w}"), params=params).one()[0])
    rows = session.exec(text(f"""
        SELECT {LIST_COLS} {JOINS} WHERE {w}
        ORDER BY (w.status = 'new') DESC, w.received_at DESC, w.id DESC LIMIT :lim OFFSET :off
    """), params={**params, "lim": limit, "off": (page - 1) * limit}).mappings().all()
    return {"rows": [_row(r) for r in rows], "total": total, "page": page, "totalPages": (total + limit - 1) // limit}


@router.get("/forms")
def forms(session: Session = Depends(get_session), user: dict = Depends(get_current_user)):
    _ready(session)
    where, params = _scope(session, user)
    rows = session.exec(text(f"""
        SELECT w.form_id, MAX(w.form_name), COUNT(*), COUNT(*) FILTER (WHERE w.status = 'new'), MAX(w.received_at)
        FROM {T_WEB} w LEFT JOIN {T_CLIENTS} c ON c.id = w.client_id WHERE {where}
        GROUP BY w.form_id ORDER BY MAX(w.received_at) DESC
    """), params=params).all()
    return {"forms": [{"form_id": r[0], "form_name": r[1] or r[0], "count": int(r[2]), "new": int(r[3]), "last_at": _iso(r[4])} for r in rows]}


def _visible_row(session: Session, user: dict, row_id: int):
    where, params = _scope(session, user)
    row = session.exec(text(f"SELECT {LIST_COLS}, w.fields, w.submitted_at_raw, w.utm_term, w.utm_content, w.assigned_by {JOINS} "
                            f"WHERE w.id = :id AND {where}"), params={**params, "id": row_id}).mappings().first()
    if not row:
        raise HTTPException(status_code=404, detail="Submission not found")
    return row


@router.get("/analytics")
def analytics(days: int = Query(30, ge=7, le=730), session: Session = Depends(get_session), user: dict = Depends(get_current_user)):
    _ready(session)
    return website_analytics(session, user, days)


def website_analytics(session: Session, user: dict, days: int) -> dict:
    where, params = _scope(session, user)
    today = date.today()
    start = today - timedelta(days=days - 1)
    p = {**params, "d0": start}
    base = f"FROM {T_WEB} w LEFT JOIN {T_CLIENTS} c ON c.id = w.client_id WHERE {where} AND w.received_at >= :d0"

    t = session.exec(text(f"""
        SELECT COUNT(*),
               COUNT(*) FILTER (WHERE w.status = 'new'),
               COUNT(*) FILTER (WHERE w.status = 'assigned'),
               COUNT(*) FILTER (WHERE w.status = 'merged'),
               COUNT(*) FILTER (WHERE w.status = 'ignored'),
               COUNT(*) FILTER (WHERE w.client_id IS NOT NULL AND COALESCE({STATUS}, '') = 'Subscribed'),
               COUNT(*) FILTER (WHERE w.email IS NOT NULL),
               COUNT(*) FILTER (WHERE w.mobile IS NOT NULL),
               COUNT(*) FILTER (WHERE w.match_client_id IS NOT NULL),
               AVG(EXTRACT(EPOCH FROM (w.assigned_at - w.received_at)) / 3600.0) FILTER (WHERE w.assigned_at IS NOT NULL),
               COUNT(DISTINCT w.form_id)
        {base}
    """), params=p).one()
    total, new, assigned, merged, ignored, confirmed, with_email, with_mobile, repeat, avg_hours, n_forms = t
    total = int(total or 0)
    worked = int(assigned or 0) + int(merged or 0)

    grain = "day" if days <= 92 else "month"
    rows = session.exec(text(f"SELECT date_trunc('{grain}', w.received_at)::date, COUNT(*), "
                             f"COUNT(*) FILTER (WHERE w.client_id IS NOT NULL) {base} GROUP BY 1 ORDER BY 1"), params=p).all()
    got = {r[0]: (int(r[1]), int(r[2])) for r in rows}
    series = []
    d = start if grain == "day" else date(start.year, start.month, 1)
    while d <= today:
        n, conv = got.get(d, (0, 0))
        series.append({"date": str(d), "label": d.strftime("%d %b") if grain == "day" else d.strftime("%b %Y"), "submissions": n, "leads": conv})
        d = d + timedelta(days=1) if grain == "day" else date(d.year + (d.month == 12), d.month % 12 + 1, 1)

    form_rows = session.exec(text(f"""
        SELECT w.form_id, MAX(w.form_name), COUNT(*),
               COUNT(*) FILTER (WHERE w.status IN ('assigned', 'merged')),
               COUNT(*) FILTER (WHERE w.client_id IS NOT NULL AND COALESCE({STATUS}, '') = 'Subscribed'),
               COUNT(*) FILTER (WHERE w.status = 'ignored'),
               COUNT(*) FILTER (WHERE w.status = 'new')
        {base} GROUP BY w.form_id ORDER BY 3 DESC
    """), params=p).all()

    def top(expr: str, label_null: str = "(none)", n: int = 10):
        r = session.exec(text(f"""
            SELECT COALESCE(NULLIF(TRIM({expr}), ''), :nl), COUNT(*),
                   COUNT(*) FILTER (WHERE w.client_id IS NOT NULL AND COALESCE({STATUS}, '') = 'Subscribed')
            {base} GROUP BY 1 ORDER BY 2 DESC LIMIT {n}
        """), params={**p, "nl": label_null}).all()
        return [{"label": x[0], "count": int(x[1]), "confirmed": int(x[2])} for x in r]

    status_rows = session.exec(text(f"""
        SELECT COALESCE(NULLIF({STATUS}, ''), 'No follow-up yet'), COUNT(*) {base} AND w.client_id IS NOT NULL GROUP BY 1 ORDER BY 2 DESC
    """), params=p).all()
    rm_rows = session.exec(text(f"""
        SELECT COALESCE(NULLIF(TRIM(c.handled_by), ''), 'Unassigned'), COUNT(*),
               COUNT(*) FILTER (WHERE COALESCE({STATUS}, '') = 'Subscribed')
        {base} AND w.client_id IS NOT NULL GROUP BY 1 ORDER BY 2 DESC LIMIT 12
    """), params=p).all()
    weekday_rows = session.exec(text(f"SELECT EXTRACT(ISODOW FROM w.received_at)::int, COUNT(*) {base} GROUP BY 1"), params=p).all()
    hour_rows = session.exec(text(f"SELECT EXTRACT(HOUR FROM w.received_at)::int, COUNT(*) {base} GROUP BY 1"), params=p).all()
    wd = {int(r[0]): int(r[1]) for r in weekday_rows}
    hr = {int(r[0]): int(r[1]) for r in hour_rows}

    return {
        "days": days, "from": str(start), "to": str(today), "grain": grain,
        "totals": {
            "submissions": total, "new": int(new or 0), "assigned": int(assigned or 0), "merged": int(merged or 0),
            "ignored": int(ignored or 0), "became_leads": worked, "confirmed": int(confirmed or 0),
            "lead_rate_pct": round(worked / total * 100.0, 1) if total else 0.0,
            "conversion_pct": round(int(confirmed or 0) / worked * 100.0, 1) if worked else 0.0,
            "with_email_pct": round(int(with_email or 0) / total * 100.0, 1) if total else 0.0,
            "with_mobile_pct": round(int(with_mobile or 0) / total * 100.0, 1) if total else 0.0,
            "already_known": int(repeat or 0), "avg_hours_to_assign": round(float(avg_hours), 1) if avg_hours is not None else None,
            "forms": int(n_forms or 0),
        },
        "series": series,
        "forms": [{"form_id": r[0], "form_name": r[1] or r[0], "submissions": int(r[2]), "leads": int(r[3]), "confirmed": int(r[4]),
                   "ignored": int(r[5]), "new": int(r[6])} for r in form_rows],
        "utm_source": top("w.utm_source"), "utm_medium": top("w.utm_medium"), "utm_campaign": top("w.utm_campaign"),
        "referrer": top(REFERRER_HOST, "(direct / not sent)"),
        "page": top("w.page_url", "(not sent)"),
        "lead_status": [{"label": r[0], "count": int(r[1])} for r in status_rows],
        "by_rm": [{"label": r[0], "count": int(r[1]), "confirmed": int(r[2])} for r in rm_rows],
        "by_weekday": [{"label": n, "count": wd.get(i + 1, 0)} for i, n in enumerate(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"])],
        "by_hour": [{"label": f"{h:02d}", "count": hr.get(h, 0)} for h in range(24)],
    }


def _safe(v) -> str:
    """Text from the public: never let Excel read it as a formula."""
    s = "" if v is None else str(v)
    return "'" + s if s[:1] in ("=", "+", "-", "@", "\t", "\r") else s


@router.get("/export")
def export(status: Optional[str] = None, form_id: Optional[str] = None, search: Optional[str] = None,
           date_from: Optional[str] = None, date_to: Optional[str] = None,
           session: Session = Depends(get_session), user: dict = Depends(require_admin)):
    _ready(session)
    w, params = _filters(session, user, status, form_id, search, date_from, date_to)
    rows = session.exec(text(f"SELECT {LIST_COLS}, w.fields {JOINS} WHERE {w} ORDER BY w.received_at DESC LIMIT 20000"),
                        params=params).mappings().all()
    rows = [dict(r) for r in rows]
    for r in rows:
        r["answers"] = "\n".join(f"{k}: {v}" for k, v in (r.get("fields") or {}).items())
    S = lambda k: (lambda r: _safe(r.get(k)))  # noqa: E731
    sheet = Sheet("Website leads", rows, [
        Col("Received", "received_at", 17, "datetime"), Col("Form", "form_name", 22, get=S("form_name")),
        Col("Name", "name", 22, get=S("name")), Col("E-mail", "email", 26, get=S("email")), Col("Mobile", "mobile", 15, get=S("mobile")),
        Col("Company", "company", 22, get=S("company")), Col("City", "city", 14, get=S("city")),
        Col("Status", "status", 11, get=lambda r: {"new": "New", "assigned": "Assigned", "merged": "Added to lead", "ignored": "Ignored"}.get(r["status"], r["status"])),
        Col("Handled by", "handled_by", 18), Col("Lead status", "lead_status", 15, "status"),
        Col("UTM source", "utm_source", 14, get=S("utm_source")), Col("UTM medium", "utm_medium", 14, get=S("utm_medium")),
        Col("UTM campaign", "utm_campaign", 18, get=S("utm_campaign")), Col("Referrer", "referrer", 24, get=S("referrer")),
        Col("All answers", "answers", 60, "wrap", get=S("answers")), Col("Submission id", "submission_id", 20, get=S("submission_id")),
    ])
    info = [("Exported on", datetime.now()), ("Exported by", handlers.name_for_user(user["email_id"], user.get("name"))),
            ("Filters", describe_filters([("Status", status), ("Form", form_id), ("Search", search), ("From", date_from), ("To", date_to)])),
            ("Rows", len(rows))]
    return xlsx_response(build_workbook([sheet], info), f"Niveshaay-CRM-Website-Leads-{stamp()}.xlsx")


@router.get("/{row_id}")
def detail(row_id: int, session: Session = Depends(get_session), user: dict = Depends(get_current_user)):
    _ready(session)
    d = _row(_visible_row(session, user, row_id))
    d["fields"] = d.get("fields") or {}
    return d


class AssignBody(BaseModel):
    email: Optional[str] = Field(None, max_length=200)     # the RM; not needed when adding to the existing lead
    add_to_existing: bool = False


@router.post("/{row_id}/assign")
def assign(row_id: int, body: AssignBody, session: Session = Depends(get_session), user: dict = Depends(require_admin)):
    _ready(session)
    return _assign_row(session, row_id, body.email, body.add_to_existing, user["email_id"], user.get("name"))


def _assign_row(session: Session, row_id: int, email: Optional[str], add_to_existing: bool,
                actor_email: Optional[str], actor_name: Optional[str]) -> dict:
    """Make a submission a lead of `email`, or add it to the matching lead. actor_email None = auto-assigned
    on arrival (AUTO_ASSIGN). Commits; raises HTTPException on a bad pick."""
    row = session.exec(text(f"SELECT * FROM {T_WEB} WHERE id = :i"), params={"i": row_id}).mappings().first()
    if not row:
        raise HTTPException(status_code=404, detail="Submission not found")
    row = dict(row)
    auto = actor_email is None
    by = actor_email or "Website form"                  # journey entries' created_by
    assigned_by = actor_email or "auto"
    who = handlers.name_for_user(actor_email, actor_name) if not auto else None
    when = (row.get("submitted_at") or row.get("received_at"))
    tracking = ", ".join(f"{k}: {row[k]}" for k in ("utm_source", "utm_medium", "utm_campaign", "referrer", "page_url") if row.get(k))
    note = (f"Website form: {row.get('form_name') or row['form_id']}" + (f" (submitted {when:%d %b %Y, %I:%M %p})" if when else "") + "\n\n"
            + W.answers_text(row.get("fields") or {}) + (f"\n\nTracking: {tracking}" if tracking else ""))

    try:
        if add_to_existing:
            target = row.get("match_client_id")
            if not target or not session.exec(text(f"SELECT 1 FROM {T_CLIENTS} WHERE id = :c"), params={"c": target}).first():
                raise HTTPException(status_code=400, detail="There is no existing lead to add this to")
            session.exec(text(f"""
                INSERT INTO {T_JOURNEY} (client_id, follow_up_status, message, created_by, entry_kind)
                VALUES (:c, '', :m, :by, 'note')
            """), params={"c": target, "m": (note + ("\n\nAdded to this lead automatically." if auto else f"\n\nAdded to this lead by {who}."))[:8000],
                          "by": by})
            session.exec(text(f"""
                UPDATE {T_WEB} SET status = 'merged', client_id = :c, assigned_to = NULL, assigned_by = :b, assigned_at = NOW(), updated_at = NOW()
                WHERE id = :i
            """), params={"c": target, "b": assigned_by, "i": row_id})
            session.commit()
            return {"message": "Added to the existing lead", "client_id": target}

        email = (email or "").strip().lower()
        member = next((u for u in team_users(session) if (u["email_id"] or "").lower() == email and u["portal_access"]), None)
        if not member:
            raise HTTPException(status_code=400, detail="Pick someone on the CRM team")
        handler = member["handler_name"]
        client_id = row.get("client_id") if row.get("status") == "assigned" else None
        if client_id and session.exec(text(f"SELECT 1 FROM {T_CLIENTS} WHERE id = :c"), params={"c": client_id}).first():
            session.exec(text(f"UPDATE {T_CLIENTS} SET owner_email = :o, handled_by = :h WHERE id = :c"),
                         params={"o": email, "h": handler, "c": client_id})
            msg = f"Reassigned to {handler} automatically." if auto else f"Reassigned to {handler} by {who}."
        else:
            name = row.get("name") or row.get("email") or row.get("mobile") or "Website visitor"
            remarks = f"Company: {row['company']}" if row.get("company") else None
            client_id = session.exec(text(f"""
                INSERT INTO {T_CLIENTS} (name, contact, email, city, handled_by, remarks, owner_email, source, created_at)
                VALUES (:n, :ph, :em, :city, :h, :rem, :o, :src, COALESCE(:at, NOW())) RETURNING id
            """), params={"n": name[:200], "ph": row.get("mobile"), "em": row.get("email"), "city": row.get("city"), "h": handler,
                          "rem": remarks, "o": email, "src": W.SOURCE, "at": row.get("received_at")}).one()[0]
            session.exec(text(f"""
                INSERT INTO {T_JOURNEY} (client_id, follow_up_status, message, created_by, entry_kind)
                VALUES (:c, '', :m, :by, 'note')
            """), params={"c": client_id, "m": note[:8000], "by": "Website form"})
            msg = f"Assigned to {handler} automatically (website form)." if auto else f"Assigned to {handler} by {who}."
        session.exec(text(f"""
            INSERT INTO {T_JOURNEY} (client_id, follow_up_status, message, created_by, entry_kind)
            VALUES (:c, '', :m, :by, 'note')
        """), params={"c": client_id, "m": msg, "by": by})
        session.exec(text(f"""
            UPDATE {T_WEB} SET status = 'assigned', client_id = :c, assigned_to = :o, assigned_by = :b, assigned_at = NOW(), updated_at = NOW()
            WHERE id = :i
        """), params={"c": client_id, "o": email, "b": assigned_by, "i": row_id})
        session.commit()
    except HTTPException:
        session.rollback()
        raise
    except Exception:
        session.rollback()
        logger.exception("Assigning website lead %s failed", row_id)
        raise HTTPException(status_code=500, detail="The submission could not be assigned")
    return {"message": f"Assigned to {handler}", "client_id": client_id, "handled_by": handler}


def _set_status(session: Session, row_id: int, status: str, allowed_from: tuple) -> dict:
    _ready(session)
    row = session.exec(text(f"SELECT status FROM {T_WEB} WHERE id = :i"), params={"i": row_id}).first()
    if not row:
        raise HTTPException(status_code=404, detail="Submission not found")
    if row[0] not in allowed_from:
        raise HTTPException(status_code=400, detail="A submission that became a lead is managed from the lead itself")
    session.exec(text(f"UPDATE {T_WEB} SET status = :s, updated_at = NOW() WHERE id = :i"), params={"s": status, "i": row_id})
    session.commit()
    return {"status": status}


# ----------------------------------------------------------------------------- import past entries (admin)
IMPORT_MAX_BYTES = 5 * 1024 * 1024
IMPORT_MAX_ROWS = 5000
FORM_SLUG = re.compile(r"^[a-z0-9][a-z0-9-]{0,59}$")
# Zoho's own columns in an export, about who added / edited the entry in Zoho (not the visitor): left out, so
# e.g. "Added Email ID" is never taken for the visitor's e-mail.
ZOHO_SYSTEM = {"addeduser", "addedemailid", "addedby", "modifiedtime", "modifieduser", "modifiedemailid", "modifiedby",
               "taskowner", "approvalstatus", "approvedby", "approvedtime"}


def _cell(v) -> str:
    if v is None:
        return ""
    if isinstance(v, datetime):
        return v.strftime("%Y-%m-%d %H:%M:%S")
    if isinstance(v, date):
        return v.isoformat()
    if isinstance(v, float) and v.is_integer():
        return str(int(v))                       # a phone number stored as a number: 9537407484.0 -> 9537407484
    return str(v).strip()


def _read_sheet(content: bytes, filename: str) -> list:
    """[{header: text}] from a CSV or the first sheet of an .xlsx / .xls; headers kept as written."""
    name = (filename or "").lower()
    if name.endswith(".csv"):
        rows = list(csv.reader(io.StringIO(content.decode("utf-8-sig", errors="replace"))))
    elif name.endswith(".xls"):
        import xlrd
        book = xlrd.open_workbook(file_contents=content)
        sheet = book.sheet_by_index(0)
        rows = []
        for i in range(sheet.nrows):
            row = []
            for j in range(sheet.ncols):
                c = sheet.cell(i, j)
                row.append(datetime(*xlrd.xldate_as_tuple(c.value, book.datemode)) if c.ctype == xlrd.XL_CELL_DATE else c.value)
            rows.append(row)
    elif name.endswith(".xlsx"):
        from openpyxl import load_workbook
        wb = load_workbook(io.BytesIO(content), read_only=True, data_only=True)
        rows = [list(r) for r in wb.worksheets[0].iter_rows(values_only=True)]
    else:
        raise HTTPException(status_code=400, detail="Upload the Zoho Forms export as .xlsx, .xls or .csv")
    rows = [r for r in rows if any(_cell(c) for c in r)]
    if not rows:
        return []
    headers = [_cell(h) for h in rows[0]]
    out = []
    for r in rows[1:]:
        d = {}
        for h, v in zip(headers, list(r) + [None] * (len(headers) - len(r))):
            val = _cell(v)
            if h and val and h not in d and W._key(h) not in ZOHO_SYSTEM:
                d[h] = val
        if d:
            out.append(d)
    return out


@router.post("/import")
def import_entries(file: UploadFile = File(...), form: str = Form(..., max_length=60), form_name: str = Form(..., max_length=200),
                   session: Session = Depends(get_session), user: dict = Depends(require_admin)):
    """Past entries of one form from its Zoho Forms export. Each goes the same way as a live one (dated when it was
    submitted, then assigned on arrival: access.AUTO_ASSIGN); entries we already hold are skipped."""
    _ready(session)
    form = (form or "").strip().lower()
    form_name = (form_name or "").strip()
    if not FORM_SLUG.match(form):
        raise HTTPException(status_code=400, detail="Form id: lower-case letters, digits and dashes, e.g. book-a-call")
    if not form_name:
        raise HTTPException(status_code=400, detail="Give the form's name")
    content = file.file.read(IMPORT_MAX_BYTES + 1)
    if len(content) > IMPORT_MAX_BYTES:
        raise HTTPException(status_code=413, detail="The file is over 5 MB; export fewer entries at a time")
    try:
        rows = _read_sheet(content, file.filename or "")
    except HTTPException:
        raise
    except Exception:
        logger.exception("Reading a website-leads import failed")
        raise HTTPException(status_code=400, detail="The file could not be read; upload the export as Zoho Forms gives it")
    if not rows:
        raise HTTPException(status_code=400, detail="The file has no entries")
    if len(rows) > IMPORT_MAX_ROWS:
        raise HTTPException(status_code=400, detail=f"At most {IMPORT_MAX_ROWS} entries per file")
    result = {"rows": len(rows), "added": 0, "duplicates": 0, "assigned": 0, "merged": 0, "left_new": 0, "skipped": []}
    for i, payload in enumerate(rows, start=2):           # row 1 is the header
        try:
            row_id, created = W.store(session, payload, form, form_name, imported=True)
        except W.Invalid as ex:
            session.rollback()
            result["skipped"].append({"row": i, "reason": str(ex)})
            continue
        except Exception:
            session.rollback()
            logger.exception("Importing row %s failed", i)
            result["skipped"].append({"row": i, "reason": "could not be saved"})
            continue
        if not created:
            result["duplicates"] += 1
            continue
        result["added"] += 1
        auto = _auto_assign(session, row_id)
        result[auto if auto in ("assigned", "merged") else "left_new"] += 1
    result["skipped"] = result["skipped"][:50]
    logger.info("Website leads import (%s) by %s: %s", form, user.get("email_id"),
                {k: v for k, v in result.items() if k != "skipped"})
    return result


@router.post("/{row_id}/ignore")
def ignore(row_id: int, session: Session = Depends(get_session), user: dict = Depends(require_admin)):
    return _set_status(session, row_id, "ignored", ("new",))


@router.post("/{row_id}/restore")
def restore(row_id: int, session: Session = Depends(get_session), user: dict = Depends(require_admin)):
    return _set_status(session, row_id, "new", ("ignored",))
