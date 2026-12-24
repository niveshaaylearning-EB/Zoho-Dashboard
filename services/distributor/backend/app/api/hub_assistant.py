"""Read-only question tools for the hub's AI assistant.

GET  /api/hub-assistant/catalog  -> {"brief", "tools"}: what this section holds and the tools it offers.
POST /api/hub-assistant/run      -> {"result"}: runs one tool, {"tool": name, "input": {...}}.

Behind the same trusted-hub sign-in as every other route (current_user). Every query runs in a READ ONLY
transaction with a 15 s statement timeout and bound parameters; nothing here writes, sends or starts a job.
Never returned: phone numbers, email addresses (recipients included), PAN, ARN numbers, addresses.
Scoping mirrors the screens: every signed-in user sees every prospect (Prospect Database, Overview, Sales
Pipeline) and the logged activities; emails sent with "Email distributor" (the Sent Emails screen) are counted
only for admin, manager and RM, and an RM only for the prospects assigned to them.
"""

import json
import re
from types import SimpleNamespace
from datetime import date, datetime, time, timedelta, timezone
from typing import Any
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.orm import Session

from ..db import get_db
from ..enums import (
    ArnStatus,
    ContactStatus,
    DistributorCategory,
    IdentityStatus,
    JobStatus,
    JobType,
    PipelineStatus,
    Product,
    ReviewStatus,
    Role,
    SourceKey,
)
from ..models import User
from ..security import current_user

router = APIRouter(prefix="/api/hub-assistant", tags=["hub-assistant"])

IST = ZoneInfo("Asia/Kolkata")
STATEMENT_TIMEOUT_MS = 15000
RESULT_CAP = 20000
MAX_GROUPS = 100
DIRECT_EMAIL_LIKE = "Email distributor [%"  # services/direct_email.DETAIL_PREFIX + " ["
DIRECT_EMAIL_ROLES = (Role.ADMIN, Role.MANAGER, Role.RM)  # the Sent Emails screen (can_edit_pipeline)

SOURCE_LABELS = {  # as the Prospect Database shows them
    "amfi_directory_import": "AMFI directory", "licensed_arn_feed": "Licensed ARN feed", "google_places": "Google Places",
    "search_api": "Web search", "company_website": "Company website", "linkedin_manual_import": "LinkedIn (manual)",
    "linkedin_apify": "LinkedIn (Apify)", "manual_entry": "Manual entry", "csv_import": "Research import",
    "amc_disclosure_list": "AMC disclosure list",
}
# "Type" MF / PMS / AIF: the firm's category says so, or a product claim with evidence does.
TYPES = {"MF": (DistributorCategory.MFD.value, Product.MUTUAL_FUNDS.value),
         "PMS": (DistributorCategory.PMS_DISTRIBUTOR.value, Product.PMS.value),
         "AIF": (DistributorCategory.AIF_DISTRIBUTOR.value, Product.AIF.value)}
PRIORITIES = ["High Priority", "Medium Priority", "Low Priority", "Not scored"]


def _vals(e) -> list[str]:
    return [m.value for m in e]


# ------------------------------------------------------------------ tool schemas

DATE = {"type": "string", "pattern": r"^\d{4}-\d{2}-\d{2}$"}
MONTH = {"type": "string", "pattern": r"^\d{4}-\d{2}$"}

PROSPECT_FILTERS = {
    "added_month": {**MONTH, "description": "Prospects added (discovered/imported) in this month, IST, YYYY-MM."},
    "added_from": {**DATE, "description": "Added on or after this date (IST, YYYY-MM-DD)."},
    "added_to": {**DATE, "description": "Added on or before this date (IST, YYYY-MM-DD, inclusive)."},
    "type": {"type": "string", "enum": list(TYPES),
             "description": "MF, PMS or AIF: the Distributor Category says so or a product with evidence does."},
    "category": {"type": "string", "enum": _vals(DistributorCategory), "description": "Distributor Category column."},
    "product": {"type": "string", "enum": _vals(Product), "description": "Products Sold column (evidence-backed claims)."},
    "pipeline_status": {"type": "string", "enum": _vals(PipelineStatus),
                        "description": "Sales Pipeline stage (the table's Outreach Status column)."},
    "arn_status": {"type": "string", "enum": _vals(ArnStatus)},
    "contact_status": {"type": "string", "enum": _vals(ContactStatus), "description": "Contact Verification column."},
    "identity_status": {"type": "string", "enum": _vals(IdentityStatus)},
    "review_status": {"type": "string", "enum": _vals(ReviewStatus)},
    "in_verification_queue": {"type": "boolean", "description": "true = on the Verification Queue screen."},
    "priority": {"type": "string", "enum": PRIORITIES, "description": "Lead priority band (80+, 60-79, below 60)."},
    "min_score": {"type": "integer", "minimum": 0, "maximum": 100, "description": "Lead Score at least."},
    "max_score": {"type": "integer", "minimum": 0, "maximum": 100, "description": "Lead Score at most."},
    "city": {"type": "string", "maxLength": 100,
             "description": "A metro as configured (e.g. 'Mumbai' matches 'Mumbai and Navi Mumbai'), 'Rest of India', "
                            "or another city name as recorded."},
    "state": {"type": "string", "maxLength": 100},
    "source": {"type": "string", "enum": _vals(SourceKey), "description": "Has evidence from this source."},
    "assigned_rm": {"type": "string", "maxLength": 100,
                    "description": "Part of the assigned RM's name, or 'unassigned'."},
    "name_contains": {"type": "string", "maxLength": 100, "description": "Part of the firm / distributor name."},
    "do_not_contact": {"type": "boolean"},
}
PROSPECT_GROUPS = ["month", "pipeline_status", "type", "category", "product", "arn_status", "contact_status",
                   "identity_status", "review_status", "priority", "score_band", "city", "metro", "state", "source",
                   "assigned_rm"]
