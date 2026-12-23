"""Did a confirmed lead really subscribe?

The subscriber file uploaded in the dashboard's Communication section is stored by the dashboard API in
its own schema (HUB_SCHEMA, default hub): `clients` (one row per person: email, phone, first name) and
`client_portfolios` (their baskets with the file's "Cycle Level Status"). Each upload replaces the
basket rows, so they always describe the latest file.

Every lead marked Confirmed is looked up there, read-only:
  * matched by mobile number (the last 10 digits, so +91 / spaces / dashes do not matter) or by e-mail
    (any case). The file keeps only a first name to greet people by, so a name alone cannot prove who
    someone is; it is shown as a cross-check ("name matches") next to a phone / e-mail match.
  * subscribed  = a matched subscriber has a basket in an active status (SUBSCRIBED, GRACE PERIOD,
                  SUBSCRIBED_USER_CANCELLED, ACTIVE: the same statuses the dashboard counts as active);
    not_active  = found in the file, but only requested access / unsubscribed / no basket in the latest file;
    not_found   = no subscriber with that mobile number or e-mail.

Confirmed automatically: on each full run, an open lead (or one marked Not Interested) whose mobile
number or e-mail belongs to an active subscriber in the file is marked Confirmed under its RM, with a
journey entry signed "Subscriber check" saying how it was matched. Leads handed to the AIF team are left
alone, and a lead is confirmed this way only once (if someone un-confirms it, it stays that way). SUBSCRIBER_AUTO_CONFIRM=false turns this off.

When it runs: once a day (the first half-hour tick from 8:00 India time), again whenever a new file has
been uploaded (checked every 30 minutes), straight away when a lead is confirmed, and when an admin
presses "Check now". Results are kept in dash_data.subscriber_checks (one row per confirmed lead).
"""
import logging
import os
import re
import threading
import time
from datetime import datetime, timedelta, timezone
from typing import Iterable, Optional

from sqlmodel import Session, text

from prospect_db import (SCHEMA, T_CLIENTS, T_JOURNEY, TRANSFERRED_AIF, accessible_owner_emails, ensure_prospect_tables,
                         latest_status_expr, sync_follow_up_reminder)

logger = logging.getLogger(__name__)

T_CHECK = f"{SCHEMA}.subscriber_checks"
T_STATE = f"{SCHEMA}.subscriber_check_state"
_hub = (os.getenv("HUB_SCHEMA") or "hub").strip()
HUB = _hub if re.fullmatch(r"[a-z_][a-z0-9_]{0,62}", _hub) else "hub"   # it goes into SQL: a plain name only
ACTIVE = ("SUBSCRIBED", "GRACE PERIOD", "SUBSCRIBED_USER_CANCELLED", "ACTIVE")
STATUS_WORDS = {"SUBSCRIBED": "Subscribed", "GRACE PERIOD": "Grace period", "SUBSCRIBED_USER_CANCELLED": "Subscribed (renewal cancelled)",
                "ACTIVE": "Active", "UNSUBSCRIBED": "Unsubscribed", "RENEWED": "Unsubscribed",
                "REQUESTED_ACCESS": "Requested access"}
VERDICTS = ("subscribed", "not_active", "not_found")
RUN_FROM_HOUR = 8
AUTO_BY = "Subscriber check"   # the journey entry's "by" for an automatic confirm
IST = timezone(timedelta(hours=5, minutes=30))
_lock = threading.Lock()
_ready = False
_started = False


def now_ist() -> datetime:
    return datetime.now(IST).replace(tzinfo=None)


def ensure_tables(session: Session) -> None:
    global _ready
    if _ready:
        return
    session.exec(text(f"""
        CREATE TABLE IF NOT EXISTS {T_CHECK} (
            client_id          INTEGER PRIMARY KEY,
            verdict            TEXT NOT NULL,          -- subscribed | not_active | not_found
            matched_by         TEXT,                   -- phone | email | phone+email
            name_agrees        BOOLEAN,                -- the file's first name = the lead's (NULL: the file has none)
            hub_client_code    TEXT,
            baskets            TEXT,                   -- 'Basket: Status; ...' of the matched subscriber
            first_verified_at  TIMESTAMP,              -- India time it was first seen subscribed
            checked_at         TIMESTAMP NOT NULL      -- India time
        )"""))
    session.exec(text(f"""
        CREATE TABLE IF NOT EXISTS {T_STATE} (
            id           INTEGER PRIMARY KEY,
            last_run_at  TIMESTAMP,
            file_stamp   TEXT,
            subscribers  INTEGER,
            last_error   TEXT
        )"""))
    session.commit()
    _ready = True


