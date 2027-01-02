"""Question tools for the dashboard's AI assistant (the hub, apps/api), read-only.

    GET  /api/hub-assistant/catalog   {"brief": str, "tools": [{name, description, input_schema}]}
    POST /api/hub-assistant/run       {"tool": str, "input": {...}}  ->  {"result": <JSON>}

Only the hub calls these (its browser proxy blocks /hub-assistant paths), through the engine's normal
trusted-hub auth (auth_utils.get_current_user). Every figure is scoped exactly as the CRM screens scope
it: an admin sees every lead, anyone else their own leads plus the ones shared with them
(prospect_db.accessible_owner_emails). The definitions are the screens' own: current status = the
newest journey entry that carries one (latest_status_expr), "confirmed" = status Subscribed, "added" =
prospective_clients.created_at, meetings = journey entries booked on a date and 30-minute slot.

Nothing here writes or sends anything: every query runs in a READ ONLY transaction with a 15 s statement
timeout, parameterised. Contact details (phone, e-mail), free-text notes and remarks are never returned
and cannot be filtered on. The owner-only lead business (lead_business.py) appears as a tool only when
lead_business.is_owner() holds for the request, and is checked again when it runs.
"""
from __future__ import annotations

import json
import logging
import re
from datetime import date, datetime, timedelta
from statistics import median
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from sqlalchemy import event
from sqlmodel import Session, text

import handlers
import lead_business
from auth_utils import get_current_user
from database import get_session
from prospect_db import (BASKETS, LEAD_TYPES, MEETING_MODES, PENDING_FOLLOWUP_WHERE, T_CLIENTS, T_JOURNEY, TEMPERATURES,
                         accessible_owner_emails, latest_status_expr, pending_kind_expr)
from routers.analytics import KIND_SQL, SOURCE_LABEL
from subscriber_check import T_CHECK
from website_leads import T_WEB

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/hub-assistant", tags=["hub-assistant"])

STATEMENT_TIMEOUT = "15s"
MAX_RESULT_CHARS = 20000
MAX_GROUPS = 60
CLOSED = ("Subscribed", "Not Interested", "Transferred to AIF")
CLOSED_SQL = "('Subscribed', 'Not Interested', 'Transferred to AIF')"
# Every status a journey entry may carry (the frontend's FOLLOW_UP_STATUS_OPTIONS); 'Subscribed' is shown as Confirmed.
STATUSES = ["Interested", "Not Interested", "Call Back", "NPC", "Closed", "Subscribed", "Switch Off", "Not Reachable",
            "Busy", "Other", "Revived", "Transferred to AIF"]
STATUS_CHOICES = ["open", "no_follow_up_yet", "Confirmed"] + [s for s in STATUSES if s != "Subscribed"]
SOURCES = ["portal", "upload", "whatsapp", "partner", "website", "whatsapp_chat", "email_chat"]
VERDICTS = ["subscribed", "not_active", "not_found", "unchecked"]
VERDICT_LABEL = {"subscribed": "Really subscribed", "not_active": "In the subscriber file, not subscribed",
                 "not_found": "Not in the subscriber file", "unchecked": "Not checked yet"}
ENTRY_KINDS = ["meeting", "call", "outcome", "note", "close", "revive"]
KIND_LABEL = {"meeting": "Meeting booked", "call": "Call logged", "outcome": "Meeting outcome", "note": "Note",
              "close": "Lead closed", "revive": "Lead revived"}
STATUS_SQL_LABEL = ("COALESCE(NULLIF(CASE WHEN {x} = 'Subscribed' THEN 'Confirmed' ELSE {x} END, ''), 'No follow-up yet')")


def _status_value(choice: str) -> str:
    return "Subscribed" if choice == "Confirmed" else choice


def _label_status(s: Optional[str]) -> str:
    return "Confirmed" if s == "Subscribed" else (s or "No follow-up yet")


# ---------------------------------------------------------------- read-only session

def _read_only(session: Session) -> Session:
    """Every transaction this session begins (also after a rollback) is READ ONLY with a 15 s timeout."""
    def _begin(_session, _transaction, connection):
        connection.exec_driver_sql("SET TRANSACTION READ ONLY")
        connection.exec_driver_sql(f"SET LOCAL statement_timeout = '{STATEMENT_TIMEOUT}'")
    event.listen(session, "after_begin", _begin)
    return session


def ro_session(session: Session = Depends(get_session)):
    _read_only(session)
    try:
        yield session
    finally:
        try:
            session.rollback()
        except Exception:
            pass


_tables: dict = {}


def _has_table(session: Session, qualified: str) -> bool:
    if _tables.get(qualified):
        return True
    ok = bool(session.exec(text("SELECT to_regclass(:t) IS NOT NULL"), params={"t": qualified}).one()[0])
    if ok:
        _tables[qualified] = True
    return ok


# ---------------------------------------------------------------- input schemas and validation

def _date_prop(desc: str) -> dict:
    return {"type": "string", "pattern": r"^\d{4}-\d{2}-\d{2}$", "description": desc}


def _text_prop(desc: str) -> dict:
    return {"type": "string", "minLength": 1, "maxLength": 80, "description": desc}


def _enum_list(values: list, desc: str) -> dict:
    return {"type": "array", "items": {"type": "string", "enum": list(values)}, "minItems": 1, "maxItems": len(values),
            "uniqueItems": True, "description": desc}