LIST_SORTS = ["score", "newest", "oldest", "name", "last_contacted", "next_follow_up"]

OUTREACH_GROUPS = ["month", "day", "channel", "status", "program", "track", "activity_type", "to_status",
                   "logged_by", "city"]
JOB_GROUPS = ["month", "job_type", "status"]


def _obj(props: dict, required: list[str] | None = None) -> dict:
    return {"type": "object", "properties": props, "required": required or [], "additionalProperties": False}


TOOLS = [
    {
        "name": "prospect_stats",
        "description": "Count distributor prospects (merged duplicates excluded, as on every screen) with filters, "
                       "optionally grouped by one or two dimensions. Use for 'how many ... added in <month>', "
                       "'how many in stage X', breakdowns by city / type / status / score band, progress to city targets "
                       "(group_by metro).",
        "input_schema": _obj({
            **PROSPECT_FILTERS,
            "group_by": {"type": "array", "items": {"type": "string", "enum": PROSPECT_GROUPS}, "maxItems": 2,
                         "description": "Up to two dimensions. type, product and source can count a prospect in "
                                        "more than one group."},
        }),
    },
    {
        "name": "list_prospects",
        "description": "List distributor prospects as the Prospect Database shows them (no phone, email or address): "
                       "prospect ID, name, category, products, city, state, ARN status, lead score and priority, "
                       "pipeline stage, assigned RM, added date, last contacted, next follow-up. Same filters as "
                       "prospect_stats. Default sort: highest score first.",
        "input_schema": _obj({
            **PROSPECT_FILTERS,
            "sort": {"type": "string", "enum": LIST_SORTS},
            "limit": {"type": "integer", "minimum": 1, "maximum": 50, "description": "Default 20."},
        }),
    },
    {
        "name": "outreach_stats",
        "description": "Count outreach: messages sent to distributors (Send Communication tracks and 'Email distributor' "
                       "emails) and activities logged on prospects (notes, calls, emails, meetings, status changes, "
                       "follow-ups). Filters by date (IST), kind, channel, status, program, activity type; group by "
                       "month/day/status/channel/program/track/activity type/new stage/who logged it/city. Also returns "
                       "how many distinct distributors were reached.",
        "input_schema": _obj({
            "kind": {"type": "string", "enum": ["messages", "activities"], "description": "Default messages."},
            "month": {**MONTH, "description": "IST, YYYY-MM."},
            "date_from": {**DATE, "description": "IST, inclusive."},
            "date_to": {**DATE, "description": "IST, inclusive."},
            "channel": {"type": "string", "enum": ["email", "whatsapp"], "description": "Messages only."},
            "status": {"type": "string", "enum": ["sent", "failed", "skipped", "queued"], "description": "Messages only."},
            "program": {"type": "string", "enum": ["send_communication", "email_distributor"],
                        "description": "Messages only: a Send Communication track, or one-off 'Email distributor' emails."},
            "track": {"type": "string", "maxLength": 100, "description": "Messages only: part of the track name."},
            "activity_type": {"type": "string", "enum": ["note", "call", "email", "meeting", "status_change", "follow_up"],
                              "description": "Activities only."},
            "to_status": {"type": "string", "enum": _vals(PipelineStatus),
                          "description": "Activities only: stage the prospect was moved to."},
            "city": {"type": "string", "maxLength": 100, "description": "The prospect's city, as in prospect_stats."},
            "group_by": {"type": "array", "items": {"type": "string", "enum": OUTREACH_GROUPS}, "maxItems": 2},
        }),
    },
    {
        "name": "job_stats",
        "description": "Discovery Control runs: how many discovery / enrichment / verification / scoring / LinkedIn jobs ran, "
                       "their status, and the records they found, created and updated, API calls and estimated cost. "
                       "Filter by created date (IST), job type, status; group by month, job_type or status.",
        "input_schema": _obj({
            "month": {**MONTH, "description": "IST, YYYY-MM."},
            "date_from": {**DATE, "description": "IST, inclusive."},
            "date_to": {**DATE, "description": "IST, inclusive."},
            "job_type": {"type": "string", "enum": _vals(JobType)},
            "status": {"type": "string", "enum": _vals(JobStatus)},
            "group_by": {"type": "array", "items": {"type": "string", "enum": JOB_GROUPS}, "maxItems": 2},
        }),
    },
]
TOOLS_BY_NAME = {t["name"]: t for t in TOOLS}