def hub_ready(session: Session) -> bool:
    row = session.exec(text("SELECT to_regclass(:a), to_regclass(:b)"),
                       params={"a": f"{HUB}.clients", "b": f"{HUB}.client_portfolios"}).one()
    return bool(row[0] and row[1])


def file_info(session: Session) -> dict:
    """How the subscriber file looks now: people on it, active subscribers, when its baskets were last written."""
    row = session.exec(text(f"""
        SELECT (SELECT COUNT(*) FROM {HUB}.clients),
               (SELECT COUNT(DISTINCT client_id) FROM {HUB}.client_portfolios WHERE UPPER(subscription_status) = ANY(:active)),
               (SELECT MAX(created_at) FROM {HUB}.client_portfolios),
               (SELECT COUNT(*) FROM {HUB}.client_portfolios)
    """), params={"active": list(ACTIVE)}).one()
    updated = row[2]
    if updated is not None and getattr(updated, "tzinfo", None) is not None:
        updated = updated.astimezone(IST).replace(tzinfo=None)
    return {"people": int(row[0] or 0), "active_subscribers": int(row[1] or 0),
            "updated_at": updated, "stamp": f"{row[0]}|{row[3]}|{row[2]}"}


_info_cache: dict = {"at": 0.0, "val": None}


def cached_file_info(session: Session):
    """(file is there, file_info) for the screens, refreshed at most once a minute: the counts on the
    Confirmed page and Analytics do not re-count the whole subscriber file on every visit."""
    if _info_cache["val"] is not None and time.monotonic() - _info_cache["at"] < 60:
        return _info_cache["val"]
    available = hub_ready(session)
    val = (available, file_info(session) if available else None)
    _info_cache.update(at=time.monotonic(), val=val)
    return val


def _state(session: Session):
    return session.exec(text(f"SELECT last_run_at, file_stamp, subscribers, last_error FROM {T_STATE} WHERE id = 1")).first()


def _save_state(session: Session, when: datetime, stamp: Optional[str], subscribers: Optional[int], error: Optional[str]) -> None:
    session.exec(text(f"""
        INSERT INTO {T_STATE} (id, last_run_at, file_stamp, subscribers, last_error) VALUES (1, :w, :s, :n, :e)
        ON CONFLICT (id) DO UPDATE SET last_run_at = EXCLUDED.last_run_at, file_stamp = EXCLUDED.file_stamp,
                                       subscribers = EXCLUDED.subscribers, last_error = EXCLUDED.last_error
    """), params={"w": when, "s": stamp, "n": subscribers, "e": error})


def _first_word(name: str) -> str:
    for w in (name or "").split():
        letters = re.sub(r"[^\w]|[\d_]", "", w, flags=re.UNICODE).lower()
        if letters in ("dr", "mr", "mrs", "ms", "miss", "prof", "md", "sri", "shri", "shree", "smt", "km", "kumari"):
            continue
        return letters
    return ""


def _status_word(s: str) -> str:
    return STATUS_WORDS.get((s or "").upper(), (s or "").title() or "No status")


def auto_confirm_enabled() -> bool:
    return os.getenv("SUBSCRIBER_AUTO_CONFIRM", "true").strip().lower() not in ("0", "false", "no", "off")


