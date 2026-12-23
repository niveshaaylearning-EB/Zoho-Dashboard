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
  * price         = Plan Amount of the basket's latest paid cycle (with its plan length, e.g. 6m);
  * business      = Plan Amount summed over every paid cycle (all time);
  * since lead    = the same, for cycles that started on or after the day the lead came in;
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
from datetime import date, datetime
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
FIELDS = ("Contact", "Email", "PAN", "Scid", "Smallcase Name", "Plan Amount", "Plan Amount Payment Status",
          "Cycle Number", "Subscription Start Date", "Plan Duration", "Latest Subscription Status")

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

    # One entry per subscription cycle (the file's own row key), paid ones only, private baskets left out.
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
        cycles[key] = {"sub": sub, "basket": basket, "cycle": cyc, "paid": paid, "status": status,
                       "amount": _money(rec["Plan Amount"]), "start": _day(rec["Subscription Start Date"]),
                       "duration": str(rec["Plan Duration"] or "").strip(),
                       "phone": _phone(rec["Contact"]), "email": email}

    by_phone: dict = {}
    by_email: dict = {}
    for c in cycles.values():
        if c["phone"]:
            by_phone.setdefault(c["phone"], set()).add(id(c))
        if c["email"]:
            by_email.setdefault(c["email"], set()).add(id(c))
    by_id = {id(c): c for c in cycles.values()}

    leads_out: dict = {}
    all_subs: dict = {}          # subscription → its cycles, across all leads (for the totals, counted once)
    since_cycles: set = set()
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
        total = since = 0.0
        first: Optional[str] = None
        current = 0.0
        for sub, cs in subs.items():
            cs.sort(key=lambda c: c["cycle"])
            paid = [c for c in cs if c["paid"]]
            latest = cs[-1]
            active = latest["status"] in ACTIVE
            b_total = sum(c["amount"] for c in paid)
            b_since = sum(c["amount"] for c in paid if l["since"] and c["start"] and c["start"] >= l["since"])
            starts = [c["start"] for c in paid if c["start"]]
            last_paid = paid[-1] if paid else None
            if starts and (first is None or min(starts) < first):
                first = min(starts)
            if active and last_paid:
                current += last_paid["amount"]
            total += b_total
            since += b_since
            all_subs[sub] = paid
            for c in paid:
                if l["since"] and c["start"] and c["start"] >= l["since"]:
                    since_cycles.add(id(c))
            baskets.append({
                "name": latest["basket"], "active": active, "status": latest["status"] or None,
                "price": round(last_paid["amount"]) if last_paid else None,
                "duration": last_paid["duration"] if last_paid else None,
                "first_start": min(starts) if starts else None, "last_start": max(starts) if starts else None,
                "cycles_paid": len(paid), "business": round(b_total), "since_lead": round(b_since),
            })
        baskets.sort(key=lambda b: (not b["active"], -b["business"]))
        existing = bool(first and l["since"] and first < l["since"])
        if first and not existing:
            new_clients += 1
        leads_out[l["id"]] = {
            "found": True, "matched_by": " and ".join(matched), "lead_since": l["since"],
            "business": round(total), "since_lead": round(since), "current_price": round(current),
            "active_baskets": sum(1 for b in baskets if b["active"]), "first_subscribed": first,
            "existing_client": existing, "baskets": baskets,
        }

    found = [v for v in leads_out.values() if v["found"]]
    return {
        "file": {"name": up[1], "uploaded_at": str(up[2]) if up[2] else None} if up else None,
        "computed_at": datetime.now().isoformat(timespec="seconds"),
        "totals": {
            "confirmed": len(lead_list), "found": len(found),
            "business": round(sum(c["amount"] for cs in all_subs.values() for c in cs)),
            "since_lead": round(sum(by_id[i]["amount"] for i in since_cycles)),
            "current_price": round(sum(v["current_price"] for v in found)),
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