BRIEF = """Section: Distributor (Niveshaay Distributor Intelligence). It holds mutual fund / PMS / AIF distributor prospects across India, toward a target pipeline, and the outreach to them. All data is real and sourced; nothing is generated.

Prospect = one firm or individual distributor ("Company / Distributor" name as shown in the Prospect Database). Merged duplicates are never counted, as on every screen. Each prospect has:
- Added date: when the record was created in this section (discovered by a job or imported). "Added / discovered / imported in <month>" means this date, in IST. Most records came from AMFI directory imports (AMFI-registered ARN holders), plus AMC disclosure lists and research imports.
- Distributor Category: AMFI-registered Mutual Fund Distributor, PMS Distributor, AIF Distributor, Wealth Management Company, Independent Financial Advisor, Multi-product Investment Distribution Firm, Independent Wealth Advisor, Financial Product Distribution Firm, Unclassified (none recorded counts as Unclassified).
- Products Sold: evidence-backed product claims (Mutual Funds, PMS, AIF, Equity Advisory, Broking, Insurance, Multi-product Wealth Distribution); many prospects have none. "Type" MF / PMS / AIF in the tools = the category says so OR a product claim does (so an AMFI MF distributor whose website shows PMS counts as both).
- City: metros are configured with a lead target (Overview "progress to target"); a prospect outside them is "Rest of India". Metro names are as configured, e.g. "Mumbai and Navi Mumbai", "Delhi NCR", "Tiruchirappalli (Trichy)". State as recorded (AMFI spelling, grouped case-insensitively).
- Verification, four separate dimensions: ARN status (Verified Active, Verified Expired, Suspended / Terminated, Not Found, Not Applicable, Pending Verification); identity (Verified, Partially Verified, Unverified); contact verification (Manually Confirmed, Deliverability Checked, Publicly Listed, Format Validated, Unverified, Invalid; the Overview's "contact verified" = Publicly Listed or better); review status (Pending Review, Approved, Rejected, Flagged). The Verification Queue = Flagged, or Pending Review while the stage is Verification Pending.
- Lead Score: 0-100, explainable (products 30, identity 25, contacts 20, activity 15, fit 10); overrides by a manager count. Priority: High 80-100, Medium 60-79, Low below 60, or Not scored.
- Pipeline stage (Sales Pipeline; the table calls it Outreach Status): New Prospect, Verification Pending, Ready for Outreach, Contacted, Follow-up Required, Interested, Meeting Scheduled, Proposal Shared, Partnership Under Review, Converted, Not Interested, Do Not Contact. Contacted through Converted are the outreach stages.
- Assigned RM, last contacted, next follow-up, do-not-contact flag.
- Source: where the record was found (AMFI directory, AMC disclosure list, Research import, Google Places, Web search, Company website, LinkedIn, Manual entry). As a filter it means "has evidence from that source"; grouped, it counts the source(s) the firm's name came from (a prospect can count under several).

Outreach: messages are Send Communication track messages (email or WhatsApp; status sent, failed, skipped or queued) and one-off "Email distributor" emails (the Sent Emails screen). Activities are what users log on a prospect: note, call, email, meeting, status change (with the new stage), follow-up; sending an "Email distributor" email also logs a note. "Distributors reached" = distinct prospects with at least one sent message.

Jobs (Discovery Control): discovery, website finding and enrichment, ARN and contact verification, classification, scoring, duplicate detection, LinkedIn people, and maintenance jobs, each with records found / created / updated.

Visibility: every user of the section sees all prospects and activities. "Email distributor" emails are counted only for admin, manager and RM users (an RM: only for prospects assigned to them); for others the tools say they are left out.

Privacy: the tools never return phone numbers, email addresses, ARN numbers or addresses. Dates are IST. Counts are live."""


# ------------------------------------------------------------------ input checking

class BadInput(ValueError):
    pass


def _check(schema: dict, value, where: str = "input"):
    t = schema.get("type")
    if t == "object":
        if not isinstance(value, dict):
            raise BadInput(f"{where} must be an object")
        props = schema["properties"]
        extra = sorted(set(value) - set(props))
        if extra:
            raise BadInput(f"Unknown field(s) {', '.join(extra)}. Allowed: {', '.join(props)}")
        for k in schema.get("required", []):
            if k not in value:
                raise BadInput(f"{k} is required")
        for k, v in value.items():
            if v is not None:
                _check(props[k], v, k)
        return
    if t == "array":
        if not isinstance(value, list):
            raise BadInput(f"{where} must be a list")
        if len(value) > schema.get("maxItems", 1000):
            raise BadInput(f"{where} takes at most {schema['maxItems']} values")
        if len(set(map(str, value))) != len(value):
            raise BadInput(f"{where} lists a value twice")
        for i, v in enumerate(value):
            _check(schema["items"], v, f"{where}[{i}]")
        return
    if t == "string":
        if not isinstance(value, str):
            raise BadInput(f"{where} must be a string")
        if "enum" in schema and value not in schema["enum"]:
            raise BadInput(f"{where} must be one of: {', '.join(schema['enum'])}")
        if len(value) > schema.get("maxLength", 10_000):
            raise BadInput(f"{where} is too long (at most {schema['maxLength']} characters)")
        if "pattern" in schema and not re.fullmatch(schema["pattern"], value):
            raise BadInput(f"{where} must look like {'YYYY-MM-DD' if 'd{2}-' in schema['pattern'] else 'YYYY-MM'}")
        return
    if t == "integer":
        if not isinstance(value, int) or isinstance(value, bool):
            raise BadInput(f"{where} must be a whole number")
        if value < schema.get("minimum", value) or value > schema.get("maximum", value):
            raise BadInput(f"{where} must be between {schema['minimum']} and {schema['maximum']}")
        return
    if t == "boolean":
        if not isinstance(value, bool):
            raise BadInput(f"{where} must be true or false")


