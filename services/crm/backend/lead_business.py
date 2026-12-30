"""Business from confirmed leads: what each confirmed lead subscribed at, and the business it brought.

╔══════════════════════════════════════════════════════════════════════════════════════════════════╗
║  PRIVATE TO ONE PERSON: jay.chaudhari@niveshaay.com, AND NOBODY ELSE (not other admins either).  ║
║  - Not set from the environment, so no server setting can hand it to someone else.              ║
║  - The signed-in e-mail (forwarded by the dashboard, which signed the person in) must be         ║
║    OWNER_EMAIL, and the dashboard account with that e-mail must be APPROVED.                    ║
║  - Everyone else gets 404 Not found, as if it didn't exist; no other CRM answer carries these   ║
║    figures (not the lead list, the lead window, Analytics or any export).                       ║
╚══════════════════════════════════════════════════════════════════════════════════════════════════╝

Where the money comes from: the subscriber file uploaded in Business analysis (schema nia_analyser,
the active upload), read-only. A confirmed lead is matched to the file's rows by mobile number (last 10
digits of "Contact") or e-mail, the same way the subscriber check matches leads. Then, from the paid
cycles (Plan Amount Payment Status = SUCCESS; private baskets left out, as Business analysis does;
the same cycle twice in the file counted once):
  * paid          = Payment Amount (what the client actually paid; Plan Amount minus Offer Discount if blank);
  * list price    = Plan Amount;
  * discount      = Offer Discount (where the file's figure is bigger than the plan itself, as in ~2,000 old
                    rows, list price minus paid instead, the same correction Business analysis makes);
  * price now     = paid on the basket's latest paid cycle (with its plan length, e.g. 6m);
  * business      = paid, summed over every paid cycle (all time);
  * since lead    = the same, for NEW subscriptions only: a subscription (basket) whose first paid cycle
                    started on or after the day the lead came in, with all its paid cycles. Renewals of a
                    basket the client already had before the lead are left out (asked 2026-12-30), the
                    same rule as the automatic confirm in subscriber_check.py;
  * existing      = the client's first paid cycle started before the lead came in.

Reading the file takes ~15 s on the database, so the answer is worked out in the background and kept
until the file or the confirmed leads change (checked on every request and every 30 minutes).
"""
from __future__ import annotations

import hashlib
import logging
import re
import threading
import time
from datetime import datetime
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from sqlmodel import Session, text

from auth_utils import get_current_user
from database import get_session
from prospect_db import T_CLIENTS, ensure_prospect_tables, latest_status_expr
from subscriber_check import HUB

logger = logging.getLogger(__name__)

OWNER_EMAIL = "jay.chaudhari@niveshaay.com"
BA = "nia_analyser"
ACTIVE = {"SUBSCRIBED", "GRACE PERIOD", "GRACE_PERIOD", "SUBSCRIBED_USER_CANCELLED"}
PRIVATE = re.compile(r"private", re.I)
FIELDS = ("Contact", "Email", "PAN", "Scid", "Smallcase Name", "Plan Amount", "Payment Amount", "Offer Discount", "Offer Code",
          "Plan Amount Payment Status", "Cycle Number", "Subscription Start Date", "Plan Duration", "Latest Subscription Status")

_lock = threading.Lock()          # one computation at a time
_cache: dict = {"key": None, "result": None}
_working_on: Optional[str] = None


# ---------- who may see it ----------

def is_owner_email(email: Optional[str]) -> bool:
    return (email or "").strip().lower() == OWNER_EMAIL


def is_owner(session: Session, user: dict) -> bool:
    if not is_owner_email(user.get("email_id")):
        return False
    row = session.exec(text(f"SELECT email, status FROM {HUB}.users WHERE LOWER(email) = :e LIMIT 1"),
                       params={"e": OWNER_EMAIL}).first()
    return bool(row and is_owner_email(row[0]) and row[1] == "APPROVED")


def require_owner(session: Session = Depends(get_session), user: dict = Depends(get_current_user)) -> dict:
    if not is_owner(session, user):
        raise HTTPException(status_code=404, detail="Not found")
    return user


