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

Confirmed automatically: on each full run, an open lead (or one marked Not Interested) is marked
Confirmed under its RM only if the person CONVERTED ON OR AFTER THE DAY THE LEAD CAME IN (the same day
counts), read from the paid cycles of the Business analysis file (nia_analyser, the active upload; private
baskets left out, as Business analysis and Lead business do), matched by mobile number or e-mail:
  * a new client: their first ever paid cycle started on or after the lead day; or
  * a new basket: a basket's first paid cycle (Cycle Number 1) started on or after the lead day.
A renewal of a basket they already had does not count, and being an existing subscriber does not count
(asked 2026-12-30: before that, any active subscriber was confirmed, so long-standing clients who filled
a website form were confirmed under the RM; undo_unearned_auto_confirms() took those back once).
The journey entry is signed "Subscriber check" and says what was bought and when. Leads handed to the AIF
team are left alone, and if a person changes the status after an automatic confirm, that decision stands.
SUBSCRIBER_AUTO_CONFIRM=false turns this off.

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


BA = "nia_analyser"                  # Business analysis schema (its active upload holds the paid cycles)
_PRIVATE = re.compile(r"private", re.I)
_paid_cache: dict = {"key": None, "rows": None}


def _paid_cycles(session: Session, phones: list, emails: list) -> Optional[list]:
    """Paid cycles (non-private) of these mobiles / e-mails in the Business analysis file:
    [(phone10, email, basket, start 'YYYY-MM-DD', cycle number)]. None when that file isn't there,
    so nothing is confirmed without proof. Reading the file takes a few seconds, so the answer is
    kept until the file or the people asked about change."""
    try:
        up = session.exec(text(f"SELECT id FROM {BA}.upload_sessions WHERE is_active ORDER BY uploaded_at DESC LIMIT 1")).first()
    except Exception:   # Business analysis not set up in this database
        session.rollback()
        return None
    if not up:
        return None
    phones, emails = sorted(set(phones)), sorted(set(emails))
    key = (str(up[0]), tuple(phones), tuple(emails))
    if _paid_cache["key"] == key:
        return _paid_cache["rows"]
    rows = []
    if phones or emails:
        rows = session.exec(text(f"""
            SELECT RIGHT(regexp_replace(COALESCE(v->>'Contact', ''), '[^0-9]', '', 'g'), 10),
                   LOWER(TRIM(COALESCE(v->>'Email', ''))), TRIM(COALESCE(v->>'Smallcase Name', '')),
                   SUBSTRING(COALESCE(v->>'Subscription Start Date', '') FROM '^[0-9]{{4}}-[0-9]{{2}}-[0-9]{{2}}'),
                   v->>'Cycle Number'
            FROM {BA}.upload_data d, json_array_elements(d.rows_json) v
            WHERE d.session_id = :sid
              AND UPPER(TRIM(COALESCE(v->>'Plan Amount Payment Status', ''))) = 'SUCCESS'
              -- IN (SELECT UNNEST(..)) is a hashed lookup; = ANY(array) compares every row with every entry
              AND (RIGHT(regexp_replace(COALESCE(v->>'Contact', ''), '[^0-9]', '', 'g'), 10) IN (SELECT UNNEST(CAST(:phones AS TEXT[])))
                   OR LOWER(TRIM(COALESCE(v->>'Email', ''))) IN (SELECT UNNEST(CAST(:emails AS TEXT[]))))"""),
            params={"sid": up[0], "phones": phones, "emails": emails}).all()
    out = []
    for ph, em, basket, start, cyc in rows:
        if not basket or _PRIVATE.search(basket) or not start:
            continue
        try:
            n = int(float(cyc or 0))
        except ValueError:
            n = 0
        out.append((ph or "", em or "", basket, start, n))
    _paid_cache.update(key=key, rows=out)
    return out