def _ist_start(d: date) -> datetime:
    return datetime.combine(d, time.min, IST).astimezone(timezone.utc)


def _date_range(inp: dict, month_key: str, from_key: str, to_key: str) -> tuple[datetime | None, datetime | None, dict]:
    """UTC bounds [start, end) for an IST month and/or inclusive IST dates, plus the range as understood."""
    start = end = None
    shown: dict = {}
    try:
        if inp.get(month_key):
            y, m = map(int, inp[month_key].split("-"))
            first = date(y, m, 1)
            nxt = date(y + (m == 12), m % 12 + 1, 1)
            start, end = _ist_start(first), _ist_start(nxt)
            shown = {"from": first.isoformat(), "to": (nxt - timedelta(days=1)).isoformat()}
        if inp.get(from_key):
            d = date.fromisoformat(inp[from_key])
            start = max(start, _ist_start(d)) if start else _ist_start(d)
            shown["from"] = max(shown.get("from", ""), d.isoformat())
        if inp.get(to_key):
            d = date.fromisoformat(inp[to_key])
            e = _ist_start(d + timedelta(days=1))
            end = min(end, e) if end else e
            shown["to"] = min(shown.get("to", "9999"), d.isoformat())
    except ValueError as e:
        raise BadInput(f"Not a real date or month: {e}")
    if start and end and start >= end:
        raise BadInput("The date range is empty: the start is after the end")
    return start, end, shown


# ------------------------------------------------------------------ SQL building

class Q:
    """WHERE clauses with bound parameters."""

    def __init__(self):
        self.where: list[str] = []
        self.params: dict = {}
        self.notes: list[str] = []

    def p(self, value) -> str:
        name = f"p{len(self.params)}"
        self.params[name] = value
        return f":{name}"

    def add(self, clause: str) -> None:
        self.where.append(clause)

    def sql(self) -> str:
        return " AND ".join(self.where) or "TRUE"


def _like(s: str) -> str:
    return "%" + s.strip().lower().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"


def _resolve_city(conn, raw: str) -> tuple[str, int | None, str | None]:
    """('metro', id, name) | ('rest', None, None) | ('name', None, raw city)."""
    c = " ".join(raw.split()).lower()
    if not c:
        raise BadInput("city is empty")
    if c in ("rest of india", "rest-of-india", "outside metros"):
        return "rest", None, None
    rows = conn.execute(text("SELECT id, name, aliases FROM cities ORDER BY sort_order, id")).all()
    exact = [r for r in rows if r.name.lower() == c]
    if not exact:
        exact = [r for r in rows if c in [str(a).lower() for a in (r.aliases or [])]]
    if not exact:
        exact = [r for r in rows if re.search(r"\b" + re.escape(c) + r"\b", r.name.lower())]
    if len(exact) > 1:
        raise BadInput(f"city '{raw}' matches several metros: {', '.join(r.name for r in exact)}. Use the full name.")
    if exact:
        return "metro", exact[0].id, exact[0].name
    return "name", None, raw.strip()


def _prospect_where(conn, inp: dict) -> Q:
    q = Q()
    q.add("o.merged_into_id IS NULL")
    start, end, shown = _date_range(inp, "added_month", "added_from", "added_to")
    if start:
        q.add(f"o.created_at >= {q.p(start)}")
    if end:
        q.add(f"o.created_at < {q.p(end)}")
    if shown:
        q.notes.append(f"Added between {shown.get('from', 'the start')} and {shown.get('to', 'today')} (IST).")
    if inp.get("type"):
        cat, prod = TYPES[inp["type"]]
        q.add(f"(o.category = {q.p(cat)} OR EXISTS (SELECT 1 FROM product_specializations ps "
              f"WHERE ps.organization_id = o.id AND ps.product = {q.p(prod)}))")
    if inp.get("category"):
        if inp["category"] == DistributorCategory.UNCLASSIFIED:
            q.add(f"(o.category IS NULL OR o.category = {q.p(inp['category'])})")
        else:
            q.add(f"o.category = {q.p(inp['category'])}")
    if inp.get("product"):
        q.add(f"EXISTS (SELECT 1 FROM product_specializations ps WHERE ps.organization_id = o.id "
              f"AND ps.product = {q.p(inp['product'])})")
    for key, col in (("pipeline_status", "o.pipeline_status"), ("arn_status", "o.arn_status"),
                     ("contact_status", "o.contact_status"), ("identity_status", "o.identity_status"),
                     ("review_status", "o.review_status")):
        if inp.get(key):
            q.add(f"{col} = {q.p(inp[key])}")
    if inp.get("in_verification_queue") is not None:
        cond = (f"(o.review_status = {q.p(ReviewStatus.FLAGGED.value)} OR (o.review_status = "
                f"{q.p(ReviewStatus.PENDING.value)} AND o.pipeline_status = {q.p(PipelineStatus.VERIFICATION_PENDING.value)}))")
        q.add(cond if inp["in_verification_queue"] else f"NOT {cond}")
    if inp.get("priority"):
        q.add("o.lead_priority IS NULL" if inp["priority"] == "Not scored" else f"o.lead_priority = {q.p(inp['priority'])}")
    if inp.get("min_score") is not None:
        q.add(f"o.lead_score >= {q.p(inp['min_score'])}")
    if inp.get("max_score") is not None:
        q.add(f"o.lead_score <= {q.p(inp['max_score'])}")
    if inp.get("min_score") is not None and inp.get("max_score") is not None and inp["min_score"] > inp["max_score"]:
        raise BadInput("min_score is above max_score")
    if inp.get("city"):
        _city_clause(conn, q, inp["city"])
    if inp.get("state"):
        q.add(f"upper(trim(o.state)) = {q.p(' '.join(inp['state'].split()).upper())}")
    if inp.get("source"):
        q.add(f"EXISTS (SELECT 1 FROM source_evidence se WHERE se.organization_id = o.id AND se.source_key = {q.p(inp['source'])})")
    if inp.get("assigned_rm"):
        rm = inp["assigned_rm"].strip().lower()
        if rm in ("unassigned", "none", "nobody"):
            q.add("o.assigned_rm_id IS NULL")
        else:
            q.add(f"EXISTS (SELECT 1 FROM users ru WHERE ru.id = o.assigned_rm_id AND lower(ru.full_name) LIKE {q.p(_like(rm))} ESCAPE '\\')")
    if inp.get("name_contains"):
        q.add(f"lower(o.name) LIKE {q.p(_like(inp['name_contains']))} ESCAPE '\\'")
    if inp.get("do_not_contact") is not None:
        q.add("o.do_not_contact" if inp["do_not_contact"] else "NOT o.do_not_contact")
    return q


