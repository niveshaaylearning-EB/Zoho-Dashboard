"""Lead analytics for the CRM, within the caller's lead visibility.

    GET /api/analytics/summary?months=12

  * leads per month (created_at) with month-on-month growth, and the same month a year earlier for
    year-on-year growth; the month with the most leads;
  * conversions: a lead is converted on its first 'Subscribed' (Confirmed) follow-up; the time to
    convert is that date minus the lead's created_at, in days (average, median, fastest, slowest);
  * breakdowns by temperature, type, basket, current status, handler and source;
  * what is coming up: meetings in the next 7 days.
"""
from datetime import date, datetime, timedelta
from statistics import median
from typing import Optional

from fastapi import APIRouter, Depends, Query
from sqlmodel import Session, text

import handlers
from auth_utils import get_current_user
from database import get_session
from exports import STATUS_LABEL, Col, Sheet, build_workbook, stamp, xlsx_response
from prospect_db import T_CLIENTS, T_JOURNEY, accessible_owner_emails, ensure_prospect_tables, latest_status_expr

router = APIRouter(prefix="/api/analytics", tags=["analytics"], dependencies=[Depends(get_current_user)])

STATUS_EXPR = latest_status_expr("c")
SOURCE_LABEL = {"portal": "Added in the CRM", "upload": "Excel / CSV upload", "whatsapp": "WhatsApp"}


def _month_start(d: date) -> date:
    return date(d.year, d.month, 1)


def _add_months(d: date, n: int) -> date:
    y, m = d.year, d.month + n
    y += (m - 1) // 12
    m = (m - 1) % 12 + 1
    return date(y, m, 1)


def _pct(cur: float, prev: float) -> Optional[float]:
    if not prev:
        return None
    return round((cur - prev) / prev * 100.0, 1)


def _scope(session: Session, user: dict):
    owners = accessible_owner_emails(session, user)
    if owners is None:
        return "1=1", {}
    return "LOWER(COALESCE(c.owner_email, '')) = ANY(:owners)", {"owners": owners}