def _auto_confirm(session: Session) -> list:
    """Open / Not Interested leads that the file shows as active subscribers: confirmed now (not committed
    here; run() commits it with the check). Returns their ids."""
    rows = session.exec(text(f"""
        WITH l AS MATERIALIZED (
            SELECT t.id, RIGHT(regexp_replace(COALESCE(t.contact, ''), '[^0-9]', '', 'g'), 10) AS ph,
                   LOWER(TRIM(COALESCE(t.email, ''))) AS em
            FROM {T_CLIENTS} t WHERE COALESCE({latest_status_expr('t')}, '') NOT IN ('Subscribed', :aif)
              -- once per lead: if someone un-confirms it afterwards, that decision stands
              AND NOT EXISTS (SELECT 1 FROM {T_JOURNEY} a WHERE a.client_id = t.id AND a.created_by = :by
                              AND a.follow_up_status = 'Subscribed')
        ), s AS MATERIALIZED (
            SELECT c.id, RIGHT(regexp_replace(COALESCE(c.phone, ''), '[^0-9]', '', 'g'), 10) AS ph,
                   LOWER(TRIM(COALESCE(c.email, ''))) AS em
            FROM {HUB}.clients c
            WHERE EXISTS (SELECT 1 FROM {HUB}.client_portfolios p WHERE p.client_id = c.id AND UPPER(p.subscription_status) = ANY(:active))
        ), m AS (
            SELECT l.id AS lid, s.id AS sid, TRUE AS by_phone, FALSE AS by_email FROM l JOIN s ON s.ph = l.ph WHERE LENGTH(l.ph) = 10
            UNION ALL
            SELECT l.id, s.id, FALSE, TRUE FROM l JOIN s ON s.em = l.em WHERE l.em <> '' AND POSITION('@' IN l.em) > 1
        )
        SELECT m.lid, BOOL_OR(m.by_phone), BOOL_OR(m.by_email),
               (SELECT STRING_AGG(DISTINCT p.portfolio_name, ', ') FROM {HUB}.client_portfolios p
                WHERE p.client_id = ANY(ARRAY_AGG(m.sid)) AND UPPER(p.subscription_status) = ANY(:active))
        FROM m GROUP BY m.lid ORDER BY m.lid
    """), params={"aif": TRANSFERRED_AIF, "active": list(ACTIVE), "by": AUTO_BY}).all()
    done = []
    for lid, by_phone, by_email, baskets in rows:
        how = " and ".join(w for w, on in (("mobile number", by_phone), ("e-mail", by_email)) if on)
        msg = f"Confirmed automatically: found as an active subscriber in the client file (matched by {how})."
        if baskets:
            msg += f" Basket{'s' if ',' in baskets else ''}: {baskets}."
        session.exec(text(f"""
            INSERT INTO {T_JOURNEY} (client_id, follow_up_status, message, created_by, entry_kind)
            VALUES (:c, 'Subscribed', :m, :by, 'close')
        """), params={"c": int(lid), "m": msg[:8000], "by": AUTO_BY})
        sync_follow_up_reminder(session, int(lid))
        done.append(int(lid))
    return done