def _city_clause(conn, q: Q, raw: str) -> None:
    kind, cid, name = _resolve_city(conn, raw)
    if kind == "rest":
        q.add("o.city_id IS NULL")
        q.notes.append("City: Rest of India (outside the configured metros).")
    elif kind == "metro":
        q.add(f"o.city_id = {q.p(cid)}")
        q.notes.append(f"City: metro '{name}'.")
    else:
        q.add(f"lower(trim(o.city_name)) = {q.p(name.lower())}")
        q.notes.append(f"City: '{name}' is not a configured metro; matched the recorded city name.")


MONTH_SQL = "to_char(({col} AT TIME ZONE 'Asia/Kolkata'), 'YYYY-MM')"
DAY_SQL = "to_char(({col} AT TIME ZONE 'Asia/Kolkata'), 'YYYY-MM-DD')"

# dimension -> (label SQL, extra JOIN or None, ordered by key instead of by count)
PROSPECT_DIMS = {
    "month": (MONTH_SQL.format(col="o.created_at"), None, True),
    "pipeline_status": ("o.pipeline_status", None, False),
    "type": ("COALESCE(gt.t, 'Other')", "LEFT JOIN (VALUES ('MF', :tcat_mf, :tprod_mf), ('PMS', :tcat_pms, :tprod_pms), "
             "('AIF', :tcat_aif, :tprod_aif)) AS gt(t, cat, prod) ON (o.category = gt.cat OR EXISTS (SELECT 1 FROM "
             "product_specializations tps WHERE tps.organization_id = o.id AND tps.product = gt.prod))", False),
    "category": ("COALESCE(o.category, 'Unclassified')", None, False),
    "product": ("COALESCE(gp.product, '(no product evidence)')",
                "LEFT JOIN product_specializations gp ON gp.organization_id = o.id", False),
    "arn_status": ("o.arn_status", None, False),
    "contact_status": ("o.contact_status", None, False),
    "identity_status": ("o.identity_status", None, False),
    "review_status": ("o.review_status", None, False),
    "priority": ("COALESCE(o.lead_priority, 'Not scored')", None, False),
    "score_band": ("CASE WHEN o.lead_score IS NULL THEN 'Not scored' WHEN o.lead_score >= 100 THEN '100' ELSE "
                   "lpad(CAST((o.lead_score / 10) * 10 AS text), 2, '0') || '-' || "
                   "lpad(CAST((o.lead_score / 10) * 10 + 9 AS text), 2, '0') END", None, True),
    "city": ("COALESCE(NULLIF(trim(o.city_name), ''), '(none)')", None, False),
    "metro": ("COALESCE(gc.name, 'Rest of India')", "LEFT JOIN cities gc ON gc.id = o.city_id", False),
    "state": ("COALESCE(initcap(NULLIF(upper(trim(o.state)), '')), '(none)')", None, False),
    "source": ("COALESCE(gs.source_key, '(unknown)')",
               "LEFT JOIN (SELECT DISTINCT organization_id, source_key FROM source_evidence WHERE field_name = 'name') gs "
               "ON gs.organization_id = o.id", False),
    "assigned_rm": ("COALESCE(gu.full_name, 'Unassigned')", "LEFT JOIN users gu ON gu.id = o.assigned_rm_id", False),
}
TYPE_PARAMS = {"tcat_mf": TYPES["MF"][0], "tprod_mf": TYPES["MF"][1], "tcat_pms": TYPES["PMS"][0],
               "tprod_pms": TYPES["PMS"][1], "tcat_aif": TYPES["AIF"][0], "tprod_aif": TYPES["AIF"][1]}