# ---------- small helpers ----------

def _phone(v) -> str:
    d = re.sub(r"\D", "", str(v or ""))[-10:]
    return d if len(d) == 10 else ""


def _email(v) -> str:
    e = str(v or "").strip().lower()
    return e if "@" in e[1:] else ""


def _money(v) -> float:
    try:
        return float(re.sub(r"[₹,\s]", "", str(v or "")) or 0)
    except ValueError:
        return 0.0


def _day(v) -> Optional[str]:
    """YYYY-MM-DD from the file's date text (it is stored as 2026-12-23 or 2026-12-23T…)."""
    m = re.match(r"(\d{4})-(\d{2})-(\d{2})", str(v or ""))
    return f"{m[1]}-{m[2]}-{m[3]}" if m else None


# ---------- inputs (cheap) and the key they make ----------

def _inputs(session: Session):
    ensure_prospect_tables(session)
    leads = session.exec(text(f"""
        SELECT t.id, t.contact, t.email, t.created_at FROM {T_CLIENTS} t
        WHERE {latest_status_expr('t')} = 'Subscribed' ORDER BY t.id""")).all()
    try:
        up = session.exec(text(f"""SELECT id, file_name, uploaded_at FROM {BA}.upload_sessions
                                   WHERE is_active ORDER BY uploaded_at DESC LIMIT 1""")).first()
    except Exception:   # Business analysis not set up in this database
        session.rollback()
        up = None
    lead_list = [{"id": int(i), "phone": _phone(c), "email": _email(e),
                  "since": (ca.date() if isinstance(ca, datetime) else ca).isoformat() if ca else None}
                 for i, c, e, ca in leads]
    h = hashlib.sha1()
    h.update(str(up[0] if up else "").encode())
    for l in lead_list:
        h.update(f"|{l['id']},{l['phone']},{l['email']},{l['since']}".encode())
    return lead_list, up, h.hexdigest()


# ---------- the computation (slow: reads the file) ----------