def _conversion(cycles: list, ph: str, em: str, since: Optional[str]) -> Optional[str]:
    """Why this lead counts as converted on or after its lead day (the journey text), or None."""
    if not since:
        return None
    mine = [c for c in cycles if (len(ph) == 10 and c[0] == ph) or (em and "@" in em and c[1] == em)]
    if not mine:
        return None
    first = min(c[3] for c in mine)
    after = sorted((c for c in mine if c[3] >= since), key=lambda c: (c[3], c[2]))
    if not after:
        return None
    if first >= since:
        picked = [c for c in after if c[3] == after[0][3]]
        what = "their first paid subscription"
    else:
        picked = [c for c in after if c[4] == 1]
        if not picked:
            return None   # only renewals of baskets they already had
        what = "a new basket"
    names = ", ".join(dict.fromkeys(c[2] for c in picked))
    return f"{what} ({names}) started on {picked[0][3]}"


def _how(ph: str, em: str, cycles: list) -> str:
    by_phone = len(ph) == 10 and any(c[0] == ph for c in cycles)
    by_email = bool(em) and any(c[1] == em for c in cycles)
    return " and ".join(w for w, on in (("mobile number", by_phone), ("e-mail", by_email)) if on) or "mobile number or e-mail"


def _auto_confirm(session: Session) -> list:
    """Open / Not Interested leads that converted on or after their lead day: confirmed now (not
    committed here; run() commits it with the check). Returns their ids."""
    # Materialized sets + IN (subquery) so the subscriber file is hashed once, not searched per lead.
    leads = session.exec(text(f"""
        WITH l AS MATERIALIZED (
            SELECT t.id, RIGHT(regexp_replace(COALESCE(t.contact, ''), '[^0-9]', '', 'g'), 10) AS ph,
                   LOWER(TRIM(COALESCE(t.email, ''))) AS em, TO_CHAR(t.created_at, 'YYYY-MM-DD') AS since
            FROM {T_CLIENTS} t WHERE COALESCE({latest_status_expr('t')}, '') NOT IN ('Subscribed', :aif)
              -- a person changed the status after an automatic confirm: that decision stands
              AND NOT EXISTS (SELECT 1 FROM {T_JOURNEY} a WHERE a.client_id = t.id AND a.created_by = :by
                                AND a.follow_up_status = 'Subscribed'
                                AND EXISTS (SELECT 1 FROM {T_JOURNEY} h WHERE h.client_id = t.id AND h.created_by <> :by
                                              AND COALESCE(h.follow_up_status, '') <> ''
                                              AND (h.created_at, h.id) > (a.created_at, a.id)))
        ), s AS MATERIALIZED (
            SELECT RIGHT(regexp_replace(COALESCE(c.phone, ''), '[^0-9]', '', 'g'), 10) AS ph,
                   LOWER(TRIM(COALESCE(c.email, ''))) AS em
            FROM {HUB}.clients c
        )
        -- only people in the subscriber file at all (any status), so the paid-cycle read stays small
        SELECT l.id, l.ph, l.em, l.since FROM l
        WHERE (LENGTH(l.ph) = 10 AND l.ph IN (SELECT ph FROM s))
           OR (POSITION('@' IN l.em) > 1 AND l.em IN (SELECT em FROM s))
        ORDER BY l.id
    """), params={"aif": TRANSFERRED_AIF, "by": AUTO_BY}).all()
    if not leads:
        return []
    cycles = _paid_cycles(session, [l[1] for l in leads if len(l[1]) == 10], [l[2] for l in leads if "@" in l[2]])
    if cycles is None:
        return []
    done = []
    for lid, ph, em, since in leads:
        why = _conversion(cycles, ph, em, since)
        if not why:
            continue
        msg = (f"Confirmed automatically: {why}, on or after the day the lead came in ({since}); "
               f"matched by {_how(ph, em, cycles)}.")
        session.exec(text(f"""
            INSERT INTO {T_JOURNEY} (client_id, follow_up_status, message, created_by, entry_kind)
            VALUES (:c, 'Subscribed', :m, :by, 'close')
        """), params={"c": int(lid), "m": msg[:8000], "by": AUTO_BY})
        sync_follow_up_reminder(session, int(lid))
        done.append(int(lid))
    return done


