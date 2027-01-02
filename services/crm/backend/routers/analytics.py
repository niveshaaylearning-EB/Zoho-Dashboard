"""Lead analytics for the CRM, within the caller's lead visibility.

    GET /api/analytics/summary?months=12

  * leads per month (created_at) with month-on-month growth, and the same month a year earlier for
    year-on-year growth; the month with the most leads;
  * conversions: a lead is converted on its first 'Subscribed' (Confirmed) follow-up; the time to
    convert is that date minus the lead's created_at, in days (average, median, fastest, slowest);
  * breakdowns by temperature, type, basket, current status, handler and source;
  * what is coming up: meetings in the next 7 days;
  * where leads come from, tracked end to end: every source (added in the CRM, upload, WhatsApp, the AIF
    team, website forms) with its open / confirmed / conversion; website form submissions per month and per
    form; the AIF link both ways.
"""
import logging
from datetime import date, datetime, timedelta
from statistics import median
from typing import Optional

from fastapi import APIRouter, Depends, Query
from sqlmodel import Session, text

import handlers
import partner
import subscriber_check
import website_leads
from auth_utils import get_current_user
from database import get_session
from exports import STATUS_LABEL, Col, Sheet, build_workbook, stamp, xlsx_response
from prospect_db import T_CLIENTS, T_JOURNEY, accessible_owner_emails, ensure_prospect_tables, latest_status_expr

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/analytics", tags=["analytics"], dependencies=[Depends(get_current_user)])