def run(session: Session, client_ids: Optional[Iterable[int]] = None) -> dict:
    """Check confirmed leads (all of them, or just these) against the subscriber file. Returns counts."""
    ensure_tables(session)
    ensure_prospect_tables(session)
    when = now_ist()
    ids = [int(i) for i in client_ids] if client_ids is not None else None
    with _lock:
        if not hub_ready(session):
            if ids is None:
                _save_state(session, when, None, None, "The subscriber file has not been uploaded on this server yet")
                session.commit()
            return {"available": False}
        info = file_info(session)
        auto = _auto_confirm(session) if ids is None and auto_confirm_enabled() else []
        where = f"{latest_status_expr('t')} = 'Subscribed'"
        params: dict = {}
        if ids is not None:
            if not ids:
                return {"available": True, "checked": 0}
            where += " AND t.id = ANY(:ids)"
            params["ids"] = ids
        leads = session.exec(text(f"SELECT t.id, t.name FROM {T_CLIENTS} t WHERE {where}"), params=params).all()
        # Two plain equality joins (phone, e-mail) so the database can hash-join the whole file once.
        rows = session.exec(text(f"""
            WITH l AS MATERIALIZED (
                SELECT t.id, RIGHT(regexp_replace(COALESCE(t.contact, ''), '[^0-9]', '', 'g'), 10) AS ph,
                       LOWER(TRIM(COALESCE(t.email, ''))) AS em
                FROM {T_CLIENTS} t WHERE {where}
            ), s AS MATERIALIZED (
                SELECT c.id, c.client_code, c.first_name,
                       RIGHT(regexp_replace(COALESCE(c.phone, ''), '[^0-9]', '', 'g'), 10) AS ph,
                       LOWER(TRIM(COALESCE(c.email, ''))) AS em
                FROM {HUB}.clients c
            ), m AS (
                SELECT l.id AS lid, s.id AS sid, TRUE AS by_phone, FALSE AS by_email FROM l JOIN s ON s.ph = l.ph WHERE LENGTH(l.ph) = 10
                UNION ALL
                SELECT l.id, s.id, FALSE, TRUE FROM l JOIN s ON s.em = l.em WHERE l.em <> '' AND POSITION('@' IN l.em) > 1
            ), g AS (
                SELECT lid, sid, BOOL_OR(by_phone) AS by_phone, BOOL_OR(by_email) AS by_email FROM m GROUP BY lid, sid
            )
            SELECT g.lid, g.sid::text, s.client_code, s.first_name, g.by_phone, g.by_email,
                   COALESCE((SELECT json_agg(json_build_object('basket', p.portfolio_name, 'status', p.subscription_status)
                                             ORDER BY p.portfolio_name)
                             FROM {HUB}.client_portfolios p WHERE p.client_id = g.sid), '[]'::json)
            FROM g JOIN s ON s.id = g.sid
        """), params=params).all()
        found: dict = {}
        for lid, _sid, code, first, by_phone, by_email, baskets in rows:
            found.setdefault(int(lid), []).append({"code": code, "first": (first or "").strip(), "phone": bool(by_phone),
                                                    "email": bool(by_email), "baskets": baskets or []})
        counts = {v: 0 for v in VERDICTS}
        for lid, name in leads:
            subs = found.get(int(lid), [])
            active = [s for s in subs if any((b.get("status") or "").upper() in ACTIVE for b in s["baskets"])]
            chosen = active or subs
            verdict = "subscribed" if active else "not_active" if subs else "not_found"
            counts[verdict] += 1
            matched_by = "+".join(k for k in ("phone", "email") if any(s[k] for s in chosen)) or None
            lead_first = _first_word(name)
            firsts = [s["first"].lower() for s in chosen if s["first"] and s["first"].lower() != "investor"]
            name_agrees = (lead_first in firsts) if (chosen and firsts and lead_first) else None
            seen, parts = set(), []
            for s in chosen:
                for b in s["baskets"]:
                    label = f"{b.get('basket')}: {_status_word(b.get('status'))}"
                    if label not in seen:
                        seen.add(label)
                        parts.append(label)
            session.exec(text(f"""
                INSERT INTO {T_CHECK} (client_id, verdict, matched_by, name_agrees, hub_client_code, baskets, first_verified_at, checked_at)
                VALUES (:c, :v, :m, :n, :code, :b, CASE WHEN :v = 'subscribed' THEN CAST(:w AS TIMESTAMP) END, :w)
                ON CONFLICT (client_id) DO UPDATE SET verdict = EXCLUDED.verdict, matched_by = EXCLUDED.matched_by,
                    name_agrees = EXCLUDED.name_agrees, hub_client_code = EXCLUDED.hub_client_code, baskets = EXCLUDED.baskets,
                    first_verified_at = COALESCE({T_CHECK}.first_verified_at, EXCLUDED.first_verified_at), checked_at = EXCLUDED.checked_at
            """), params={"c": int(lid), "v": verdict, "m": matched_by, "n": name_agrees,
                          "code": chosen[0]["code"] if chosen else None, "b": "; ".join(parts) or None, "w": when})
        if ids is None:
            # A lead that is no longer confirmed (revived, deleted) drops out.
            session.exec(text(f"""DELETE FROM {T_CHECK} k WHERE NOT EXISTS (
                SELECT 1 FROM {T_CLIENTS} t WHERE t.id = k.client_id AND {latest_status_expr('t')} = 'Subscribed')"""))
            _save_state(session, when, info["stamp"], info["active_subscribers"], None)
            _info_cache.update(at=time.monotonic(), val=(True, info))
        session.commit()
    if auto:
        logger.info("Subscriber check: confirmed %d lead(s) found subscribed in the file: %s", len(auto), auto)
    logger.info("Subscriber check (%s): %s", "all confirmed leads" if ids is None else f"lead(s) {ids}", counts)
    return {"available": True, "checked": len(leads), "auto_confirmed": len(auto), **counts}


def maybe_run(session: Session, now: Optional[datetime] = None) -> Optional[dict]:
    """The scheduler's tick: run once a day from 8:00, and whenever a new subscriber file has been uploaded."""
    ensure_tables(session)
    now = now or now_ist()
    if not hub_ready(session):
        return None
    st = _state(session)
    stamp = file_info(session)["stamp"]
    daily_due = now.hour >= RUN_FROM_HOUR and (st is None or st[0] is None or st[0].date() < now.date())
    new_file = st is not None and st[1] is not None and st[1] != stamp
    if daily_due or new_file or st is None:
        return run(session)
    return None