def _grouped(conn, dims: dict, group_by: list[str], from_sql: str, where: Q, count_sql: str,
             extra_aggs: str = "", extra_names: tuple = (), labeler=None) -> dict:
    labels, joins, by_key = [], [], True
    params = dict(where.params)
    for g in group_by:
        lab, join, keyed = dims[g]
        labels.append(lab)
        if join:
            joins.append(join)
            if g == "type":
                params.update(TYPE_PARAMS)
        by_key = by_key and keyed
    cols = ", ".join(f"{lab} AS g{i}" for i, lab in enumerate(labels))
    grp = ", ".join(f"g{i}" for i in range(len(labels)))
    order = grp if by_key else f"n DESC, {grp}"
    sql = (f"SELECT {cols}, {count_sql} AS n{extra_aggs} FROM {from_sql} {' '.join(joins)} WHERE {where.sql()} "
           f"GROUP BY {grp} ORDER BY {order}")
    rows = conn.execute(text(sql), params).all()
    out = []
    for r in rows[:MAX_GROUPS]:
        item = {}
        for i, g in enumerate(group_by):
            v = r[i]
            item[g] = labeler(g, v) if labeler else v
        item["count"] = r[len(group_by)]
        for j, name in enumerate(extra_names):
            v = r[len(group_by) + 1 + j]
            item[name] = float(v) if hasattr(v, "is_finite") else v
        out.append(item)
    res = {"groups": out, "groups_total": len(rows)}
    if len(rows) > MAX_GROUPS:
        res["note"] = f"Only the first {MAX_GROUPS} of {len(rows)} groups are shown; add filters to narrow it."
    return res


def _prospect_label(g: str, v):
    return SOURCE_LABELS.get(v, v) if g == "source" else v


def prospect_stats(conn, user: User, inp: dict) -> dict:
    q = _prospect_where(conn, inp)
    total = conn.execute(text(f"SELECT count(*) FROM organizations o WHERE {q.sql()}"), q.params).scalar_one()
    res: dict = {"total_prospects": total}
    group_by = inp.get("group_by") or []
    if group_by:
        extra, names = "", ()
        if group_by == ["metro"]:
            extra, names = ", max(gc.target_leads) AS target", ("target",)
        res.update(_grouped(conn, PROSPECT_DIMS, group_by, "organizations o", q, "count(DISTINCT o.id)", extra, names,
                            _prospect_label))
        if set(group_by) & {"type", "product", "source"}:
            q.notes.append("Grouped by type / product / source: one prospect can count in several groups, so the "
                           "group counts can add up to more than the total.")
        if "metro" in group_by:
            q.notes.append("Metro target = the lead target configured for that metro (Overview).")
    if q.notes:
        res["notes"] = q.notes
    return res


def _fmt_date(v) -> str | None:
    if v is None:
        return None
    if v.tzinfo is None:
        v = v.replace(tzinfo=timezone.utc)
    return v.astimezone(IST).date().isoformat()


SORT_SQL = {
    "score": "o.lead_score DESC NULLS LAST, o.id",
    "newest": "o.created_at DESC, o.id DESC",
    "oldest": "o.created_at, o.id",
    "name": "o.normalized_name, o.id",
    "last_contacted": "o.last_contacted_at DESC NULLS LAST, o.id",
    "next_follow_up": "o.next_follow_up_at NULLS LAST, o.id",
}


def list_prospects(conn, user: User, inp: dict) -> dict:
    q = _prospect_where(conn, inp)
    limit = inp.get("limit") or 20
    total = conn.execute(text(f"SELECT count(*) FROM organizations o WHERE {q.sql()}"), q.params).scalar_one()
    rows = conn.execute(text(
        "SELECT o.id, o.prospect_code, o.name, o.category, o.city_name, o.state, o.arn_status, o.contact_status, "
        "o.review_status, o.lead_score, o.lead_priority, o.pipeline_status, o.created_at, o.last_contacted_at, "
        "o.next_follow_up_at, o.do_not_contact, o.primary_source, u.full_name AS rm "
        f"FROM organizations o LEFT JOIN users u ON u.id = o.assigned_rm_id WHERE {q.sql()} "
        f"ORDER BY {SORT_SQL[inp.get('sort') or 'score']} LIMIT {int(limit)}"), q.params).all()
    ids = [r.id for r in rows]
    products: dict[int, list[str]] = {}
    sources: dict[int, str] = {}
    if ids:
        for oid, prod in conn.execute(text("SELECT organization_id, product FROM product_specializations "
                                           "WHERE organization_id = ANY(:ids) ORDER BY product"), {"ids": ids}).all():
            products.setdefault(oid, []).append(prod)
        for oid, key in conn.execute(text("SELECT organization_id, source_key FROM source_evidence WHERE organization_id = "
                                          "ANY(:ids) AND field_name = 'name' ORDER BY captured_at, id"), {"ids": ids}).all():
            sources.setdefault(oid, key)
    items = []
    for r in rows:
        src = sources.get(r.id) or r.primary_source
        items.append({
            "prospect_id": r.prospect_code, "name": r.name, "category": r.category or "Unclassified",
            "products": products.get(r.id, []), "city": r.city_name, "state": r.state, "arn_status": r.arn_status,
            "contact_verification": r.contact_status, "review_status": r.review_status, "lead_score": r.lead_score,
            "priority": r.lead_priority or "Not scored", "pipeline_stage": r.pipeline_status, "assigned_rm": r.rm,
            "source": SOURCE_LABELS.get(src, src) if src else None, "added": _fmt_date(r.created_at),
            "last_contacted": _fmt_date(r.last_contacted_at), "next_follow_up": _fmt_date(r.next_follow_up_at),
            **({"do_not_contact": True} if r.do_not_contact else {}),
        })
    res = {"total_matching": total, "shown": len(items), "sort": inp.get("sort") or "score", "items": items}
    if q.notes:
        res["notes"] = q.notes
    return res