def _compute(engine, lead_list: list, up) -> dict:
    phones = sorted({l["phone"] for l in lead_list if l["phone"]})
    emails = sorted({l["email"] for l in lead_list if l["email"]})
    rows = []
    if up and (phones or emails):
        cols = ", ".join(f"v->>'{f}'" for f in FIELDS)
        with Session(engine) as s:
            s.exec(text("SET TRANSACTION READ ONLY"))
            s.exec(text("SET LOCAL statement_timeout = '180s'"))
            rows = s.exec(text(f"""
                SELECT {cols} FROM {BA}.upload_data d, json_array_elements(d.rows_json) v
                WHERE d.session_id = :sid
                  AND (RIGHT(regexp_replace(COALESCE(v->>'Contact', ''), '[^0-9]', '', 'g'), 10) = ANY(:phones)
                       OR LOWER(TRIM(COALESCE(v->>'Email', ''))) = ANY(:emails))"""),
                params={"sid": up[0], "phones": phones, "emails": emails}).all()
            s.rollback()

    # One entry per subscription cycle (the file's own row key), private baskets left out.
    cycles: dict = {}
    for r in rows:
        rec = dict(zip(FIELDS, r))
        basket = str(rec["Smallcase Name"] or "").strip()
        if not basket or PRIVATE.search(basket):
            continue
        email, scid = _email(rec["Email"]), str(rec["Scid"] or "").strip()
        pan = str(rec["PAN"] or "").strip().upper()
        sub = f"{email}|{scid}" if email and scid else f"{pan}|{basket}"
        try:
            cyc = int(float(rec["Cycle Number"] or 0))
        except ValueError:
            cyc = 0
        key = f"{sub}|{cyc}"
        status = str(rec["Latest Subscription Status"] or "").strip().upper()
        paid = str(rec["Plan Amount Payment Status"] or "").strip().upper() == "SUCCESS"
        if key in cycles and not (paid and not cycles[key]["paid"]):
            continue
        list_price, offer = _money(rec["Plan Amount"]), _money(rec["Offer Discount"])
        pay_text = str(rec["Payment Amount"] or "").strip()
        amount = _money(pay_text) if pay_text else max(0.0, list_price - offer)
        if list_price > 0 and offer > list_price:   # the file's Offer Discount is bigger than the plan itself
            offer = max(0.0, list_price - amount)
        cycles[key] = {"sub": sub, "basket": basket, "cycle": cyc, "paid": paid, "status": status,
                       "amount": amount, "list": list_price, "discount": max(0.0, offer),
                       "code": str(rec["Offer Code"] or "").strip(),
                       "start": _day(rec["Subscription Start Date"]), "duration": str(rec["Plan Duration"] or "").strip(),
                       "phone": _phone(rec["Contact"]), "email": email}

    by_phone: dict = {}
    by_email: dict = {}
    for c in cycles.values():
        if c["phone"]:
            by_phone.setdefault(c["phone"], set()).add(id(c))
        if c["email"]:
            by_email.setdefault(c["email"], set()).add(id(c))
    by_id = {id(c): c for c in cycles.values()}

    def money_of(paid: list) -> dict:
        """Paid, list price and discount over these paid cycles."""
        disc = [c for c in paid if c["discount"] > 0]
        return {"business": round(sum(c["amount"] for c in paid)), "list": round(sum(c["list"] for c in paid)),
                "discount": round(sum(c["discount"] for c in paid)),
                "payments": len(paid), "discounted_payments": len(disc)}

    leads_out: dict = {}
    all_paid: dict = {}          # id(cycle) → cycle, across all leads (the totals count each cycle once)
    since_paid: dict = {}
    current_cycles: dict = {}    # latest paid cycle of each active basket, across all leads
    new_clients = 0
    for l in lead_list:
        ids = set()
        matched = []
        if l["phone"] and l["phone"] in by_phone:
            ids |= by_phone[l["phone"]]; matched.append("mobile")
        if l["email"] and l["email"] in by_email:
            ids |= by_email[l["email"]]; matched.append("e-mail")
        mine = [by_id[i] for i in ids]
        if not mine:
            leads_out[l["id"]] = {"found": False}
            continue
        subs: dict = {}
        for c in mine:
            subs.setdefault(c["sub"], []).append(c)
        baskets = []
        lead_paid, lead_since = [], []
        first: Optional[str] = None
        current = current_list = 0.0
        for sub, cs in subs.items():
            cs.sort(key=lambda c: c["cycle"])
            paid = [c for c in cs if c["paid"]]
            starts = [c["start"] for c in paid if c["start"]]
            # A new subscription: its first paid cycle started on or after the lead day.
            since = paid if (l["since"] and starts and min(starts) >= l["since"]) else []
            latest = cs[-1]
            active = latest["status"] in ACTIVE
            last_paid = paid[-1] if paid else None
            if starts and (first is None or min(starts) < first):
                first = min(starts)
            if active and last_paid:
                current += last_paid["amount"]; current_list += last_paid["list"]
                current_cycles[id(last_paid)] = last_paid
            lead_paid += paid
            lead_since += since
            for c in paid:
                all_paid[id(c)] = c
            for c in since:
                since_paid[id(c)] = c
            m, ms = money_of(paid), money_of(since)
            baskets.append({
                "name": latest["basket"], "active": active, "status": latest["status"] or None,
                "price": round(last_paid["amount"]) if last_paid else None,
                "list_price": round(last_paid["list"]) if last_paid else None,
                "last_discount": round(last_paid["discount"]) if last_paid else None,
                "last_code": (last_paid["code"] or None) if last_paid and last_paid["discount"] > 0 else None,
                "duration": last_paid["duration"] if last_paid else None,
                "first_start": min(starts) if starts else None, "last_start": max(starts) if starts else None,
                "cycles_paid": len(paid), "business": m["business"], "since_lead": ms["business"],
                "discount": m["discount"], "discount_since_lead": ms["discount"], "discounted_payments": m["discounted_payments"],
            })
        baskets.sort(key=lambda b: (not b["active"], -b["business"]))
        existing = bool(first and l["since"] and first < l["since"])
        if first and not existing:
            new_clients += 1
        m, ms = money_of(lead_paid), money_of(lead_since)
        leads_out[l["id"]] = {
            "found": True, "matched_by": " and ".join(matched), "lead_since": l["since"],
            "business": m["business"], "since_lead": ms["business"],
            "discount": m["discount"], "discount_since_lead": ms["discount"],
            "payments": m["payments"], "discounted_payments": m["discounted_payments"],
            "current_price": round(current), "current_list": round(current_list),
            "active_baskets": sum(1 for b in baskets if b["active"]), "first_subscribed": first,
            "existing_client": existing, "baskets": baskets,
        }

    found = [v for v in leads_out.values() if v["found"]]
    t_all, t_since = money_of(list(all_paid.values())), money_of(list(since_paid.values()))
    pct = lambda a, b: round(a / b * 100.0, 1) if b else 0.0
    avg = lambda a, n: round(a / n) if n else 0
    return {
        "file": {"name": up[1], "uploaded_at": str(up[2]) if up[2] else None} if up else None,
        "computed_at": datetime.now().isoformat(timespec="seconds"),
        "totals": {
            "confirmed": len(lead_list), "found": len(found),
            "business": t_all["business"], "since_lead": t_since["business"],
            "list_value": t_all["list"],
            "current_price": round(sum(c["amount"] for c in current_cycles.values())),
            "current_list": round(sum(c["list"] for c in current_cycles.values())),
            "payments": t_all["payments"], "discounted_payments": t_all["discounted_payments"],
            "discount": t_all["discount"], "discount_since_lead": t_since["discount"],
            "discounted_share_pct": pct(t_all["discounted_payments"], t_all["payments"]),
            "discount_pct_of_list": pct(t_all["discount"], t_all["list"]),
            "avg_discount": avg(t_all["discount"], t_all["discounted_payments"]),
            "avg_discount_since_lead": avg(t_since["discount"], t_since["discounted_payments"]),
            "since_payments": t_since["payments"], "since_discounted_payments": t_since["discounted_payments"],
            "active_clients": sum(1 for v in found if v["active_baskets"]),
            "new_clients": new_clients, "existing_clients": sum(1 for v in found if v["existing_client"]),
        },
        "leads": {str(k): v for k, v in leads_out.items()},
    }