STATUS_EXPR = latest_status_expr("c")
SOURCE_LABEL = {"portal": "Added in the CRM", "upload": "Excel / CSV upload", "whatsapp": "WhatsApp", "partner": "From AIF team",
                "website": "Website forms", "whatsapp_chat": "Transferred from WhatsApp",
                "email_chat": "Transferred from Email"}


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

    tracking = _tracking(session, user, scope, params, series, _add_months(this_month, -(months - 1)))
    try:
        insights = _insights(session, scope, params, series, _add_months(this_month, -(months - 1)))
    except Exception:
        session.rollback()
        logger.exception("Lead insights for analytics failed")
        insights = None

    try:
        subscriber = subscriber_check.summary(session, user)
    except Exception:
        session.rollback()
        logger.exception("Subscriber check summary for analytics failed")
        subscriber = None

    return {
        "as_of": str(today),
        "months": months,
        "subscriber_check": subscriber,
        "series": series,
        "tracking": tracking,
        "insights": insights,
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


def _tracking(session: Session, user: dict, scope: str, params: dict, series: list, period_start: date) -> dict:
    """Where leads come from, end to end. Adds web_submissions / web_leads to each month of the series."""
    src_rows = session.exec(text(f"""
        SELECT COALESCE(NULLIF(TRIM(c.source), ''), 'portal'), COUNT(*),
               COUNT(*) FILTER (WHERE COALESCE({STATUS_EXPR}, '') NOT IN ('Subscribed', 'Not Interested', 'Transferred to AIF')),
               COUNT(*) FILTER (WHERE COALESCE({STATUS_EXPR}, '') = 'Subscribed'),
               COUNT(*) FILTER (WHERE COALESCE({STATUS_EXPR}, '') = 'Not Interested'),
               COUNT(*) FILTER (WHERE COALESCE({STATUS_EXPR}, '') = 'Transferred to AIF'),
               COUNT(*) FILTER (WHERE c.created_at >= :p0)
        FROM {T_CLIENTS} c WHERE {scope} GROUP BY 1 ORDER BY 2 DESC
    """), params={**params, "p0": period_start}).all()
    sources = [{"source": r[0], "label": SOURCE_LABEL.get(r[0], r[0]), "leads": int(r[1]), "open": int(r[2]), "confirmed": int(r[3]),
                "not_interested": int(r[4]), "transferred_aif": int(r[5]), "in_period": int(r[6]),
                "conversion_pct": round(int(r[3]) / int(r[1]) * 100.0, 1) if r[1] else 0.0} for r in src_rows]

    out = {"sources": sources, "website": None, "aif": None}
    # Website forms: admin sees every submission, others the ones that became leads they can see.
    try:
        website_leads.ensure_table(session)
        if website_leads.table_ready:
            owners = accessible_owner_emails(session, user)
            wscope, wp = ("TRUE", {}) if owners is None else \
                ("w.client_id IS NOT NULL AND LOWER(COALESCE(c.owner_email, '')) = ANY(:owners)", {"owners": owners})
            wbase = f"FROM {website_leads.T_WEB} w LEFT JOIN {T_CLIENTS} c ON c.id = w.client_id WHERE {wscope}"
            monthly = {r[0]: (int(r[1]), int(r[2])) for r in session.exec(text(f"""
                SELECT to_char(date_trunc('month', w.received_at), 'YYYY-MM'), COUNT(*), COUNT(*) FILTER (WHERE w.client_id IS NOT NULL)
                {wbase} AND w.received_at >= :p0 GROUP BY 1
            """), params={**wp, "p0": period_start}).all()}
            for m in series:
                m["web_submissions"], m["web_leads"] = monthly.get(m["month"], (0, 0))
            t = session.exec(text(f"""
                SELECT COUNT(*), COUNT(*) FILTER (WHERE w.status = 'new'), COUNT(*) FILTER (WHERE w.status IN ('assigned', 'merged')),
                       COUNT(*) FILTER (WHERE w.status = 'ignored'),
                       COUNT(*) FILTER (WHERE w.client_id IS NOT NULL AND COALESCE({STATUS_EXPR}, '') = 'Subscribed')
                {wbase} AND w.received_at >= :p0
            """), params={**wp, "p0": period_start}).one()
            forms = session.exec(text(f"""
                SELECT MAX(w.form_name), COUNT(*), COUNT(*) FILTER (WHERE w.status IN ('assigned', 'merged')),
                       COUNT(*) FILTER (WHERE w.client_id IS NOT NULL AND COALESCE({STATUS_EXPR}, '') = 'Subscribed')
                {wbase} AND w.received_at >= :p0 GROUP BY w.form_id ORDER BY 2 DESC LIMIT 10
            """), params={**wp, "p0": period_start}).all()
            campaigns = session.exec(text(f"""
                SELECT COALESCE(NULLIF(TRIM(w.utm_source), ''), '(none)'), COUNT(*) {wbase} AND w.received_at >= :p0
                GROUP BY 1 ORDER BY 2 DESC LIMIT 8
            """), params={**wp, "p0": period_start}).all()
            submissions, became = int(t[0] or 0), int(t[2] or 0)
            out["website"] = {
                "submissions": submissions, "new": int(t[1] or 0), "became_leads": became, "ignored": int(t[3] or 0),
                "confirmed": int(t[4] or 0), "lead_rate_pct": round(became / submissions * 100.0, 1) if submissions else 0.0,
                "forms": [{"label": r[0], "submissions": int(r[1]), "leads": int(r[2]), "confirmed": int(r[3])} for r in forms],
                "utm_source": [{"label": r[0], "count": int(r[1])} for r in campaigns],
            }
    except Exception:
        session.rollback()
        logger.exception("Website form tracking for analytics failed")
    # The AIF link, both ways (leads in the caller's view).
    try:
        partner.ensure_table(session)
        if partner.table_ready:
            a = session.exec(text(f"""
                SELECT COUNT(*) FILTER (WHERE p.direction = 'out'),
                       COUNT(*) FILTER (WHERE p.direction = 'out' AND p.sync_status = 'sent'),
                       COUNT(*) FILTER (WHERE p.direction = 'in'),
                       COUNT(*) FILTER (WHERE p.direction = 'in' AND COALESCE(c.owner_email, '') <> ''),
                       COUNT(*) FILTER (WHERE p.direction = 'in' AND COALESCE({STATUS_EXPR}, '') = 'Subscribed')
                FROM {partner.T_PARTNER} p JOIN {T_CLIENTS} c ON c.id = p.client_id
                WHERE {scope} AND p.created_at >= :p0
            """), params={**params, "p0": period_start}).one()
            out["aif"] = {"sent": int(a[0] or 0), "delivered": int(a[1] or 0), "received": int(a[2] or 0),
                          "received_assigned": int(a[3] or 0), "received_confirmed": int(a[4] or 0)}
    except Exception:
        session.rollback()
        logger.exception("AIF link tracking for analytics failed")
    return out


CLOSED_SQL = "('Subscribed', 'Not Interested', 'Transferred to AIF')"
# A journey entry's kind; older rows have none, so it is read off the row as journey.py's _kind_of does.
KIND_SQL = ("COALESCE(NULLIF(j.entry_kind, ''), CASE WHEN j.follow_up_status IN ('Subscribed', 'Not Interested', 'Transferred to AIF') "
            "THEN 'close' WHEN j.follow_up_status = 'Revived' THEN 'revive' WHEN j.follow_up_date IS NOT NULL THEN 'meeting' ELSE 'note' END)")
OUTCOME_COLS = ("COUNT(*), COUNT(*) FILTER (WHERE st NOT IN " + CLOSED_SQL + "), COUNT(*) FILTER (WHERE st = 'Subscribed'), "
                "COUNT(*) FILTER (WHERE st = 'Not Interested'), COUNT(*) FILTER (WHERE st = 'Transferred to AIF')")


def _outcome(label: str, r, extra: Optional[dict] = None) -> dict:
    leads, open_, conf, ni, aif = (int(x or 0) for x in r)
    return {"label": label, "leads": leads, "open": open_, "confirmed": conf, "not_interested": ni, "transferred_aif": aif,
            "conversion_pct": round(conf / leads * 100.0, 1) if leads else 0.0, **(extra or {})}


def _insights(session: Session, scope: str, params: dict, series: list, period_start: date) -> dict:
    """Everything else the lead data tells: who refers leads, where leads are, which segments convert, the
    team's follow-up activity in the period, how healthy the open pipeline is and when investments are expected.
    Adds calls / meetings / outcomes / notes / not_interested / transferred_aif to each month of the series."""
    base = (f"WITH b AS (SELECT c.id, c.created_at, c.referred_by, c.city, c.state, c.lead_type, c.lead_temperature, "
            f"c.category_interest, c.expected_investment_date, c.follow_up_reminder, COALESCE({STATUS_EXPR}, '') AS st "
            f"FROM {T_CLIENTS} c WHERE {scope})")
    p = {**params, "p0": period_start}
    has_ref = "NULLIF(TRIM(referred_by), '') IS NOT NULL"

    # ---- references
    ref_rows = session.exec(text(f"""{base}
        SELECT MIN(TRIM(referred_by)), {OUTCOME_COLS}, COUNT(*) FILTER (WHERE created_at >= :p0), MAX(created_at)
        FROM b WHERE {has_ref} GROUP BY LOWER(TRIM(referred_by)) ORDER BY 2 DESC, 1 LIMIT 25
    """), params=p).all()
    rt = session.exec(text(f"""{base}
        SELECT COUNT(*), COUNT(*) FILTER (WHERE {has_ref}), COUNT(DISTINCT LOWER(TRIM(referred_by))) FILTER (WHERE {has_ref}),
               COUNT(*) FILTER (WHERE {has_ref} AND st = 'Subscribed'), COUNT(*) FILTER (WHERE NOT ({has_ref}) AND st = 'Subscribed')
        FROM b
    """), params=p).one()
    all_leads, with_ref, referrers, ref_conf, noref_conf = (int(x or 0) for x in rt)
    references = {
        "leads_with_reference": with_ref, "referrers": referrers, "confirmed": ref_conf,
        "share_pct": round(with_ref / all_leads * 100.0, 1) if all_leads else 0.0,
        "conversion_pct": round(ref_conf / with_ref * 100.0, 1) if with_ref else 0.0,
        "no_reference_conversion_pct": round(noref_conf / (all_leads - with_ref) * 100.0, 1) if all_leads - with_ref else 0.0,
        "rows": [_outcome(r[0], r[1:6], {"in_period": int(r[6] or 0), "last_at": str(r[7])[:10] if r[7] else None}) for r in ref_rows],
    }

    # ---- places and segments
    def place(col: str, n: int = 12) -> list:
        rows = session.exec(text(f"""{base}
            SELECT COALESCE(INITCAP(MIN(NULLIF(TRIM({col}), ''))), 'Not set'), {OUTCOME_COLS}
            FROM b GROUP BY LOWER(COALESCE(NULLIF(TRIM({col}), ''), '')) ORDER BY 2 DESC LIMIT {n}
        """), params=p).all()
        return [_outcome(r[0], r[1:6]) for r in rows]

    def segment(col: str) -> list:
        rows = session.exec(text(f"""{base}
            SELECT COALESCE(NULLIF(TRIM({col}), ''), 'Not set'), {OUTCOME_COLS} FROM b GROUP BY 1 ORDER BY 2 DESC
        """), params=p).all()
        return [_outcome(r[0], r[1:6]) for r in rows]

    basket_rows = session.exec(text(f"""{base}
        SELECT bk, {OUTCOME_COLS} FROM b, LATERAL unnest(string_to_array(NULLIF(TRIM(b.category_interest), ''), ', ')) AS bk
        GROUP BY 1 ORDER BY 2 DESC
    """), params=p).all()

    # ---- the team's follow-up activity in the period (entries on leads in view)
    ev = (f"(SELECT j.client_id, j.created_at, LOWER(COALESCE(j.created_by, '')) AS who, COALESCE(j.meeting_mode, 'Call') AS mode, "
          f"COALESCE(j.follow_up_status, '') AS status, {KIND_SQL} AS kind "
          f"FROM {T_JOURNEY} j JOIN {T_CLIENTS} c ON c.id = j.client_id WHERE {scope} AND j.created_at >= :p0) e")
    kinds = ("COUNT(*) FILTER (WHERE kind = 'call'), COUNT(*) FILTER (WHERE kind = 'meeting'), "
             "COUNT(*) FILTER (WHERE kind = 'outcome'), COUNT(*) FILTER (WHERE kind = 'note')")
    monthly = {r[0]: [int(x or 0) for x in r[1:]] for r in session.exec(text(f"""
        SELECT to_char(date_trunc('month', created_at), 'YYYY-MM'), {kinds},
               COUNT(DISTINCT client_id) FILTER (WHERE status = 'Not Interested'),
               COUNT(DISTINCT client_id) FILTER (WHERE status = 'Transferred to AIF')
        FROM {ev} GROUP BY 1
    """), params=p).all()}
    for m in series:
        (m["calls"], m["meetings"], m["outcomes"], m["notes"], m["not_interested"], m["transferred_aif"]) = \
            monthly.get(m["month"], [0, 0, 0, 0, 0, 0])
    tot = session.exec(text(f"SELECT {kinds}, COUNT(DISTINCT client_id) FROM {ev}"), params=p).one()
    modes = session.exec(text(f"SELECT mode, COUNT(*) FROM {ev} WHERE kind = 'meeting' GROUP BY 1 ORDER BY 2 DESC"), params=p).all()
    results = session.exec(text(f"""
        SELECT status, COUNT(*) FROM {ev} WHERE kind IN ('call', 'outcome') AND status <> '' GROUP BY 1 ORDER BY 2 DESC
    """), params=p).all()
    people = session.exec(text(f"""
        SELECT who, COUNT(*), {kinds}, COUNT(DISTINCT client_id) FILTER (WHERE status = 'Subscribed'),
               COUNT(DISTINCT client_id), MAX(created_at)
        FROM {ev} GROUP BY 1 ORDER BY 2 DESC LIMIT 15
    """), params=p).all()
    activity = {
        "calls": int(tot[0] or 0), "meetings": int(tot[1] or 0), "outcomes": int(tot[2] or 0), "notes": int(tot[3] or 0),
        "leads_touched": int(tot[4] or 0),
        "meeting_modes": [{"label": r[0], "count": int(r[1])} for r in modes],
        "results": [{"label": r[0], "count": int(r[1])} for r in results],
        "people": [{"label": handlers.name_for_user(r[0]) if "@" in (r[0] or "") else (r[0] or "Unknown").title(),
                    "entries": int(r[1]), "calls": int(r[2]), "meetings": int(r[3]), "outcomes": int(r[4]), "notes": int(r[5]),
                    "confirmed": int(r[6]), "leads": int(r[7]), "last_at": str(r[8])[:16] if r[8] else None} for r in people],
    }

    # ---- open pipeline health (all open leads, whenever added)
    h = session.exec(text(f"""{base}, o AS (SELECT b.*, (CURRENT_DATE - b.created_at::date) AS age,
            (SELECT MAX(j.created_at) FROM {T_JOURNEY} j WHERE j.client_id = b.id) AS last_at FROM b WHERE st NOT IN {CLOSED_SQL})
        SELECT COUNT(*),
               COUNT(*) FILTER (WHERE age <= 7), COUNT(*) FILTER (WHERE age BETWEEN 8 AND 30), COUNT(*) FILTER (WHERE age BETWEEN 31 AND 90),
               COUNT(*) FILTER (WHERE age BETWEEN 91 AND 180), COUNT(*) FILTER (WHERE age > 180), COUNT(*) FILTER (WHERE age IS NULL),
               COUNT(*) FILTER (WHERE last_at IS NULL),
               COUNT(*) FILTER (WHERE COALESCE(last_at, created_at) < NOW() - INTERVAL '30 days'),
               COUNT(*) FILTER (WHERE follow_up_reminder < CURRENT_DATE),
               COUNT(*) FILTER (WHERE expected_investment_date < CURRENT_DATE),
               COUNT(*) FILTER (WHERE expected_investment_date >= CURRENT_DATE
                                  AND expected_investment_date < date_trunc('month', CURRENT_DATE) + INTERVAL '1 month'),
               COUNT(*) FILTER (WHERE expected_investment_date >= date_trunc('month', CURRENT_DATE) + INTERVAL '1 month'
                                  AND expected_investment_date < date_trunc('month', CURRENT_DATE) + INTERVAL '4 months'),
               COUNT(*) FILTER (WHERE expected_investment_date >= date_trunc('month', CURRENT_DATE) + INTERVAL '4 months'),
               COUNT(*) FILTER (WHERE expected_investment_date IS NULL),
               ROUND(AVG(age)::numeric, 0)
        FROM o
    """), params=p).one()
    v = [int(x or 0) for x in h[:15]]
    health = {
        "open": v[0], "avg_age_days": int(h[15]) if h[15] is not None else None,
        "age": [{"label": lbl, "count": n} for lbl, n in zip(("Up to a week", "8–30 days", "1–3 months", "3–6 months", "Over 6 months", "Date unknown"), v[1:7]) if n or lbl != "Date unknown"],
        "never_followed_up": v[7], "untouched_30_days": v[8], "overdue_followups": v[9],
        "expected": [{"label": lbl, "count": n} for lbl, n in zip(("Date passed", "This month", "Next 3 months", "Later", "Not set"), v[10:15])],
    }
    return {
        "references": references,
        "places": {"state": place("state"), "city": place("city")},
        "segments": {"temperature": segment("lead_temperature"), "lead_type": segment("lead_type"),
                     "basket": [_outcome(r[0], r[1:6]) for r in basket_rows]},
        "activity": activity,
        "health": health,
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
    ] + ([("Confirmed vs really subscribed", [
        ("Confirmed", data["subscriber_check"]["confirmed"]), ("Really subscribed", data["subscriber_check"]["subscribed"]),
        ("In the file but not subscribed", data["subscriber_check"]["not_active"]),
        ("Not in the subscriber file", data["subscriber_check"]["not_found"]), ("Not checked yet", data["subscriber_check"]["unchecked"]),
        ("Verified", f'{data["subscriber_check"]["verified_pct"]}%'),
        ("Last checked", (data["subscriber_check"]["last_run_at"] or "—")[:16]),
        ("Subscriber file updated", (data["subscriber_check"]["file_updated_at"] or "—")[:16]),
    ])] if data.get("subscriber_check") else []))
    monthly = Sheet("Monthly", data["series"], [
        Col("Month", "label", 12), Col("New leads", "leads", 11, "int"), Col("Previous month", "leads_prev_month", 15, "int"),
        Col("Same month last year", "leads_last_year", 20, "int"), Col("Month on month", "mom_growth_pct", 15, "pct"),
        Col("Year on year", "yoy_growth_pct", 13, "pct"), Col("Confirmed", "conversions", 11, "int"),
        Col("Not interested", "not_interested", 14, "int"), Col("To AIF", "transferred_aif", 9, "int"),
        Col("Calls", "calls", 8, "int"), Col("Meetings booked", "meetings", 15, "int"), Col("Meeting outcomes", "outcomes", 16, "int"),
        Col("Notes", "notes", 8, "int"),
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
    sources = Sheet("Lead sources", data["tracking"]["sources"], [
        Col("Source", "label", 24), Col("Leads", "leads", 10, "int"), Col(f"Added in the last {months} months", "in_period", 16, "int"),
        Col("Open", "open", 10, "int"), Col("Confirmed", "confirmed", 11, "int"), Col("Not interested", "not_interested", 14, "int"),
        Col("Transferred to AIF", "transferred_aif", 17, "int"), Col("Conversion", "conversion_pct", 12, "pct"),
    ])
    parts = [summary_sheet, monthly, breakdowns, rms, sources]
    sub = data.get("subscriber_check")
    if sub and sub.get("confirmed"):
        parts.append(Sheet("Confirmed vs subscribed", sub["by_rm"], [
            Col("Handled by", "label", 24), Col("Confirmed", "confirmed", 11, "int"), Col("Really subscribed", "subscribed", 17, "int"),
            Col("In file, not subscribed", "not_active", 21, "int"), Col("Not in subscriber file", "not_found", 21, "int"),
            Col("Not checked yet", "unchecked", 15, "int"), Col("Verified", "verified_pct", 10, "pct"),
        ]))
    ins = data.get("insights")
    if ins:
        def outcome_cols(first):
            return [
        Col(first, "label", 26), Col("Leads", "leads", 9, "int"), Col("Open", "open", 9, "int"), Col("Confirmed", "confirmed", 11, "int"),
        Col("Not interested", "not_interested", 14, "int"), Col("To AIF", "transferred_aif", 9, "int"), Col("Conversion", "conversion_pct", 12, "pct"),
    ]
        ref = ins["references"]
        parts.append(Sheet("References", ref["rows"], outcome_cols("Reference") + [
            Col(f"Added in the last {months} months", "in_period", 16, "int"), Col("Last referred", "last_at", 13, "date")]))
        parts.append(Sheet("Which leads convert",
                           [{**r, "label": f"{k}: {r['label']}"} for k, key in (("Temperature", "temperature"), ("Lead type", "lead_type"),
                                                                              ("Basket", "basket"))
                            for r in ins["segments"][key]], outcome_cols("Segment")))
        parts.append(Sheet("States", ins["places"]["state"], outcome_cols("State")))
        parts.append(Sheet("Cities", ins["places"]["city"], outcome_cols("City")))
        act = ins["activity"]
        parts.append(Sheet("Team activity", act["people"], [
            Col("Person", "label", 24), Col("Entries", "entries", 9, "int"), Col("Calls", "calls", 8, "int"), Col("Meetings booked", "meetings", 15, "int"),
            Col("Meeting outcomes", "outcomes", 16, "int"), Col("Notes", "notes", 8, "int"), Col("Leads worked", "leads", 13, "int"),
            Col("Confirmed", "confirmed", 11, "int"), Col("Last entry", "last_at", 17)]))
        hl = ins["health"]
        parts.append(("pairs", "Pipeline health", [
            ("Open leads", [("Open leads", hl["open"]), ("Average age (days)", hl["avg_age_days"] if hl["avg_age_days"] is not None else "—"),
                            ("Never followed up", hl["never_followed_up"]), ("Untouched for 30+ days", hl["untouched_30_days"]),
                            ("Follow-up overdue", hl["overdue_followups"])]),
            ("Age of open leads", [(x["label"], x["count"]) for x in hl["age"]]),
            ("Expected investment (open leads)", [(x["label"], x["count"]) for x in hl["expected"]]),
            (f"Activity, last {months} months", [("Calls logged", act["calls"]), ("Meetings booked", act["meetings"]),
                                                  ("Meeting outcomes", act["outcomes"]), ("Notes", act["notes"]),
                                                  ("Leads worked on", act["leads_touched"])]
             + [(f"Meetings: {x['label']}", x["count"]) for x in act["meeting_modes"]]
             + [(f"Result: {STATUS_LABEL.get(x['label'], x['label'])}", x["count"]) for x in act["results"]]),
            ("References", [("Leads with a reference", ref["leads_with_reference"]), ("People referring", ref["referrers"]),
                            ("Share of all leads", f'{ref["share_pct"]}%'), ("Conversion with a reference", f'{ref["conversion_pct"]}%'),
                            ("Conversion without", f'{ref["no_reference_conversion_pct"]}%')]),
        ]))
    web = data["tracking"].get("website")
    if web:
        parts.append(Sheet("Website forms", web["forms"], [
            Col("Form", "label", 30), Col("Submissions", "submissions", 13, "int"), Col("Became leads", "leads", 13, "int"),
            Col("Confirmed", "confirmed", 11, "int"),
        ]))
    info = [("Exported on", datetime.now()), ("Exported by", handlers.name_for_user(user["email_id"], user.get("name"))),
            ("Period", f"Last {months} months"), ("As of", data["as_of"])]
    return xlsx_response(build_workbook(parts, info),
                         f"Niveshaay-CRM-Analytics-{months}-months-{stamp()}.xlsx")