def unearned_auto_confirms(session: Session) -> Optional[list]:
    """Leads confirmed automatically (by the old rule) that are still Confirmed only because of that, and
    did not convert on or after their lead day: [(id, status to go back to, lead day)]. None without
    the Business analysis file."""
    rows = session.exec(text(f"""
        SELECT t.id, RIGHT(regexp_replace(COALESCE(t.contact, ''), '[^0-9]', '', 'g'), 10),
               LOWER(TRIM(COALESCE(t.email, ''))), TO_CHAR(t.created_at, 'YYYY-MM-DD'),
               (SELECT p.follow_up_status FROM {T_JOURNEY} p
                WHERE p.client_id = t.id AND COALESCE(p.follow_up_status, '') <> ''
                  AND (p.created_at, p.id) < (cur.created_at, cur.id)
                ORDER BY p.created_at DESC, p.id DESC LIMIT 1)
        FROM {T_CLIENTS} t
        JOIN LATERAL (SELECT j.created_by, j.created_at, j.id FROM {T_JOURNEY} j
                      WHERE j.client_id = t.id AND COALESCE(j.follow_up_status, '') <> ''
                      ORDER BY j.created_at DESC, j.id DESC LIMIT 1) cur ON TRUE
        WHERE {latest_status_expr('t')} = 'Subscribed' AND cur.created_by = :by
        ORDER BY t.id
    """), params={"by": AUTO_BY}).all()
    if not rows:
        return []
    cycles = _paid_cycles(session, [r[1] for r in rows if len(r[1]) == 10], [r[2] for r in rows if "@" in r[2]])
    if cycles is None:
        return None
    out = []
    for lid, ph, em, since, before in rows:
        if _conversion(cycles, ph, em, since):
            continue
        back = before if before and before not in ("Subscribed", "Revived") else "Revived"
        out.append((int(lid), back, since))
    return out


UNDO_MARK = "undo-old-auto-confirms-2026-12-30"


def undo_unearned_auto_confirms(session: Session) -> int:
    """Once (asked 2026-12-30): takes back the automatic confirms made under the old rule for people who
    did not convert on or after their lead day. Each goes back to the status it had before (a lead
    with none, or 'Revived', reopens as Revived), with a journey entry saying why. Not committed here."""
    done = session.exec(text(f"SELECT 1 FROM {T_STATE} WHERE id = 2 AND file_stamp = :m"), params={"m": UNDO_MARK}).first()
    if done:
        return 0
    todo = unearned_auto_confirms(session)
    if todo is None:
        return 0    # no Business analysis file yet: try again on a later run
    for lid, back, since in todo:
        msg = ("Automatic confirmation taken back: this person was already a subscriber and did not take a new "
               f"subscription or a new basket on or after the day the lead came in ({since}), so it does not count "
               "as a conversion from this lead.")
        session.exec(text(f"""
            INSERT INTO {T_JOURNEY} (client_id, follow_up_status, message, created_by, entry_kind)
            VALUES (:c, :s, :m, :by, :k)
        """), params={"c": lid, "s": back, "m": msg, "by": AUTO_BY, "k": "close" if back == "Not Interested" else "revive"})
        sync_follow_up_reminder(session, lid)
    session.exec(text(f"""
        INSERT INTO {T_STATE} (id, last_run_at, file_stamp, subscribers, last_error) VALUES (2, :w, :m, :n, NULL)
        ON CONFLICT (id) DO UPDATE SET last_run_at = EXCLUDED.last_run_at, file_stamp = EXCLUDED.file_stamp,
                                       subscribers = EXCLUDED.subscribers
    """), params={"w": now_ist(), "m": UNDO_MARK, "n": len(todo)})
    logger.info("Subscriber check: took back %d automatic confirms made under the old rule", len(todo))
    return len(todo)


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
        if ids is None:
            undo_unearned_auto_confirms(session)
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
    # The one-time take-back of old automatic confirms runs at the first tick after it ships.
    undo_due = session.exec(text(f"SELECT 1 FROM {T_STATE} WHERE id = 2 AND file_stamp = :m"),
                            params={"m": UNDO_MARK}).first() is None
    if daily_due or new_file or st is None or undo_due:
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