def _run(engine, key: str, lead_list: list, up) -> None:
    global _working_on
    try:
        with _lock:
            if _cache["key"] == key:
                return
            t = time.monotonic()
            result = _compute(engine, lead_list, up)
            _cache.update(key=key, result=result)
            logger.info("Lead business worked out for %d confirmed leads in %.1f s", len(lead_list), time.monotonic() - t)
    except Exception:
        logger.exception("Lead business could not be worked out")
    finally:
        _working_on = None


def _ensure(session: Session, engine) -> tuple[str, Optional[dict]]:
    """('ready' | 'working' | 'no_file', the latest answer if any). Starts the background work if needed."""
    global _working_on
    lead_list, up, key = _inputs(session)
    if not up:
        return "no_file", None
    if _cache["key"] == key:
        return "ready", _cache["result"]
    if _working_on != key:
        _working_on = key
        threading.Thread(target=_run, args=(engine, key, lead_list, up), daemon=True, name="lead-business").start()
    return "working", _cache["result"]


def refresh(engine) -> None:
    """The 30-minute tick: work it out again if the file or the confirmed leads have changed."""
    try:
        with Session(engine) as session:
            row = session.exec(text(f"SELECT status FROM {HUB}.users WHERE LOWER(email) = :e LIMIT 1"),
                               params={"e": OWNER_EMAIL}).first()
            if row and row[0] == "APPROVED":
                _ensure(session, engine)
    except Exception:
        logger.exception("Lead business refresh failed")


# ---------- the one route ----------

router = APIRouter(prefix="/api/lead-business", tags=["lead-business"])


@router.get("")
def lead_business(session: Session = Depends(get_session), user: dict = Depends(require_owner)):
    from database import engine
    state, result = _ensure(session, engine)
    return {"state": state, **(result or {"file": None, "computed_at": None, "totals": None, "leads": {}})}