LEAD_FILTERS = {
    "added_from": _date_prop("Only leads added to the CRM on or after this day (YYYY-MM-DD, India time). 'Leads in Nov 2026' = added_from 2026-11-01, added_to 2026-11-30."),
    "added_to": _date_prop("Only leads added on or before this day (YYYY-MM-DD, inclusive)."),
    "confirmed_from": _date_prop("Only leads first confirmed on or after this day (YYYY-MM-DD). Use for 'confirmed this month'."),
    "confirmed_to": _date_prop("Only leads first confirmed on or before this day (YYYY-MM-DD, inclusive)."),
    "status": _enum_list(STATUS_CHOICES, "Current status, any of: 'open' (not Confirmed / Not Interested / Transferred to AIF), "
                                         "'no_follow_up_yet' (no status recorded yet), or an exact status."),
    "source": _enum_list(SOURCES, "Where the lead came from: portal = added in the CRM, upload = Excel/CSV upload, whatsapp, "
                                  "partner = from the AIF team, website = website forms, whatsapp_chat = transferred from the WhatsApp inbox, email_chat = transferred from the Email section."),
    "handled_by": _text_prop("Relationship manager (Handled By) name, partial match, e.g. 'Jay'."),
    "city": _text_prop("Lead's city, partial match."),
    "state": _text_prop("Lead's state, partial match."),
    "lead_type": _enum_list(LEAD_TYPES, "Lead type."),
    "temperature": _enum_list(TEMPERATURES, "Lead temperature."),
    "basket": _enum_list(BASKETS, "Equity baskets the lead is interested in (a lead may have several; matches any)."),
    "referred_by": _text_prop("Who referred the lead, partial match."),
    "website_form": _text_prop("For website leads: the form it came in through, partial match (Subscribe, Book a Call, Send Us a Message, Campaign Form)."),
    "subscriber_check": _enum_list(VERDICTS, "Confirmed leads only, by the subscriber-file check: subscribed (really subscribed), "
                                             "not_active (in the file but no active basket), not_found, unchecked."),
    "name_contains": _text_prop("Part of the lead's name."),
}
LEAD_GROUPS = ["added_month", "added_week", "added_day", "added_year", "confirmed_month", "confirmed_week", "confirmed_day",
               "status", "source", "handled_by", "city", "state", "lead_type", "temperature", "basket", "referred_by",
               "website_form", "subscriber_check"]
ACTIVITY_GROUPS = ["month", "week", "day", "kind", "meeting_mode", "result", "logged_by", "handled_by", "lead_source"]
LIST_SORTS = ["added_desc", "added_asc", "confirmed_desc", "name_asc", "last_activity_desc", "next_follow_up_asc"]


def _obj(props: dict, required: Optional[list] = None) -> dict:
    return {"type": "object", "properties": props, "required": required or [], "additionalProperties": False}


TOOLS = [
    {
        "name": "lead_stats",
        "description": ("Count CRM leads, optionally filtered and grouped (up to two group_by fields, e.g. ['added_month'] or "
                        "['added_month', 'source']). Returns the total and, per group, how many are open, confirmed, not "
                        "interested and transferred to AIF (by current status). Use for 'how many leads in Nov 2026', "
                        "'leads by source in 2026', 'how many leads were confirmed this month' (confirmed_from/confirmed_to), "
                        "'confirmations per month' (group_by confirmed_month). Grouping by confirmed_* counts only leads that "
                        "were ever confirmed, by the day of their first confirmation. Grouping by basket counts a lead once per basket."),
        "input_schema": _obj({**LEAD_FILTERS, "group_by": {
            "type": "array", "items": {"type": "string", "enum": LEAD_GROUPS}, "minItems": 1, "maxItems": 2, "uniqueItems": True,
            "description": "Optional: one or two dimensions to break the count down by. Months/weeks/days are India time; weeks start on Monday."}}),
    },
    {
        "name": "list_leads",
        "description": ("List individual leads (no contact details) matching the same filters as lead_stats: name, current status, "
                        "source, website form, RM, city, state, type, temperature, baskets, referred by, the day added, first "
                        "confirmed, last activity, next follow-up and the subscriber check. Default 20 rows, at most 50; use "
                        "offset to page. Returns the total matching as well."),
        "input_schema": _obj({**LEAD_FILTERS,
                              "sort": {"type": "string", "enum": LIST_SORTS, "description": "Order (default added_desc: newest first)."},
                              "limit": {"type": "integer", "minimum": 1, "maximum": 50, "description": "Rows to return (default 20)."},
                              "offset": {"type": "integer", "minimum": 0, "maximum": 10000, "description": "Rows to skip (default 0)."}}),
    },
    {
        "name": "activity_stats",
        "description": ("Count the team's follow-up activity on leads (journey entries): meetings booked, calls logged, meeting "
                        "outcomes, notes, leads closed / revived. date_basis 'logged' (default) dates an entry by when it was "
                        "recorded (the Analytics 'Team activity' figures); date_basis 'scheduled' counts only booked meetings "
                        "(a date and a 30-minute slot, any mode) by the day they are scheduled for, the Meetings page view, "
                        "and also says how many have an outcome recorded. For 'how many meetings did <RM> have last week' use "
                        "date_basis 'scheduled' with handled_by (the lead's RM) or logged_by (who booked it). Returns entries "
                        "and distinct leads, overall and per group."),
        "input_schema": _obj({
            "date_basis": {"type": "string", "enum": ["logged", "scheduled"], "description": "Which date the range and month/week/day groups use (default logged)."},
            "date_from": _date_prop("First day, inclusive (YYYY-MM-DD)."),
            "date_to": _date_prop("Last day, inclusive (YYYY-MM-DD)."),
            "kind": _enum_list(ENTRY_KINDS, "Entry kinds: meeting (booked), call (call logged), outcome (result after a meeting), note, close, revive."),
            "meeting_mode": _enum_list(MEETING_MODES, "Meeting mode: Call (phone), Online (video), In-Person."),
            "result": _enum_list(STATUS_CHOICES[2:], "Status recorded on the entry (e.g. outcome Interested / Call Back / Not Reachable / Not Interested, or Confirmed for a close)."),
            "handled_by": _text_prop("The lead's relationship manager (Handled By), partial match."),
            "logged_by": _text_prop("Team member who recorded the entry, by name (partial match)."),
            "lead_source": _enum_list(SOURCES, "Only entries on leads from these sources."),
            "group_by": {"type": "array", "items": {"type": "string", "enum": ACTIVITY_GROUPS}, "minItems": 1, "maxItems": 2,
                         "uniqueItems": True, "description": "Optional: one or two dimensions to break the count down by."},
        }),
    },
    {
        "name": "funnel_summary",
        "description": ("The Analytics-screen summary for leads added in a period (default: all leads): pipeline by current "
                        "status, conversion rate, time from added to first confirmation (average / median / fastest / slowest "
                        "days), each source's leads / open / confirmed / conversion, open leads by stage, confirmed vs really "
                        "subscribed (subscriber-file check), website form submissions received in the period (became leads, "
                        "ignored, per form), and today's follow-up position (due today, overdue, meetings today / next 7 days)."),
        "input_schema": _obj({
            "added_from": LEAD_FILTERS["added_from"], "added_to": LEAD_FILTERS["added_to"],
            "handled_by": LEAD_FILTERS["handled_by"], "source": LEAD_FILTERS["source"],
        }),
    },
]
OWNER_TOOL = {
    "name": "lead_business_summary",
    "description": ("Business brought by confirmed leads, from the subscriber file uploaded in Business analysis (private to this "
                    "user): confirmed leads found in the file, business (amount paid, all time and since each lead came in), list "
                    "value, discounts given, current price of active baskets, active / new / existing clients. state is 'ready', "
                    "'working' (being worked out, figures may be from the previous run or missing; ask again in a minute) or "
                    "'no_file' (no subscriber file uploaded). Amounts in rupees."),
    "input_schema": _obj({}),
}