OUTREACH_PROGRAM_SQL = (f"CASE WHEN m.track_id IS NULL AND m.detail LIKE '{DIRECT_EMAIL_LIKE}' THEN 'email_distributor' "
                        "WHEN m.track_id IS NULL THEN 'other' ELSE 'send_communication' END")
MESSAGE_DIMS = {
    "month": (MONTH_SQL.format(col="m.created_at"), None, True),
    "day": (DAY_SQL.format(col="m.created_at"), None, True),
    "channel": ("m.channel", None, False),
    "status": ("CASE WHEN m.status = 'sending' THEN 'queued' ELSE m.status END", None, False),
    "program": (OUTREACH_PROGRAM_SQL, None, False),
    "track": ("COALESCE(gt.name, '(no track: Email distributor)')", "LEFT JOIN comm_tracks gt ON gt.id = m.track_id", False),
    "city": ("COALESCE(NULLIF(trim(o.city_name), ''), '(none)')", None, False),
}
ACTIVITY_DIMS = {
    "month": (MONTH_SQL.format(col="a.created_at"), None, True),
    "day": (DAY_SQL.format(col="a.created_at"), None, True),
    "activity_type": ("a.activity_type", None, False),
    "to_status": ("COALESCE(a.to_status, '(no stage change)')", None, False),
    "logged_by": ("COALESCE(gu.full_name, '(system)')", "LEFT JOIN users gu ON gu.id = a.user_id", False),
    "city": ("COALESCE(NULLIF(trim(o.city_name), ''), '(none)')", None, False),
}
MESSAGE_ONLY = ("channel", "status", "program", "track")
ACTIVITY_ONLY = ("activity_type", "to_status")


def outreach_stats(conn, user: User, inp: dict) -> dict:
    kind = inp.get("kind") or "messages"
    group_by = inp.get("group_by") or []
    wrong = [k for k in (ACTIVITY_ONLY if kind == "messages" else MESSAGE_ONLY) if inp.get(k)]
    wrong += [g for g in group_by if g in (ACTIVITY_ONLY + ("logged_by",) if kind == "messages" else MESSAGE_ONLY)]
    if wrong:
        raise BadInput(f"{', '.join(sorted(set(wrong)))} cannot be used with kind '{kind}'. "
                       f"Use kind '{'activities' if kind == 'messages' else 'messages'}' for that.")
    q = Q()
    q.add("o.merged_into_id IS NULL")
    alias = "m" if kind == "messages" else "a"
    start, end, shown = _date_range(inp, "month", "date_from", "date_to")
    if start:
        q.add(f"{alias}.created_at >= {q.p(start)}")
    if end:
        q.add(f"{alias}.created_at < {q.p(end)}")
    if shown:
        q.notes.append(f"Between {shown.get('from', 'the start')} and {shown.get('to', 'today')} (IST).")
    if inp.get("city"):
        _city_clause(conn, q, inp["city"])
    if kind == "messages":
        direct = f"(m.track_id IS NULL AND m.detail LIKE {q.p(DIRECT_EMAIL_LIKE)})"
        if user.role not in DIRECT_EMAIL_ROLES:
            q.add(f"NOT {direct}")
            q.notes.append("'Email distributor' emails are left out: only admin, manager and RM users see them "
                           "(Sent Emails screen).")
        elif user.role == Role.RM:
            q.add(f"(NOT {direct} OR o.assigned_rm_id = {q.p(user.id)})")
            q.notes.append("'Email distributor' emails: only those to prospects assigned to you (as on Sent Emails).")
        if inp.get("channel"):
            q.add(f"m.channel = {q.p(inp['channel'])}")
        if inp.get("status"):
            q.add("m.status IN ('queued', 'sending')" if inp["status"] == "queued" else f"m.status = {q.p(inp['status'])}")
        if inp.get("program") == "email_distributor":
            q.add(direct)
        elif inp.get("program") == "send_communication":
            q.add("m.track_id IS NOT NULL")
        if inp.get("track"):
            q.add(f"EXISTS (SELECT 1 FROM comm_tracks ft WHERE ft.id = m.track_id AND lower(ft.name) LIKE "
                  f"{q.p(_like(inp['track']))} ESCAPE '\\')")
        from_sql = "comm_messages m JOIN organizations o ON o.id = m.organization_id"
        dims = MESSAGE_DIMS
    else:
        if inp.get("activity_type"):
            q.add(f"a.activity_type = {q.p(inp['activity_type'])}")
        if inp.get("to_status"):
            q.add(f"a.to_status = {q.p(inp['to_status'])}")
        from_sql = "sales_activities a JOIN organizations o ON o.id = a.organization_id"
        dims = ACTIVITY_DIMS
    row = conn.execute(text(
        f"SELECT count(*), count(DISTINCT {alias}.organization_id)"
        + (", count(DISTINCT CASE WHEN m.status = 'sent' THEN m.organization_id END)" if kind == "messages" else "")
        + f" FROM {from_sql} WHERE {q.sql()}"), q.params).one()
    res: dict = {"kind": kind, "total": row[0], "distinct_distributors": row[1]}
    if kind == "messages":
        res["distributors_reached"] = row[2]
    if group_by:
        res.update(_grouped(conn, dims, group_by, from_sql, q, "count(*)"))
    if q.notes:
        res["notes"] = q.notes
    return res