def check_lead_quietly(session: Session, client_id: int) -> Optional[str]:
    """After a Confirm: check that lead now. Never lets a problem here stop the confirmation."""
    try:
        run(session, [client_id])
        row = session.exec(text(f"SELECT verdict FROM {T_CHECK} WHERE client_id = :c"), params={"c": client_id}).first()
        return row[0] if row else None
    except Exception:
        session.rollback()
        logger.exception("Subscriber check for lead %s failed", client_id)
        return None


def for_lead(session: Session, client_id: int, current_status: Optional[str]) -> dict:
    """The lead window's fields (same names as the list's): only for a confirmed lead."""
    keys = ("sub_verdict", "sub_matched_by", "sub_name_agrees", "sub_baskets", "sub_checked_at", "sub_first_verified_at")
    if current_status != "Subscribed":
        return dict.fromkeys(keys)
    ensure_tables(session)
    row = session.exec(text(f"""SELECT verdict, matched_by, name_agrees, baskets, checked_at, first_verified_at
                                FROM {T_CHECK} WHERE client_id = :c"""), params={"c": client_id}).first()
    if not row:
        return dict.fromkeys(keys)
    out = dict(zip(keys, row))
    for k in ("sub_checked_at", "sub_first_verified_at"):
        out[k] = str(out[k]) if out[k] else None
    return out


def summary(session: Session, user: dict) -> dict:
    """Confirmed vs really subscribed, within what the person can see; per RM too."""
    ensure_tables(session)
    ensure_prospect_tables(session)
    owners = accessible_owner_emails(session, user)
    scope, params = ("LOWER(COALESCE(t.owner_email, '')) = ANY(:acc_owners)", {"acc_owners": owners}) if owners is not None else ("1=1", {})
    rows = session.exec(text(f"""
        SELECT COALESCE(NULLIF(TRIM(t.handled_by), ''), 'Not set') AS rm, COALESCE(k.verdict, 'unchecked') AS v, COUNT(*)
        FROM {T_CLIENTS} t LEFT JOIN {T_CHECK} k ON k.client_id = t.id
        WHERE {scope} AND {latest_status_expr('t')} = 'Subscribed'
        GROUP BY 1, 2
    """), params=params).all()
    totals = {v: 0 for v in (*VERDICTS, "unchecked")}
    per_rm: dict = {}
    for rm, v, n in rows:
        totals[v] = totals.get(v, 0) + int(n)
        r = per_rm.setdefault(rm, {"label": rm, "confirmed": 0, **{x: 0 for x in (*VERDICTS, "unchecked")}})
        r[v] += int(n)
        r["confirmed"] += int(n)
    confirmed = sum(totals.values())
    by_rm = sorted(per_rm.values(), key=lambda r: (-r["confirmed"], r["label"]))
    for r in by_rm:
        r["verified_pct"] = round(r["subscribed"] / r["confirmed"] * 100.0, 1) if r["confirmed"] else 0.0
    st = _state(session)
    available, info = cached_file_info(session)
    return {
        "available": available,
        "confirmed": confirmed, **totals,
        "verified_pct": round(totals["subscribed"] / confirmed * 100.0, 1) if confirmed else 0.0,
        "by_rm": by_rm,
        "last_run_at": str(st[0]) if st and st[0] else None,
        "last_error": st[3] if st else None,
        "file_updated_at": str(info["updated_at"]) if info and info["updated_at"] else None,
        "file_active_subscribers": info["active_subscribers"] if info else None,
    }


# ---------- background job ----------

def _loop(engine) -> None:
    time.sleep(90)   # let the server finish starting
    while True:
        try:
            with Session(engine) as session:
                maybe_run(session)
        except Exception:
            logger.exception("Subscriber check failed")
        try:
            import lead_business   # business from confirmed leads: worked out again if the file or the leads changed
            lead_business.refresh(engine)
        except Exception:
            logger.exception("Lead business refresh failed")
        time.sleep(30 * 60)


def start(engine) -> None:
    global _started
    if _started or engine is None:
        return
    if (os.getenv("SUBSCRIBER_CHECK_ENABLED", "true").strip().lower() in ("0", "false", "no", "off")):
        logger.info("Subscriber check disabled (SUBSCRIBER_CHECK_ENABLED)")
        return
    _started = True
    threading.Thread(target=_loop, args=(engine,), daemon=True, name="subscriber-check").start()
    logger.info("Subscriber check: confirmed leads vs %s.clients, daily from %s:00 and after each new file", HUB, RUN_FROM_HOUR)