@router.get("/summary")
def summary(session: Session = Depends(get_session), user: dict = Depends(get_current_user),
            months: int = Query(12, ge=3, le=60)):
    ensure_prospect_tables(session)
    scope, params = _scope(session, user)
    today = date.today()
    this_month = _month_start(today)
    # Need months + 12 of history so each month has its year-earlier comparison.
    first_month = _add_months(this_month, -(months + 11))

    # ---- leads per month
    rows = session.exec(text(f"""
        SELECT date_trunc('month', c.created_at)::date AS m, COUNT(*)
        FROM {T_CLIENTS} c WHERE {scope} AND c.created_at >= :first
        GROUP BY 1 ORDER BY 1
    """), params={**params, "first": first_month}).all()
    leads_by_month = {r[0]: int(r[1]) for r in rows}

    # ---- conversions per month (first Subscribed entry per lead) and time to convert
    conv_rows = session.exec(text(f"""
        SELECT c.id, c.created_at, MIN(j.created_at) AS converted_at
        FROM {T_CLIENTS} c JOIN {T_JOURNEY} j ON j.client_id = c.id AND j.follow_up_status = 'Subscribed'
        WHERE {scope}
        GROUP BY c.id, c.created_at
    """), params=params).all()
    conv_by_month: dict = {}
    days_list = []
    for _cid, created_at, converted_at in conv_rows:
        m = _month_start(converted_at.date())
        conv_by_month[m] = conv_by_month.get(m, 0) + 1
        if created_at:
            days = (converted_at - created_at).total_seconds() / 86400.0
            days_list.append(max(0.0, days))

    series = []
    m = _add_months(this_month, -(months - 1))
    while m <= this_month:
        prev_m, yoy_m = _add_months(m, -1), _add_months(m, -12)
        n = leads_by_month.get(m, 0)
        series.append({
            "month": m.strftime("%Y-%m"), "label": m.strftime("%b %Y"), "leads": n,
            "leads_prev_month": leads_by_month.get(prev_m, 0), "leads_last_year": leads_by_month.get(yoy_m, 0),
            "mom_growth_pct": _pct(n, leads_by_month.get(prev_m, 0)),
            "yoy_growth_pct": _pct(n, leads_by_month.get(yoy_m, 0)),
            "conversions": conv_by_month.get(m, 0),
        })
        m = _add_months(m, 1)

    # ---- headline numbers
    cur = leads_by_month.get(this_month, 0)
    prev = leads_by_month.get(_add_months(this_month, -1), 0)
    last_year_same_month = leads_by_month.get(_add_months(this_month, -12), 0)
    last_12 = sum(leads_by_month.get(_add_months(this_month, -i), 0) for i in range(12))
    prev_12 = sum(leads_by_month.get(_add_months(this_month, -i), 0) for i in range(12, 24))
    best = max(leads_by_month.items(), key=lambda kv: (kv[1], kv[0])) if leads_by_month else None

    totals = session.exec(text(f"""
        SELECT COUNT(*),
               COUNT(*) FILTER (WHERE COALESCE({STATUS_EXPR}, '') = 'Subscribed'),
               COUNT(*) FILTER (WHERE COALESCE({STATUS_EXPR}, '') = 'Not Interested'),
               COUNT(*) FILTER (WHERE COALESCE({STATUS_EXPR}, '') NOT IN ('Subscribed', 'Not Interested', 'Transferred to AIF'))
        FROM {T_CLIENTS} c WHERE {scope}
    """), params=params).one()
    total, confirmed, not_interested, open_leads = (int(x or 0) for x in totals)

    def breakdown(col: str, label_null: str = "Not set"):
        r = session.exec(text(f"SELECT COALESCE(NULLIF(TRIM({col}), ''), :nl), COUNT(*) FROM {T_CLIENTS} c WHERE {scope} GROUP BY 1 ORDER BY 2 DESC"),
                         params={**params, "nl": label_null}).all()
        return [{"label": x[0], "count": int(x[1])} for x in r]

    def basket_breakdown():
        """Leads per basket (a lead in two baskets counts in both), then those with none set."""
        r = session.exec(text(f"""
            SELECT b, COUNT(*) FROM {T_CLIENTS} c,
                   LATERAL unnest(string_to_array(NULLIF(TRIM(c.category_interest), ''), ', ')) AS b
            WHERE {scope} GROUP BY 1 ORDER BY 2 DESC
        """), params=params).all()
        none_set = session.exec(text(f"SELECT COUNT(*) FROM {T_CLIENTS} c WHERE {scope} AND NULLIF(TRIM(c.category_interest), '') IS NULL"),
                                params=params).one()[0]
        out = [{"label": x[0], "count": int(x[1])} for x in r]
        return out + ([{"label": "Not set", "count": int(none_set)}] if none_set else [])

    status_rows = session.exec(text(f"SELECT COALESCE(NULLIF({STATUS_EXPR}, ''), 'No follow-up yet'), COUNT(*) FROM {T_CLIENTS} c WHERE {scope} GROUP BY 1 ORDER BY 2 DESC"),
                               params=params).all()
    handler_rows = session.exec(text(f"""
        SELECT COALESCE(NULLIF(TRIM(c.handled_by), ''), 'Unassigned'), COUNT(*),
               COUNT(*) FILTER (WHERE COALESCE({STATUS_EXPR}, '') = 'Subscribed')
        FROM {T_CLIENTS} c WHERE {scope} GROUP BY 1 ORDER BY 2 DESC LIMIT 12
    """), params=params).all()

    upcoming = session.exec(text(f"""
        SELECT COUNT(*), COUNT(*) FILTER (WHERE COALESCE(latest.meeting_mode, 'Call') = 'In-Person')
        FROM (
            SELECT DISTINCT ON (j.client_id) j.client_id, j.follow_up_date, j.time_slot, j.meeting_mode, j.follow_up_status, c.owner_email
            FROM {T_JOURNEY} j JOIN {T_CLIENTS} c ON c.id = j.client_id
            WHERE {scope}
            ORDER BY j.client_id, j.created_at DESC, j.id DESC
        ) latest
        WHERE latest.follow_up_date BETWEEN :d0 AND :d7 AND latest.time_slot IS NOT NULL
          AND COALESCE(latest.follow_up_status, '') NOT IN ('Subscribed', 'Not Interested', 'Transferred to AIF')
    """), params={**params, "d0": today, "d7": today + timedelta(days=7)}).one()

    return {
        "as_of": str(today),
        "months": months,
        "series": series,
        "headline": {
            "total_leads": total, "open_leads": open_leads, "confirmed": confirmed, "not_interested": not_interested,
            "this_month": cur, "last_month": prev, "mom_growth_pct": _pct(cur, prev),
            "same_month_last_year": last_year_same_month, "yoy_growth_pct": _pct(cur, last_year_same_month),
            "last_12_months": last_12, "previous_12_months": prev_12, "yoy_12m_growth_pct": _pct(last_12, prev_12),
            "best_month": {"month": best[0].strftime("%Y-%m"), "label": best[0].strftime("%B %Y"), "leads": best[1]} if best else None,
            "conversion_rate_pct": round(confirmed / total * 100.0, 1) if total else 0.0,
        },
        "conversion": {
            "count": len(days_list),
            "avg_days": round(sum(days_list) / len(days_list), 1) if days_list else None,
            "median_days": round(median(days_list), 1) if days_list else None,
            "fastest_days": round(min(days_list), 1) if days_list else None,
            "slowest_days": round(max(days_list), 1) if days_list else None,
        },
        "breakdown": {
            "temperature": breakdown("c.lead_temperature"),
            "lead_type": breakdown("c.lead_type"),
            "category": basket_breakdown(),
            "source": breakdown("c.source", "portal"),
            "status": [{"label": r[0], "count": int(r[1])} for r in status_rows],
            "handler": [{"label": r[0], "count": int(r[1]), "confirmed": int(r[2])} for r in handler_rows],
        },
        "upcoming_7_days": {"meetings": int(upcoming[0] or 0), "in_person": int(upcoming[1] or 0)},
    }