JOB_DIMS = {
    "month": (MONTH_SQL.format(col="j.created_at"), None, True),
    "job_type": ("j.job_type", None, False),
    "status": ("j.status", None, False),
}


def job_stats(conn, user: User, inp: dict) -> dict:
    q = Q()
    start, end, shown = _date_range(inp, "month", "date_from", "date_to")
    if start:
        q.add(f"j.created_at >= {q.p(start)}")
    if end:
        q.add(f"j.created_at < {q.p(end)}")
    if shown:
        q.notes.append(f"Jobs created between {shown.get('from', 'the start')} and {shown.get('to', 'today')} (IST).")
    if inp.get("job_type"):
        q.add(f"j.job_type = {q.p(inp['job_type'])}")
    if inp.get("status"):
        q.add(f"j.status = {q.p(inp['status'])}")
    sums = ("sum(j.records_found)", "sum(j.records_created)", "sum(j.records_updated)", "sum(j.duplicates_found)",
            "sum(j.errors_count)", "sum(j.api_calls)", "round(CAST(sum(j.estimated_cost_usd) AS numeric), 2)")
    names = ("records_found", "records_created", "records_updated", "duplicates_found", "errors", "api_calls",
             "estimated_cost_usd")
    row = conn.execute(text(f"SELECT count(*), {', '.join(sums)} FROM discovery_jobs j WHERE {q.sql()}"), q.params).one()
    res: dict = {"jobs": row[0]}
    for i, n in enumerate(names):
        v = row[i + 1]
        res[n] = (float(v) if n == "estimated_cost_usd" else int(v)) if v is not None else 0
    group_by = inp.get("group_by") or []
    if group_by:
        res.update(_grouped(conn, JOB_DIMS, group_by, "discovery_jobs j", q, "count(*)",
                            ", " + ", ".join(f"{s} AS {n}" for s, n in zip(sums[:3], names[:3])), names[:3]))
    if q.notes:
        res["notes"] = q.notes
    return res


RUNNERS = {"prospect_stats": prospect_stats, "list_prospects": list_prospects, "outreach_stats": outreach_stats,
           "job_stats": job_stats}


# ------------------------------------------------------------------ running

def _cap(result: dict) -> dict:
    """Keep the JSON under RESULT_CAP characters by dropping list entries from the end."""
    s = json.dumps(result, default=str)
    if len(s) <= RESULT_CAP:
        return result
    key = "items" if "items" in result else "groups" if "groups" in result else None
    if key:
        lst = list(result[key])
        while lst and len(json.dumps({**result, key: lst}, default=str)) > RESULT_CAP - 200:
            lst = lst[: max(0, int(len(lst) * 0.8))]
        result = {**result, key: lst, "truncated": True,
                  "truncated_note": f"Cut to {len(lst)} {key} to stay within the size limit; narrow the filters."}
        return result
    return {"truncated": True, "error": "Result too large; narrow the filters."}


def run_tool(conn, user: User, tool: str, inp: dict) -> dict:
    """conn: a SQLAlchemy Connection inside a transaction already set READ ONLY."""
    _check(TOOLS_BY_NAME[tool]["input_schema"], inp)
    return _cap(RUNNERS[tool](conn, user, inp))


def begin_read_only(db: Session):
    """End the sign-in's transaction (it has committed already) and start a read-only one with a timeout."""
    db.rollback()
    conn = db.connection()
    conn.execute(text("SET TRANSACTION READ ONLY"))
    conn.execute(text(f"SET LOCAL statement_timeout = {STATEMENT_TIMEOUT_MS}"))
    return conn


class RunIn(BaseModel):
    tool: str = Field(max_length=100)
    input: Any = None  # checked against the tool's schema (a 400 the assistant can act on, not a 422)


@router.get("/catalog")
def catalog(_: User = Depends(current_user)):
    return {"brief": BRIEF, "tools": TOOLS}


def _run_sync(body: RunIn, db: Session, user: User) -> dict:
    if body.tool not in TOOLS_BY_NAME:
        raise HTTPException(404, f"Unknown tool '{body.tool}'. Tools: {', '.join(TOOLS_BY_NAME)}")
    if db.get_bind().dialect.name != "postgresql":
        raise HTTPException(501, "The question tools need the PostgreSQL database")
    who = SimpleNamespace(id=user.id, role=user.role)  # read before the rollback below expires the user
    try:
        conn = begin_read_only(db)
        return {"result": run_tool(conn, who, body.tool, {} if body.input is None else body.input)}
    except BadInput as e:
        raise HTTPException(400, str(e))
    except DBAPIError as e:
        if getattr(getattr(e, "orig", None), "sqlstate", None) == "57014":
            raise HTTPException(504, "The query took longer than 15 seconds; add filters (a date range, city or type).")
        raise
    finally:
        db.rollback()


@router.post("/run")
def run(body: RunIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    return _run_sync(body, db, user)