class BadInput(Exception):
    pass


def _check(schema: dict, value: Any, path: str) -> None:
    """A strict check of value against the small JSON Schema subset used above."""
    t = schema.get("type")
    if t == "object":
        if not isinstance(value, dict):
            raise BadInput(f"{path} must be an object")
        props = schema.get("properties", {})
        extra = sorted(set(value) - set(props))
        if extra:
            raise BadInput(f"{path}: unknown field(s) {', '.join(extra)}; allowed: {', '.join(props) or 'none'}")
        for k in schema.get("required", []):
            if k not in value:
                raise BadInput(f"{path}.{k} is required")
        for k, v in value.items():
            _check(props[k], v, f"{path}.{k}")
    elif t == "array":
        if not isinstance(value, list):
            raise BadInput(f"{path} must be an array")
        if len(value) < schema.get("minItems", 0):
            raise BadInput(f"{path} must have at least {schema['minItems']} item(s)")
        if "maxItems" in schema and len(value) > schema["maxItems"]:
            raise BadInput(f"{path} may have at most {schema['maxItems']} item(s)")
        if schema.get("uniqueItems") and len(set(map(json.dumps, value))) != len(value):
            raise BadInput(f"{path} must not repeat items")
        for i, v in enumerate(value):
            _check(schema["items"], v, f"{path}[{i}]")
    elif t == "string":
        if not isinstance(value, str):
            raise BadInput(f"{path} must be a string")
        if "enum" in schema and value not in schema["enum"]:
            raise BadInput(f"{path} must be one of: {', '.join(schema['enum'])}")
        if len(value.strip()) < schema.get("minLength", 0):
            raise BadInput(f"{path} must not be empty")
        if "maxLength" in schema and len(value) > schema["maxLength"]:
            raise BadInput(f"{path} may be at most {schema['maxLength']} characters")
        if "pattern" in schema:
            if not re.fullmatch(schema["pattern"], value):
                raise BadInput(f"{path} must be a date as YYYY-MM-DD")
            try:
                datetime.strptime(value, "%Y-%m-%d")
            except ValueError:
                raise BadInput(f"{path} is not a real date: {value}")
    elif t == "integer":
        if not isinstance(value, int) or isinstance(value, bool):
            raise BadInput(f"{path} must be a whole number")
        if "minimum" in schema and value < schema["minimum"]:
            raise BadInput(f"{path} must be at least {schema['minimum']}")
        if "maximum" in schema and value > schema["maximum"]:
            raise BadInput(f"{path} must be at most {schema['maximum']}")


def _day(v: Optional[str]) -> Optional[date]:
    return datetime.strptime(v, "%Y-%m-%d").date() if v else None


def _range(inp: dict, a: str, b: str) -> tuple:
    d0, d1 = _day(inp.get(a)), _day(inp.get(b))
    if d0 and d1 and d0 > d1:
        raise BadInput(f"{a} ({d0}) is after {b} ({d1})")
    return d0, d1


def _no_contact(inp: dict, *keys: str) -> None:
    """Text filters take names and places only: an e-mail address or phone number is refused, so nobody can probe by them."""
    for k in keys:
        v = inp.get(k)
        if v and ("@" in v or len(re.sub(r"\D", "", v)) >= 5):
            raise BadInput(f"input.{k} takes a name or place, not an e-mail address or phone number")


# ---------------------------------------------------------------- helpers

def _scope(session: Session, user: dict, alias: str = "t") -> tuple:
    owners = accessible_owner_emails(session, user)
    if owners is None:
        return "TRUE", {}
    return f"LOWER(COALESCE({alias}.owner_email, '')) = ANY(:acc_owners)", {"acc_owners": owners}


def _iso(v) -> Optional[str]:
    if v is None:
        return None
    if isinstance(v, datetime):
        return v.date().isoformat()
    if isinstance(v, date):
        return v.isoformat()
    return str(v)[:10]


def _like(v: str) -> str:
    return "%" + v.strip().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"


def _pct(a: int, b: int) -> float:
    return round(a / b * 100.0, 1) if b else 0.0


def _source_label(s: Optional[str]) -> str:
    return SOURCE_LABEL.get(s or "portal", s or "portal")