@router.get("/export")
def export_analytics(session: Session = Depends(get_session), user: dict = Depends(get_current_user),
                     months: int = Query(12, ge=3, le=60)):
    """The analytics page as a small Excel report: Summary, Monthly, Breakdowns, Relationship managers."""
    data = summary(session, user, months=months)
    h, conv, bd, up = data["headline"], data["conversion"], data["breakdown"], data["upcoming_7_days"]

    def pct(v):
        return "—" if v is None else f"{v:+.1f}%"

    def days(v):
        if v is None:
            return "—"
        n = round(v)
        return "same day" if v < 1 else f"{n} day{'' if n == 1 else 's'}"

    best = h.get("best_month")
    summary_sheet = ("pairs", "Summary", [
        ("Pipeline", [("Total leads", h["total_leads"]), ("Open leads", h["open_leads"]), ("Confirmed", h["confirmed"]),
                      ("Not interested", h["not_interested"]), ("Conversion rate", f'{h["conversion_rate_pct"]}%')]),
        ("Growth", [("New leads this month", h["this_month"]), ("Last month", h["last_month"]), ("Month on month", pct(h["mom_growth_pct"])),
                    ("Same month last year", h["same_month_last_year"]), ("Year on year, this month", pct(h["yoy_growth_pct"])),
                    ("Last 12 months", h["last_12_months"]), ("Previous 12 months", h["previous_12_months"]),
                    ("Year on year, 12 months", pct(h["yoy_12m_growth_pct"])),
                    ("Best month", f'{best["label"]} ({best["leads"]} leads)' if best else "—")]),
        ("Time to convert", [("Conversions", conv["count"]), ("Average", days(conv["avg_days"])), ("Median", days(conv["median_days"])),
                             ("Fastest", days(conv["fastest_days"])), ("Slowest", days(conv["slowest_days"]))]),
        ("Next 7 days", [("Meetings booked", up["meetings"]), ("In person", up["in_person"])]),
    ])
    monthly = Sheet("Monthly", data["series"], [
        Col("Month", "label", 12), Col("New leads", "leads", 11, "int"), Col("Previous month", "leads_prev_month", 15, "int"),
        Col("Same month last year", "leads_last_year", 20, "int"), Col("Month on month", "mom_growth_pct", 15, "pct"),
        Col("Year on year", "yoy_growth_pct", 13, "pct"), Col("Confirmed", "conversions", 11, "int"),
    ])
    breakdowns = ("pairs", "Breakdowns", [
        ("Lead temperature", [(x["label"], x["count"]) for x in bd["temperature"]]),
        ("Lead type", [(x["label"], x["count"]) for x in bd["lead_type"]]),
        ("Baskets interested", [(x["label"], x["count"]) for x in bd["category"]]),
        ("Current status", [(STATUS_LABEL.get(x["label"], x["label"]), x["count"]) for x in bd["status"]]),
        ("Where leads come from", [(SOURCE_LABEL.get(x["label"], x["label"]), x["count"]) for x in bd["source"]]),
    ])
    rms = Sheet("Relationship managers", bd["handler"], [
        Col("Handled by", "label", 24), Col("Leads", "count", 10, "int"), Col("Confirmed", "confirmed", 11, "int"),
        Col("Conversion", "conversion", 12, "pct", get=lambda r: round(r["confirmed"] / r["count"] * 100.0, 1) if r["count"] else 0.0),
    ])
    info = [("Exported on", datetime.now()), ("Exported by", handlers.name_for_user(user["email_id"], user.get("name"))),
            ("Period", f"Last {months} months"), ("As of", data["as_of"])]
    return xlsx_response(build_workbook([summary_sheet, monthly, breakdowns, rms], info),
                         f"Niveshaay-CRM-Analytics-{months}-months-{stamp()}.xlsx")