def _cap(result: dict) -> dict:
    """Keep the answer under ~20k characters by trimming its longest list, saying so."""
    for _ in range(12):
        if len(json.dumps(result, default=str)) <= MAX_RESULT_CHARS:
            return result
        lists = [(k, v) for k, v in result.items() if isinstance(v, list) and len(v) > 1]
        if not lists:
            break
        k, v = max(lists, key=lambda kv: len(json.dumps(kv[1], default=str)))
        result[k] = v[: max(1, len(v) // 2)]
        result["truncated"] = f"'{k}' was shortened to {len(result[k])} entries to keep the answer small; narrow the filters for the rest"
    return result


# ---------------------------------------------------------------- the leads base (one row per visible lead)

def _lead_base(session: Session, user: dict, inp: dict) -> tuple:
    """(WITH b AS (...) SQL, WHERE on b, params). b: id, name, created_at, src, handled_by, city, state, lead_type,
    lead_temperature, category_interest, referred_by, expected_investment_date, follow_up_reminder, st, confirmed_at,
    web_form, verdict."""
    _no_contact(inp, "handled_by", "city", "state", "referred_by", "website_form", "name_contains")
    a0, a1 = _range(inp, "added_from", "added_to")
    c0, c1 = _range(inp, "confirmed_from", "confirmed_to")
    scope, params = _scope(session, user)
    inner, outer = [scope], ["TRUE"]
    if a0:
        inner.append("t.created_at >= :a0"); params["a0"] = a0
    if a1:
        inner.append("t.created_at < :a1"); params["a1"] = a1 + timedelta(days=1)
    for key, col in (("handled_by", "t.handled_by"), ("city", "t.city"), ("state", "t.state"), ("referred_by", "t.referred_by"),
                     ("name_contains", "t.name")):
        if inp.get(key):
            inner.append(f"{col} ILIKE :{key}"); params[key] = _like(inp[key])
    if inp.get("lead_type"):
        inner.append("t.lead_type = ANY(:lead_types)"); params["lead_types"] = inp["lead_type"]
    if inp.get("temperature"):
        inner.append("t.lead_temperature = ANY(:temps)"); params["temps"] = inp["temperature"]
    if inp.get("basket"):
        inner.append("string_to_array(COALESCE(t.category_interest, ''), ', ') && CAST(:baskets AS text[])"); params["baskets"] = inp["basket"]
    if inp.get("source"):
        inner.append("COALESCE(NULLIF(TRIM(t.source), ''), 'portal') = ANY(:sources)"); params["sources"] = inp["source"]

    web = (f"CASE WHEN t.source = 'website' THEN (SELECT w.form_name FROM {T_WEB} w WHERE w.client_id = t.id "
           f"ORDER BY (w.status = 'assigned') DESC, w.received_at, w.id LIMIT 1) END") if _has_table(session, T_WEB) else "NULL::text"
    checks = _has_table(session, T_CHECK)
    verdict = "k.verdict" if checks else "NULL::text"
    join = f"LEFT JOIN {T_CHECK} k ON k.client_id = t.id" if checks else ""
    cte = f"""WITH b AS MATERIALIZED (
        SELECT t.id, t.name, t.created_at, COALESCE(NULLIF(TRIM(t.source), ''), 'portal') AS src, t.handled_by, t.city, t.state,
               t.lead_type, t.lead_temperature, t.category_interest, t.referred_by, t.expected_investment_date, t.follow_up_reminder,
               {latest_status_expr('t')} AS st,
               (SELECT MIN(j.created_at) FROM {T_JOURNEY} j WHERE j.client_id = t.id AND j.follow_up_status = 'Subscribed') AS confirmed_at,
               {web} AS web_form, {verdict} AS verdict
        FROM {T_CLIENTS} t {join}
        WHERE {' AND '.join(inner)})"""

    if c0:
        outer.append("b.confirmed_at >= :c0"); params["c0"] = c0
    if c1:
        outer.append("b.confirmed_at < :c1"); params["c1"] = c1 + timedelta(days=1)
    if inp.get("status"):
        ors = []
        exact = [_status_value(s) for s in inp["status"] if s not in ("open", "no_follow_up_yet")]
        if "open" in inp["status"]:
            ors.append(f"COALESCE(b.st, '') NOT IN {CLOSED_SQL}")
        if "no_follow_up_yet" in inp["status"]:
            ors.append("b.st IS NULL")
        if exact:
            ors.append("b.st = ANY(:statuses)"); params["statuses"] = exact
        outer.append("(" + " OR ".join(ors) + ")")
    if inp.get("website_form"):
        outer.append("b.web_form ILIKE :wf"); params["wf"] = _like(inp["website_form"])
    if inp.get("subscriber_check"):
        outer.append("b.st = 'Subscribed' AND COALESCE(b.verdict, 'unchecked') = ANY(:verdicts)"); params["verdicts"] = inp["subscriber_check"]
    return cte, " AND ".join(outer), params


def _time_key(unit: str, col: str) -> str:
    fmt = {"month": "YYYY-MM", "year": "YYYY", "week": "YYYY-MM-DD", "day": "YYYY-MM-DD"}[unit]
    return f"to_char(date_trunc('{unit}', {col}), '{fmt}')"


def _lead_group_expr(g: str) -> tuple:
    """(SQL expression on b, extra WHERE or None, needs the basket join)."""
    if g.startswith("added_"):
        return _time_key(g[6:], "b.created_at"), None, False
    if g.startswith("confirmed_"):
        return _time_key(g[10:], "b.confirmed_at"), "b.confirmed_at IS NOT NULL", False
    exprs = {
        "status": STATUS_SQL_LABEL.format(x="b.st"),
        "source": "b.src",
        "handled_by": "COALESCE(NULLIF(TRIM(b.handled_by), ''), 'Unassigned')",
        "city": "COALESCE(INITCAP(LOWER(NULLIF(TRIM(b.city), ''))), 'Not set')",
        "state": "COALESCE(INITCAP(LOWER(NULLIF(TRIM(b.state), ''))), 'Not set')",
        "lead_type": "COALESCE(NULLIF(TRIM(b.lead_type), ''), 'Not set')",
        "temperature": "COALESCE(NULLIF(TRIM(b.lead_temperature), ''), 'Not set')",
        "basket": "COALESCE(bk.v, 'Not set')",
        "referred_by": "COALESCE(INITCAP(LOWER(NULLIF(TRIM(b.referred_by), ''))), 'No reference')",
        "website_form": "COALESCE(b.web_form, 'Not a website lead')",
        "subscriber_check": "CASE WHEN b.st = 'Subscribed' THEN COALESCE(b.verdict, 'unchecked') ELSE 'not confirmed now' END",
    }
    return exprs[g], None, g == "basket"


OUTCOME_COUNTS = (f"COUNT(DISTINCT b.id), COUNT(DISTINCT b.id) FILTER (WHERE COALESCE(b.st, '') NOT IN {CLOSED_SQL}), "
                  f"COUNT(DISTINCT b.id) FILTER (WHERE b.st = 'Subscribed'), COUNT(DISTINCT b.id) FILTER (WHERE b.st = 'Not Interested'), "
                  f"COUNT(DISTINCT b.id) FILTER (WHERE b.st = 'Transferred to AIF')")


def _outcomes(r) -> dict:
    n, o, c, ni, aif = (int(x or 0) for x in r)
    return {"leads": n, "open": o, "confirmed": c, "not_interested": ni, "transferred_aif": aif}


def _months_between(d0: date, d1: date) -> list:
    out, y, m = [], d0.year, d0.month
    while (y, m) <= (d1.year, d1.month) and len(out) < MAX_GROUPS:
        out.append(f"{y:04d}-{m:02d}")
        y, m = (y + 1, 1) if m == 12 else (y, m + 1)
    return out


def _filters_echo(inp: dict, skip=("group_by", "sort", "limit", "offset")) -> dict:
    return {k: v for k, v in inp.items() if k not in skip}


def tool_lead_stats(session: Session, user: dict, inp: dict) -> dict:
    cte, where, params = _lead_base(session, user, inp)
    groups = inp.get("group_by") or []
    total = session.exec(text(f"{cte} SELECT {OUTCOME_COUNTS} FROM b WHERE {where}"), params=params).one()
    out = {"filters": _filters_echo(inp), "total": _outcomes(total)}
    if not groups:
        return out
    exprs, extra, basket = [], [], False
    for g in groups:
        e, w, bj = _lead_group_expr(g)
        exprs.append(e)
        basket = basket or bj
        if w:
            extra.append(w)
    join = " LEFT JOIN LATERAL unnest(string_to_array(NULLIF(TRIM(b.category_interest), ''), ', ')) AS bk(v) ON TRUE" if basket else ""
    keys = ", ".join(f"{e} AS g{i}" for i, e in enumerate(exprs))
    gb = ", ".join(f"g{i}" for i in range(len(exprs)))
    rows = session.exec(text(f"""{cte} SELECT {keys}, {OUTCOME_COUNTS} FROM b{join}
        WHERE {' AND '.join([where] + extra)} GROUP BY {gb}"""), params=params).all()
    items = []
    for r in rows:
        key = {}
        for i, g in enumerate(groups):
            v = r[i]
            key[g] = _source_label(v) if g == "source" else VERDICT_LABEL.get(v, v) if g == "subscriber_check" else v
        items.append({**key, **_outcomes(r[len(groups):])})
    timed = [g for g in groups if g.split("_")[-1] in ("month", "week", "day", "year")]
    # One group by month over a set added / confirmed range: list every month, with 0 where none came in.
    if len(groups) == 1 and groups[0] in ("added_month", "confirmed_month"):
        lo, hi = ("added_from", "added_to") if groups[0] == "added_month" else ("confirmed_from", "confirmed_to")
        if inp.get(lo) and inp.get(hi):
            have = {it[groups[0]] for it in items}
            for m in _months_between(_day(inp[lo]), _day(inp[hi])):
                if m not in have:
                    items.append({groups[0]: m, "leads": 0, "open": 0, "confirmed": 0, "not_interested": 0, "transferred_aif": 0})
    if timed:
        items.sort(key=lambda it: tuple(str(it[g]) for g in groups))
    else:
        items.sort(key=lambda it: (-it["leads"], tuple(str(it[g]) for g in groups)))
    if basket:
        out["note"] = "A lead interested in several baskets counts once in each."
    if any(g.startswith("confirmed_") for g in groups):
        out["note_confirmed"] = "Grouped by the day each lead was first confirmed; leads never confirmed are left out of the groups."
    out["groups"] = items[:MAX_GROUPS]
    if len(items) > MAX_GROUPS:
        out["groups_truncated"] = f"{len(items) - MAX_GROUPS} more groups not shown"
    return out


def tool_list_leads(session: Session, user: dict, inp: dict) -> dict:
    cte, where, params = _lead_base(session, user, inp)
    limit, offset = inp.get("limit", 20), inp.get("offset", 0)
    order = {
        "added_desc": "b.created_at DESC NULLS LAST, b.id DESC", "added_asc": "b.created_at ASC NULLS LAST, b.id",
        "confirmed_desc": "b.confirmed_at DESC NULLS LAST, b.id DESC", "name_asc": "LOWER(b.name), b.id",
        "last_activity_desc": "last_at DESC NULLS LAST, b.id DESC", "next_follow_up_asc": "nf_date ASC NULLS LAST, b.id",
    }[inp.get("sort", "added_desc")]
    total = int(session.exec(text(f"{cte} SELECT COUNT(*) FROM b WHERE {where}"), params=params).one()[0])
    rows = session.exec(text(f"""{cte}
        SELECT * FROM (
            SELECT b.*,
                   (SELECT MAX(j.created_at) FROM {T_JOURNEY} j WHERE j.client_id = b.id) AS last_at,
                   (SELECT j.follow_up_date FROM {T_JOURNEY} j WHERE j.client_id = b.id AND {PENDING_FOLLOWUP_WHERE}
                    ORDER BY j.created_at DESC, j.id DESC LIMIT 1) AS nf_date,
                   (SELECT COALESCE(j.meeting_mode, 'Call') FROM {T_JOURNEY} j WHERE j.client_id = b.id AND {PENDING_FOLLOWUP_WHERE}
                    ORDER BY j.created_at DESC, j.id DESC LIMIT 1) AS nf_mode
            FROM b WHERE {where}
        ) b ORDER BY {order} LIMIT :lim OFFSET :off
    """), params={**params, "lim": limit, "off": offset}).mappings().all()
    leads = []
    for r in rows:
        leads.append({
            "id": r["id"], "name": r["name"], "status": _label_status(r["st"]), "source": _source_label(r["src"]),
            "website_form": r["web_form"], "handled_by": (r["handled_by"] or "").strip() or None,
            "city": (r["city"] or "").strip() or None, "state": (r["state"] or "").strip() or None,
            "lead_type": r["lead_type"], "temperature": r["lead_temperature"], "baskets": r["category_interest"] or None,
            "referred_by": (r["referred_by"] or "").strip() or None, "added_on": _iso(r["created_at"]),
            "first_confirmed_on": _iso(r["confirmed_at"]), "last_activity_on": _iso(r["last_at"]),
            "next_follow_up": {"date": _iso(r["nf_date"]), "mode": r["nf_mode"]} if r["nf_date"] else None,
            "expected_investment_date": _iso(r["expected_investment_date"]),
            "subscriber_check": VERDICT_LABEL.get(r["verdict"] or "unchecked") if r["st"] == "Subscribed" else None,
        })
    # Blank fields are left out to keep rows small; rows past ~20k characters are dropped (and said so).
    leads = [{k: v for k, v in lead.items() if v is not None} for lead in leads]
    out = {"filters": _filters_echo(inp), "total": total, "offset": offset, "returned": len(leads), "leads": leads,
           "note": "Fields missing from a row are blank for that lead."}
    while len(leads) > 1 and len(json.dumps(out, default=str)) > MAX_RESULT_CHARS:
        leads.pop()
        out["returned"] = len(leads)
        out["truncated"] = "Fewer rows than asked, to keep the answer small: continue with offset = offset + returned"
    return out


def _person(created_by: Optional[str]) -> str:
    v = (created_by or "").strip()
    if "@" in v:
        return handlers.name_for_user(v.lower())
    return v.title() if v else "Unknown"


def tool_activity_stats(session: Session, user: dict, inp: dict) -> dict:
    _no_contact(inp, "handled_by", "logged_by")
    basis = inp.get("date_basis", "logged")
    d0, d1 = _range(inp, "date_from", "date_to")
    scope, params = _scope(session, user, "c")
    where = [scope]
    date_col = "j.follow_up_date" if basis == "scheduled" else "j.created_at"
    if basis == "scheduled":
        where.append("j.follow_up_date IS NOT NULL AND j.time_slot IS NOT NULL")
    if d0:
        where.append(f"{date_col} >= :d0"); params["d0"] = d0
    if d1:
        where.append(f"{date_col} < :d1"); params["d1"] = d1 + timedelta(days=1)
    if inp.get("kind"):
        where.append(f"{KIND_SQL} = ANY(:kinds)"); params["kinds"] = inp["kind"]
    if inp.get("meeting_mode"):
        where.append("COALESCE(j.meeting_mode, 'Call') = ANY(:modes)"); params["modes"] = inp["meeting_mode"]
    if inp.get("result"):
        where.append("j.follow_up_status = ANY(:results)"); params["results"] = [_status_value(s) for s in inp["result"]]
    if inp.get("handled_by"):
        where.append("c.handled_by ILIKE :hb"); params["hb"] = _like(inp["handled_by"])
    if inp.get("lead_source"):
        where.append("COALESCE(NULLIF(TRIM(c.source), ''), 'portal') = ANY(:srcs)"); params["srcs"] = inp["lead_source"]
    if inp.get("logged_by"):
        q = inp["logged_by"].strip().lower()
        emails = sorted({u["email"] for u in handlers.directory(session)
                         if q in u["canonical"].lower() or q in (u["name"] or "").lower()})
        where.append("(LOWER(COALESCE(j.created_by, '')) = ANY(CAST(:who AS text[])) OR (POSITION('@' IN COALESCE(j.created_by, '')) = 0 AND j.created_by ILIKE :who_like))")
        params["who"], params["who_like"] = emails, _like(q)
    ev = f"""(SELECT j.id, j.client_id, {date_col} AS d, {KIND_SQL} AS kind, COALESCE(j.meeting_mode, 'Call') AS mode,
                    {STATUS_SQL_LABEL.format(x='j.follow_up_status')} AS result, j.created_by AS who,
                    COALESCE(NULLIF(TRIM(c.handled_by), ''), 'Unassigned') AS rm, COALESCE(NULLIF(TRIM(c.source), ''), 'portal') AS src,
                    EXISTS (SELECT 1 FROM {T_JOURNEY} o WHERE o.outcome_for = j.id) AS has_outcome
             FROM {T_JOURNEY} j JOIN {T_CLIENTS} c ON c.id = j.client_id WHERE {' AND '.join(where)}) e"""
    counts = "COUNT(*), COUNT(DISTINCT e.client_id), COUNT(*) FILTER (WHERE e.has_outcome)"
    tot = session.exec(text(f"SELECT {counts} FROM {ev}"), params=params).one()

    def pack(r) -> dict:
        d = {"entries": int(r[0] or 0), "leads": int(r[1] or 0)}
        if basis == "scheduled":
            d["with_outcome_recorded"] = int(r[2] or 0)
        return d

    out = {"date_basis": basis, "filters": _filters_echo(inp, ("group_by",)), "total": pack(tot)}
    groups = inp.get("group_by") or []
    if not groups:
        return out
    gexpr = {"month": _time_key("month", "e.d"), "week": _time_key("week", "e.d"), "day": _time_key("day", "e.d"),
             "kind": "e.kind", "meeting_mode": "e.mode", "result": "e.result", "logged_by": "e.who", "handled_by": "e.rm",
             "lead_source": "e.src"}
    keys = ", ".join(f"{gexpr[g]} AS g{i}" for i, g in enumerate(groups))
    gb = ", ".join(f"g{i}" for i in range(len(groups)))
    rows = session.exec(text(f"SELECT {keys}, {counts} FROM {ev} GROUP BY {gb}"), params=params).all()
    merged: dict = {}
    for r in rows:
        key = []
        for i, g in enumerate(groups):
            v = r[i]
            key.append(_person(v) if g == "logged_by" else KIND_LABEL.get(v, v) if g == "kind"
                       else _source_label(v) if g == "lead_source" else v)
        k = tuple(key)
        acc = merged.setdefault(k, [0, 0, 0])
        # Two e-mails that read as the same person merge; their distinct leads are then an upper bound.
        acc[0] += int(r[len(groups)] or 0); acc[1] += int(r[len(groups) + 1] or 0); acc[2] += int(r[len(groups) + 2] or 0)
    items = [{**dict(zip(groups, k)), **pack(v)} for k, v in merged.items()]
    if any(g in ("month", "week", "day") for g in groups):
        items.sort(key=lambda it: tuple(str(it[g]) for g in groups))
    else:
        items.sort(key=lambda it: (-it["entries"], tuple(str(it[g]) for g in groups)))
    out["groups"] = items[:MAX_GROUPS]
    if len(items) > MAX_GROUPS:
        out["groups_truncated"] = f"{len(items) - MAX_GROUPS} more groups not shown"
    return out


def tool_funnel_summary(session: Session, user: dict, inp: dict) -> dict:
    cte, where, params = _lead_base(session, user, inp)
    p = dict(params)
    tot = session.exec(text(f"{cte} SELECT {OUTCOME_COUNTS}, COUNT(*) FILTER (WHERE b.st IS NULL) FROM b WHERE {where}"), params=p).one()
    pipeline = _outcomes(tot[:5])
    pipeline["no_follow_up_yet"] = int(tot[5] or 0)
    pipeline["conversion_rate_pct"] = _pct(pipeline["confirmed"], pipeline["leads"])
    stages = session.exec(text(f"""{cte} SELECT {STATUS_SQL_LABEL.format(x='b.st')}, COUNT(*) FROM b
        WHERE {where} AND COALESCE(b.st, '') NOT IN {CLOSED_SQL} GROUP BY 1 ORDER BY 2 DESC, 1"""), params=p).all()
    conv = session.exec(text(f"""{cte} SELECT EXTRACT(EPOCH FROM (b.confirmed_at - b.created_at)) / 86400.0 FROM b
        WHERE {where} AND b.confirmed_at IS NOT NULL AND b.created_at IS NOT NULL"""), params=p).all()
    days = [max(0.0, float(r[0])) for r in conv]
    srcs = session.exec(text(f"{cte} SELECT b.src, {OUTCOME_COUNTS} FROM b WHERE {where} GROUP BY 1 ORDER BY 2 DESC, 1"), params=p).all()
    sub = session.exec(text(f"""{cte} SELECT COALESCE(b.verdict, 'unchecked'), COUNT(*) FROM b
        WHERE {where} AND b.st = 'Subscribed' GROUP BY 1"""), params=p).all()
    sub_counts = {v: 0 for v in VERDICTS}
    sub_counts.update({r[0]: int(r[1]) for r in sub})
    confirmed_now = sum(sub_counts.values())
    # Today's position, the Leads screen strip's rules (follow-ups asked for when a lead was closed still count).
    today = session.exec(text(f"""{cte}, x AS (
            SELECT b.follow_up_reminder AS d, COALESCE(b.st, '') NOT IN {CLOSED_SQL} AS open,
                   (COALESCE(b.st, '') NOT IN {CLOSED_SQL} OR (b.follow_up_reminder IS NOT NULL
                    AND {pending_kind_expr('b')} = 'close')) AS live
            FROM b WHERE {where})
        SELECT CURRENT_DATE, COUNT(*) FILTER (WHERE live AND d = CURRENT_DATE), COUNT(*) FILTER (WHERE live AND d < CURRENT_DATE),
               COUNT(*) FILTER (WHERE live AND d BETWEEN CURRENT_DATE AND CURRENT_DATE + 6) FROM x"""), params=p).one()
    meet = session.exec(text(f"""{cte} SELECT COUNT(*) FILTER (WHERE l.follow_up_date = CURRENT_DATE),
               COUNT(*) FILTER (WHERE l.follow_up_date BETWEEN CURRENT_DATE AND CURRENT_DATE + 7),
               COUNT(*) FILTER (WHERE l.follow_up_date BETWEEN CURRENT_DATE AND CURRENT_DATE + 7 AND COALESCE(l.meeting_mode, 'Call') = 'In-Person')
        FROM (SELECT DISTINCT ON (j.client_id) j.client_id, j.follow_up_date, j.time_slot, j.meeting_mode, j.follow_up_status
              FROM {T_JOURNEY} j JOIN b ON b.id = j.client_id WHERE {where}
              ORDER BY j.client_id, j.created_at DESC, j.id DESC) l
        WHERE l.time_slot IS NOT NULL AND COALESCE(l.follow_up_status, '') NOT IN {CLOSED_SQL}"""), params=p).one()
    out = {
        "filters": _filters_echo(inp),
        "pipeline": pipeline,
        "open_by_stage": [{"status": r[0], "leads": int(r[1])} for r in stages],
        "time_to_first_confirmation_days": {
            "confirmed_leads": len(days),
            "average": round(sum(days) / len(days), 1) if days else None, "median": round(median(days), 1) if days else None,
            "fastest": round(min(days), 1) if days else None, "slowest": round(max(days), 1) if days else None},
        "by_source": [{"source": _source_label(r[0]), **_outcomes(r[1:6]),
                       "conversion_pct": _pct(int(r[3] or 0), int(r[1] or 0))} for r in srcs],
        "confirmed_vs_really_subscribed": {
            "confirmed_now": confirmed_now, **{k: sub_counts[k] for k in VERDICTS},
            "verified_pct": _pct(sub_counts["subscribed"], confirmed_now)},
        "today": {"date": _iso(today[0]), "follow_ups_due_today": int(today[1] or 0), "follow_ups_overdue": int(today[2] or 0),
                  "follow_ups_due_next_7_days": int(today[3] or 0), "meetings_today": int(meet[0] or 0),
                  "meetings_next_7_days": int(meet[1] or 0), "in_person_next_7_days": int(meet[2] or 0)},
    }
    out["website_forms"] = _website_forms(session, user, inp)
    return _cap(out)


def _website_forms(session: Session, user: dict, inp: dict) -> Optional[dict]:
    """Website form submissions received in the period: the Website Leads screen (admin: every submission;
    others: the ones that became leads they can see)."""
    if not _has_table(session, T_WEB):
        return None
    d0, d1 = _day(inp.get("added_from")), _day(inp.get("added_to"))
    owners = accessible_owner_emails(session, user)
    conds, params = (["TRUE"], {}) if owners is None else \
        (["w.client_id IS NOT NULL AND LOWER(COALESCE(c.owner_email, '')) = ANY(:owners)"], {"owners": owners})
    if d0:
        conds.append("w.received_at >= :w0"); params["w0"] = d0
    if d1:
        conds.append("w.received_at < :w1"); params["w1"] = d1 + timedelta(days=1)
    base = f"FROM {T_WEB} w LEFT JOIN {T_CLIENTS} c ON c.id = w.client_id WHERE {' AND '.join(conds)}"
    st = latest_status_expr("c")
    rows = session.exec(text(f"""
        SELECT COALESCE(MAX(w.form_name), w.form_id), COUNT(*), COUNT(*) FILTER (WHERE w.status = 'new'),
               COUNT(*) FILTER (WHERE w.status IN ('assigned', 'merged')), COUNT(*) FILTER (WHERE w.status = 'ignored'),
               COUNT(*) FILTER (WHERE w.client_id IS NOT NULL AND COALESCE({st}, '') = 'Subscribed')
        {base} GROUP BY w.form_id ORDER BY 2 DESC LIMIT 20"""), params=params).all()
    forms = [{"form": r[0], "submissions": int(r[1]), "new": int(r[2]), "became_leads": int(r[3]), "ignored": int(r[4]),
              "whose_lead_is_confirmed": int(r[5])} for r in rows]
    tot = {k: sum(f[k] for f in forms) for k in ("submissions", "new", "became_leads", "ignored", "whose_lead_is_confirmed")}
    return {"received_from": inp.get("added_from"), "received_to": inp.get("added_to"), **tot, "by_form": forms,
            "note": "Counted per submission, by the day it was received; became_leads = assigned to an RM or added to an existing lead."}


def tool_lead_business_summary(session: Session, user: dict, inp: dict) -> dict:
    if not _is_owner(session, user):           # checked again here, not only in the catalog
        raise HTTPException(status_code=404, detail="Unknown tool")
    from database import engine
    state, result = lead_business._ensure(session, engine)
    result = result or {}
    f = result.get("file")
    return {"state": state, "file": {"name": f.get("name"), "uploaded_at": _iso(f.get("uploaded_at"))} if f else None,
            "computed_at": result.get("computed_at"), "totals": result.get("totals"),
            "definitions": ("business = amount actually paid over every paid cycle (all time); since_lead = cycles that started on "
                            "or after the day the lead came in; list_value = plan price; discount = offer discount given; "
                            "current_price = what active baskets pay on their latest cycle; confirmed = confirmed leads; found = "
                            "found in the subscriber file; new_clients = first paid on or after the lead came in.")}


RUNNERS = {"lead_stats": tool_lead_stats, "list_leads": tool_list_leads, "activity_stats": tool_activity_stats,
           "funnel_summary": tool_funnel_summary, "lead_business_summary": tool_lead_business_summary}


# ---------------------------------------------------------------- the brief

BRIEF = """This is the CRM section of the Niveshaay dashboard: prospective clients ("leads") that the team follows up until they subscribe to a Niveshaay equity basket (smallcase), say no, or are handed to the AIF team.

{scope}

Definitions (the same the CRM screens use):
- Lead: one row in the CRM's lead list. "Added" (when it came in) is the day it entered the CRM, in India time; "leads in November 2026" means leads added 2026-11-01 to 2026-11-30. Months and weeks are India time; weeks start on Monday.
- Current status: the status on the lead's newest follow-up (journey) entry that carries one; a lead with none is "No follow-up yet". Statuses: Interested, Call Back, Not Reachable, Not Interested (outcomes an RM records), Confirmed, Transferred to AIF, Revived, and older ones (NPC, Busy, Switch Off, Closed, Other).
- Confirmed: the lead subscribed (stored as "Subscribed", always shown as "Confirmed"). "Confirmed in <period>" counts leads whose first confirmation falls in the period, as Analytics does. Leads are also confirmed automatically by the daily subscriber check, but only when, on or after the day the lead came in, the person (matched by mobile number or e-mail) paid for their first subscription or a new basket; renewals and existing subscriptions don't count.
- Closed leads: Confirmed, Not Interested, Transferred to AIF. Every other lead (including No follow-up yet and Revived) is open.
- Really subscribed (subscriber check): each confirmed lead is looked up in the latest subscriber file. subscribed = has an active basket; not_active = in the file but no active basket; not_found = not in the file; unchecked = not checked yet.
- Conversion rate = confirmed leads / all leads in the same set. Time to convert = days from added to first confirmation.
- Source: Added in the CRM (portal), Excel / CSV upload, WhatsApp, From AIF team (partner), Website forms (website), Transferred from WhatsApp (whatsapp_chat: a chat on the dashboard's WhatsApp inbox passed to Jay), Transferred from Email (email_chat: an e-mail thread on the dashboard's Email section, the research mailbox, passed to Jay). Website leads also carry the form they came through: Subscribe, Book a Call, Send Us a Message, Campaign Form. Website form submissions are counted separately on the Website Leads screen: each is assigned (became a lead), merged into an existing lead, ignored (spam/test) or new; today every submission is assigned automatically on arrival.
- RM: the lead's "Handled By" relationship manager. Each lead also has an owner (who added it); visibility follows the owner.
- Activity (journey entries): meeting = a follow-up booked on a date and 30-minute slot, by phone call, online or in person; call = a call logged; outcome = the result recorded after a meeting; note; close (confirmed / not interested / transferred); revive. "Meetings on <day>" means booked meetings scheduled for that day (the Meetings screen); the Physical Meetings screen shows In-Person ones only. Analytics' team activity counts entries by the day they were recorded.
- Follow-ups due / overdue: the date of the lead's pending follow-up (one whose outcome is not recorded yet) on open leads.
- Lead attributes: type (Small HNI, Ultra HNI, Family Office, Affluent), temperature (Hot, Warm, Cold), baskets of interest (Green Energy, TechStack, Trends Trilogy, IPO Basket, Consumer Trends, Make in India, Mid & Small Cap), city, state, referred by, expected investment date. Many leads leave these blank ("Not set").

Using the tools:
- Turn relative dates ("this month", "last week") into YYYY-MM-DD ranges yourself; all ranges are inclusive.
- lead_stats for counts and breakdowns, list_leads for individual leads, activity_stats for meetings / calls / follow-up work, funnel_summary for the overall picture and conversion.
- Results never include phone numbers, e-mail addresses or notes, and you cannot filter by them; say so if asked.{owner}"""

ADMIN_SCOPE = "This user is a CRM admin: the figures cover every lead in the CRM."
RM_SCOPE = ("This user is a relationship manager: every figure covers only the leads this user can see in the CRM, i.e. "
            "their own leads plus leads teammates shared with them (website submissions: only those that became such leads). "
            "Team-wide totals are not available to them.")
OWNER_NOTE = ("\n- lead_business_summary (private to this user) gives the business brought by confirmed leads from the "
              "Business analysis subscriber file: amounts paid, discounts, current price, new vs existing clients.")


def _is_owner(session: Session, user: dict) -> bool:
    try:
        return lead_business.is_owner(session, user)
    except Exception:
        logger.exception("Owner check failed")
        session.rollback()
        return False


def _catalog(session: Session, user: dict) -> tuple:
    owner = _is_owner(session, user)
    tools = TOOLS + ([OWNER_TOOL] if owner else [])
    brief = BRIEF.format(scope=ADMIN_SCOPE if user.get("role") == "admin" else RM_SCOPE, owner=OWNER_NOTE if owner else "")
    return brief, tools


# ---------------------------------------------------------------- routes

@router.get("/catalog")
def catalog(session: Session = Depends(ro_session), user: dict = Depends(get_current_user)):
    brief, tools = _catalog(session, user)
    return {"brief": brief, "tools": tools}


def _run_sync(session: Session, user: dict, tool: str, inp: dict) -> dict:
    _brief, tools = _catalog(session, user)
    spec = next((t for t in tools if t["name"] == tool), None)
    if spec is None:
        raise HTTPException(status_code=404, detail="Unknown tool")
    try:
        _check(spec["input_schema"], inp, "input")
        return {"result": _cap(RUNNERS[tool](session, user, inp))}
    except BadInput as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.post("/run")
async def run(request: Request, session: Session = Depends(ro_session), user: dict = Depends(get_current_user)):
    try:
        body = json.loads(await request.body() or b"null")
    except ValueError:
        raise HTTPException(status_code=400, detail="The body must be JSON: {\"tool\": \"<name>\", \"input\": {...}}")
    if not isinstance(body, dict) or not isinstance(body.get("tool"), str):
        raise HTTPException(status_code=400, detail="The body must be {\"tool\": \"<name>\", \"input\": {...}}")
    extra = sorted(set(body) - {"tool", "input"})
    if extra:
        raise HTTPException(status_code=400, detail=f"Unknown body field(s): {', '.join(extra)}; send only tool and input")
    inp = body.get("input", {})
    if inp is None:
        inp = {}
    if not isinstance(inp, dict):
        raise HTTPException(status_code=400, detail="input must be an object")
    return await run_in_threadpool(_run_sync, session, user, body["tool"], inp)
