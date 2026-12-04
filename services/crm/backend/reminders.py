"""WhatsApp reminders and prompts to the team, sent through the Evolution API.

A background thread wakes at every :00 and :30 India time and runs three checks:

  1. Meeting reminders (run_check): follow-ups whose 30-minute slot starts within the next
     PROSPECT_REMINDER_LEAD_MIN minutes (default 30). Per follow-up:
       * the RM briefing (messages.rm_meeting_reminder) to the RM's numbers: the mobile saved on
         data_users (mob) for the lead's owner and for the person in Handled By, plus any extra
         numbers they saved under "Reminders" in the toolbar;
       * the client reminder (messages.client_meeting_reminder) to the prospect's own number, unless
         PROSPECT_CLIENT_NOTIFY_ENABLED is false.
     Both wordings depend on the meeting mode (phone call / online / in person at a venue).

  2. Meeting-over prompts (run_outcome_prompts): once a booked slot has ended, the RM is asked on
     WhatsApp how it went (messages.rm_meeting_over). Their free-text reply is read by
     lead_intake.py and recorded as the meeting's outcome (status, temperature now, expected
     investment date, notes) on the lead's journey. The prompt is logged per journey entry so it is
     sent once, and marked answered when the outcome is recorded (in the portal or by WhatsApp).

  3. Investment reminders (run_investment_check): 7 days and 2 days before the date a client said
     they would invest (clients.expected_investment_date), the RM gets a nudge
     (messages.rm_investment_reminder). Sent after 9 AM India time, once per lead and date.

A pending follow-up is the newest dated journey entry of a lead whose outcome has not been
recorded yet (booking a new follow-up replaces the old one), on a lead that is still open. Every
send is claimed in a log table first, so a restart, a second worker or a second running copy of the
backend never sends the same message twice.

Env:
    EVOLUTION_API_URL / EVOLUTION_API_KEY / EVOLUTION_INSTANCE   same values as the AIF dashboard
    PROSPECT_REMINDERS_ENABLED        default true; false stops the background job
    PROSPECT_REMINDER_LEAD_MIN        minutes before the slot (default 30)
    PROSPECT_CLIENT_NOTIFY_ENABLED    default true; false = reminders and booking confirmations go to RMs only
"""
import logging
import os
import threading
import time
from datetime import date, datetime, timedelta, timezone
from typing import Optional

from sqlmodel import Session, text

import handlers
import messages
import whatsapp_utils
from prospect_db import (PENDING_FOLLOWUP_WHERE, SCHEMA, SLOT_STARTS, T_CLIENTS, T_JOURNEY, TERMINAL_STATUSES,
                         latest_status_expr)

logger = logging.getLogger(__name__)

IST = timezone(timedelta(hours=5, minutes=30))     # India has no daylight saving
T_NUMBERS = f"{SCHEMA}.prospect_reminder_numbers"
T_LOG = f"{SCHEMA}.prospect_reminder_log"
T_PROMPTS = f"{SCHEMA}.prospect_outcome_prompts"
T_INVEST_LOG = f"{SCHEMA}.prospect_investment_reminder_log"

SLOT_MINUTES = 30
INVESTMENT_DAYS_BEFORE = (7, 2)
INVESTMENT_FROM_HOUR = 9          # investment nudges go out at the first check after 9 AM India time
PROMPT_REPLY_HOURS = 72           # how long a "how did it go?" prompt waits for the RM's WhatsApp reply

_ensured = False
_started = False


def ensure_reminder_tables(session: Session) -> None:
    global _ensured
    if _ensured:
        return
    session.exec(text(f"""
        CREATE TABLE IF NOT EXISTS {T_NUMBERS} (
            id SERIAL PRIMARY KEY,
            user_email TEXT NOT NULL,
            phone TEXT NOT NULL,
            label TEXT,
            created_at TIMESTAMP DEFAULT NOW()
        )
    """))
    session.exec(text(f"CREATE UNIQUE INDEX IF NOT EXISTS uq_prn_user_phone ON {T_NUMBERS} (LOWER(user_email), phone)"))
    session.exec(text(f"""
        CREATE TABLE IF NOT EXISTS {T_LOG} (
            journey_id INTEGER PRIMARY KEY,
            client_id INTEGER,
            slot_at TIMESTAMP,
            recipients TEXT,
            sent_ok INTEGER DEFAULT 0,
            created_at TIMESTAMP DEFAULT NOW()
        )
    """))
    session.exec(text(f"ALTER TABLE {T_LOG} ADD COLUMN IF NOT EXISTS client_sent INTEGER DEFAULT 0"))
    session.exec(text(f"""
        CREATE TABLE IF NOT EXISTS {T_PROMPTS} (
            journey_id INTEGER PRIMARY KEY,
            client_id INTEGER,
            slot_end TIMESTAMP,
            recipients TEXT,
            sent_ok INTEGER DEFAULT 0,
            answered_entry_id INTEGER,
            created_at TIMESTAMP DEFAULT NOW()
        )
    """))
    session.exec(text(f"""
        CREATE TABLE IF NOT EXISTS {T_INVEST_LOG} (
            id SERIAL PRIMARY KEY,
            client_id INTEGER NOT NULL,
            target_date DATE NOT NULL,
            days_before INTEGER NOT NULL,
            recipients TEXT,
            sent_ok INTEGER DEFAULT 0,
            created_at TIMESTAMP DEFAULT NOW(),
            UNIQUE (client_id, target_date, days_before)
        )
    """))
    session.commit()
    _ensured = True


def enabled() -> bool:
    return (os.getenv("PROSPECT_REMINDERS_ENABLED") or "true").strip().lower() not in ("0", "false", "no", "off")


def client_notify_enabled() -> bool:
    return (os.getenv("PROSPECT_CLIENT_NOTIFY_ENABLED") or "true").strip().lower() not in ("0", "false", "no", "off")


def lead_minutes() -> int:
    try:
        return max(5, int(os.getenv("PROSPECT_REMINDER_LEAD_MIN") or 30))
    except ValueError:
        return 30


def now_ist() -> datetime:
    return datetime.now(IST).replace(tzinfo=None)


# ---------- numbers ----------

def list_numbers(session: Session, user_email: str) -> list:
    ensure_reminder_tables(session)
    rows = session.exec(text(f"SELECT id, phone, label, created_at FROM {T_NUMBERS} WHERE LOWER(user_email) = :e ORDER BY id"),
                        params={"e": (user_email or "").strip().lower()}).all()
    return [{"id": r[0], "phone": r[1], "label": r[2], "created_at": str(r[3])} for r in rows]


def add_number(session: Session, user_email: str, phone: str, label: str = None) -> str:
    ensure_reminder_tables(session)
    num = whatsapp_utils.normalize_number(phone)
    if not num or not (10 <= len(num) <= 15):
        raise ValueError("Enter a valid WhatsApp number (10 digits, or with country code)")
    session.exec(text(f"""
        INSERT INTO {T_NUMBERS} (user_email, phone, label) VALUES (:e, :p, :l)
        ON CONFLICT (LOWER(user_email), phone) DO UPDATE SET label = EXCLUDED.label
    """), params={"e": (user_email or "").strip().lower(), "p": num, "l": (label or "").strip() or None})
    session.commit()
    return num


def remove_number(session: Session, user_email: str, number_id: int) -> bool:
    ensure_reminder_tables(session)
    res = session.exec(text(f"DELETE FROM {T_NUMBERS} WHERE id = :i AND LOWER(user_email) = :e"),
                       params={"i": number_id, "e": (user_email or "").strip().lower()})
    session.commit()
    return (res.rowcount or 0) > 0


def _numbers_for(session: Session, owner_email: str, handled_by: str) -> list:
    """RM numbers for a lead: the data_users mobile of the owner and of the Handled By person, plus
    every extra number they saved under Reminders."""
    emails = {(owner_email or "").strip().lower()}
    emails |= handlers.emails_for_handler(session, handled_by, owner_email)
    emails.discard("")
    if not emails:
        return []
    numbers = []
    for e in sorted(emails):
        p = handlers.user_phone(session, e)
        if p and p not in numbers:
            numbers.append(p)
    rows = session.exec(text(f"SELECT DISTINCT phone FROM {T_NUMBERS} WHERE LOWER(user_email) = ANY(:e)"),
                        params={"e": sorted(emails)}).all()
    for r in rows:
        if r[0] and r[0] not in numbers:
            numbers.append(r[0])
    return numbers


# ---------- pending follow-ups ----------

def _pending_slots(session: Session, days: list) -> list:
    """The pending follow-up (newest dated entry without an outcome) of every open lead, when it has a
    slot on one of `days`. Carries the lead's details and current status for the messages."""
    rows = session.exec(text(f"""
        SELECT * FROM (
            SELECT DISTINCT ON (j.client_id)
                   j.id AS journey_id, j.client_id, j.message, j.follow_up_date, j.time_slot,
                   j.meeting_mode, j.meeting_city, j.meeting_state, j.meeting_venue, j.meeting_link, j.created_by,
                   c.name, c.contact, c.handled_by, c.owner_email, c.lead_type, c.lead_temperature,
                   c.category_interest, c.professional_background, c.expected_investment_date,
                   {latest_status_expr('c')} AS follow_up_status
            FROM {T_JOURNEY} j JOIN {T_CLIENTS} c ON c.id = j.client_id
            WHERE {PENDING_FOLLOWUP_WHERE}
            ORDER BY j.client_id, j.created_at DESC, j.id DESC
        ) latest
        WHERE follow_up_date = ANY(:days) AND time_slot IS NOT NULL
    """), params={"days": days}).mappings().all()
    out = []
    for r in rows:
        r = dict(r)
        if (r.get("follow_up_status") or "") in TERMINAL_STATUSES or r["time_slot"] not in SLOT_STARTS:
            continue
        h, m = map(int, r["time_slot"].split(":"))
        r["slot_at"] = datetime(r["follow_up_date"].year, r["follow_up_date"].month, r["follow_up_date"].day, h, m)
        r["slot_end"] = r["slot_at"] + timedelta(minutes=SLOT_MINUTES)
        r["meeting_mode"] = r.get("meeting_mode") or "Call"
        out.append(r)
    return out


def _days_between(start: datetime, end: datetime) -> list:
    return [start.date() + timedelta(days=i) for i in range((end.date() - start.date()).days + 1)]


def due_followups(session: Session, start: datetime, end: datetime) -> list:
    """Pending follow-ups whose slot starts in (start, end], India time."""
    return [r for r in _pending_slots(session, _days_between(start, end)) if start < r["slot_at"] <= end]


def ended_followups(session: Session, start: datetime, end: datetime) -> list:
    """Pending follow-ups whose slot ended in (start, end], India time."""
    return [r for r in _pending_slots(session, _days_between(start, end)) if start < r["slot_end"] <= end]


# ---------- 1. meeting reminders ----------

def run_check(session: Session, now: datetime = None) -> dict:
    """Send reminders for follow-ups starting within the next lead_minutes(). Safe to call repeatedly."""
    ensure_reminder_tables(session)
    now = now or now_ist()
    end = now + timedelta(minutes=lead_minutes())
    sent = client_sent = skipped = 0
    details = []
    for r in due_followups(session, now, end):
        claimed = session.exec(text(f"""
            INSERT INTO {T_LOG} (journey_id, client_id, slot_at) VALUES (:j, :c, :s)
            ON CONFLICT (journey_id) DO NOTHING RETURNING journey_id
        """), params={"j": r["journey_id"], "c": r["client_id"], "s": r["slot_at"]}).first()
        session.commit()
        if not claimed:
            skipped += 1          # already reminded
            continue
        # RM briefing
        numbers = _numbers_for(session, r.get("owner_email"), r.get("handled_by"))
        rm_msg = messages.rm_meeting_reminder(r, r["slot_at"], today=now.date())
        ok = sum(1 for n in numbers if whatsapp_utils.send_whatsapp_text(n, rm_msg))
        # Client reminder
        c_ok = 0
        if client_notify_enabled() and whatsapp_utils.normalize_number(r.get("contact")):
            rm = handlers.contact_for(session, r.get("handled_by"), r.get("owner_email"), r.get("created_by"))
            c_msg = messages.client_meeting_reminder(
                client_name=r.get("name"), rm_name=rm["name"], meeting_date=r["slot_at"].date(), time_slot=r["time_slot"],
                mode=r["meeting_mode"], venue=r.get("meeting_venue"), city=r.get("meeting_city"), state=r.get("meeting_state"),
                today=now.date(), link=r.get("meeting_link"))
            c_ok = 1 if whatsapp_utils.send_whatsapp_text(r["contact"], c_msg) else 0
        session.exec(text(f"UPDATE {T_LOG} SET recipients = :rc, sent_ok = :ok, client_sent = :cs WHERE journey_id = :j"),
                     params={"rc": ",".join(numbers), "ok": ok, "cs": c_ok, "j": r["journey_id"]})
        session.commit()
        sent += ok
        client_sent += c_ok
        details.append({"lead": r["name"], "slot": str(r["slot_at"]), "mode": r["meeting_mode"],
                        "rm_numbers": len(numbers), "rm_sent": ok, "client_sent": c_ok})
        if not numbers:
            logger.info("Reminder for lead %s at %s: no RM number for %s / %s",
                        r["client_id"], r["slot_at"], r.get("owner_email"), r.get("handled_by"))
    if details:
        logger.info("Meeting reminders %s..%s: %s", now, end, details)
    return {"window_start": str(now), "window_end": str(end), "messages_sent": sent, "client_messages_sent": client_sent,
            "already_reminded": skipped, "followups": details}


# ---------- 2. "meeting over, how did it go?" ----------

def run_outcome_prompts(session: Session, now: datetime = None, lookback_minutes: int = 35) -> dict:
    """Ask the RM about every booked slot that ended since the last check (and has no outcome yet)."""
    ensure_reminder_tables(session)
    now = now or now_ist()
    start = now - timedelta(minutes=lookback_minutes)
    sent = skipped = 0
    details = []
    for r in ended_followups(session, start, now):
        claimed = session.exec(text(f"""
            INSERT INTO {T_PROMPTS} (journey_id, client_id, slot_end) VALUES (:j, :c, :e)
            ON CONFLICT (journey_id) DO NOTHING RETURNING journey_id
        """), params={"j": r["journey_id"], "c": r["client_id"], "e": r["slot_end"]}).first()
        session.commit()
        if not claimed:
            skipped += 1
            continue
        numbers = _numbers_for(session, r.get("owner_email"), r.get("handled_by"))
        msg = messages.rm_meeting_over(r, r["slot_at"], today=now.date())
        ok = sum(1 for n in numbers if whatsapp_utils.send_whatsapp_text(n, msg))
        session.exec(text(f"UPDATE {T_PROMPTS} SET recipients = :rc, sent_ok = :ok WHERE journey_id = :j"),
                     params={"rc": ",".join(numbers), "ok": ok, "j": r["journey_id"]})
        session.commit()
        sent += ok
        details.append({"lead": r["name"], "slot": str(r["slot_at"]), "rm_numbers": len(numbers), "sent": ok})
    if details:
        logger.info("Meeting-over prompts %s..%s: %s", start, now, details)
    return {"window_start": str(start), "window_end": str(now), "messages_sent": sent, "already_prompted": skipped, "prompts": details}


def open_prompts_for(session: Session, number: str) -> list:
    """Unanswered meeting-over prompts sent to this number in the last PROMPT_REPLY_HOURS, newest first,
    with the lead they are about."""
    ensure_reminder_tables(session)
    n = whatsapp_utils.normalize_number(number)
    if not n:
        return []
    rows = session.exec(text(f"""
        SELECT p.journey_id, p.client_id, p.created_at, j.follow_up_date, j.time_slot, j.meeting_mode,
               c.name, c.contact, c.handled_by, c.owner_email, {latest_status_expr('c')} AS current_status
        FROM {T_PROMPTS} p
        JOIN {T_CLIENTS} c ON c.id = p.client_id
        JOIN {T_JOURNEY} j ON j.id = p.journey_id
        WHERE p.answered_entry_id IS NULL AND p.created_at > NOW() - make_interval(hours => :h)
          AND (',' || COALESCE(p.recipients, '') || ',') LIKE '%,' || :n || ',%'
          AND NOT EXISTS (SELECT 1 FROM {T_JOURNEY} o WHERE o.outcome_for = p.journey_id)
        ORDER BY p.created_at DESC LIMIT 10
    """), params={"h": PROMPT_REPLY_HOURS, "n": n}).mappings().all()
    return [dict(r) for r in rows]


def mark_outcome_answered(session: Session, journey_id: int, entry_id: int) -> None:
    """Called when an outcome is recorded for a meeting (portal or WhatsApp); no commit here."""
    ensure_reminder_tables(session)
    session.exec(text(f"UPDATE {T_PROMPTS} SET answered_entry_id = :e WHERE journey_id = :j AND answered_entry_id IS NULL"),
                 params={"e": entry_id, "j": journey_id})


# ---------- 3. expected-investment nudges ----------

def investment_due(session: Session, today: date) -> list:
    targets = [today + timedelta(days=n) for n in INVESTMENT_DAYS_BEFORE]
    rows = session.exec(text(f"""
        SELECT c.id AS client_id, c.name, c.contact, c.handled_by, c.owner_email, c.lead_type, c.lead_temperature,
               c.category_interest, c.professional_background, c.expected_investment_date,
               {latest_status_expr('c')} AS follow_up_status,
               (SELECT j.message FROM {T_JOURNEY} j WHERE j.client_id = c.id ORDER BY j.created_at DESC, j.id DESC LIMIT 1) AS message
        FROM {T_CLIENTS} c WHERE c.expected_investment_date = ANY(:dates)
    """), params={"dates": targets}).mappings().all()
    return [dict(r) for r in rows if (r.get("follow_up_status") or "") not in TERMINAL_STATUSES]


def run_investment_check(session: Session, now: datetime = None) -> dict:
    """Nudge the RM 7 and 2 days before each expected investment date; once per lead and date."""
    ensure_reminder_tables(session)
    now = now or now_ist()
    today = now.date()
    sent = skipped = 0
    details = []
    for r in investment_due(session, today):
        days_before = (r["expected_investment_date"] - today).days
        claimed = session.exec(text(f"""
            INSERT INTO {T_INVEST_LOG} (client_id, target_date, days_before) VALUES (:c, :t, :d)
            ON CONFLICT (client_id, target_date, days_before) DO NOTHING RETURNING id
        """), params={"c": r["client_id"], "t": r["expected_investment_date"], "d": days_before}).first()
        session.commit()
        if not claimed:
            skipped += 1
            continue
        numbers = _numbers_for(session, r.get("owner_email"), r.get("handled_by"))
        msg = messages.rm_investment_reminder(r, days_before)
        ok = sum(1 for n in numbers if whatsapp_utils.send_whatsapp_text(n, msg))
        session.exec(text(f"UPDATE {T_INVEST_LOG} SET recipients = :rc, sent_ok = :ok WHERE id = :id"),
                     params={"rc": ",".join(numbers), "ok": ok, "id": claimed[0]})
        session.commit()
        sent += ok
        details.append({"lead": r["name"], "expected": str(r["expected_investment_date"]), "days_before": days_before,
                        "rm_numbers": len(numbers), "sent": ok})
    if details:
        logger.info("Investment reminders for %s: %s", today, details)
    return {"date": str(today), "messages_sent": sent, "already_sent": skipped, "leads": details}


def run_all(session: Session, now: Optional[datetime] = None) -> dict:
    """Everything one scheduler tick does; also what the admin "run now" button calls."""
    now = now or now_ist()
    out = {"meetings": run_check(session, now), "outcome_prompts": run_outcome_prompts(session, now)}
    if now.hour >= INVESTMENT_FROM_HOUR:
        out["investments"] = run_investment_check(session, now)
    try:
        import daily_plan   # imported here: daily_plan builds on this module
        out["daily_plans"] = daily_plan.run_daily_plans(session, now)
    except Exception:
        logger.exception("Daily plans failed")
    return out


# ---------- background job ----------

def _seconds_to_next_run(now: datetime) -> float:
    """Next :00 or :30 India time, plus a few seconds."""
    nxt = now.replace(second=5, microsecond=0)
    nxt = nxt.replace(minute=30) if now.minute < 30 else (nxt.replace(minute=0) + timedelta(hours=1))
    if nxt <= now:
        nxt += timedelta(minutes=30)
    return (nxt - now).total_seconds()


def _loop(engine) -> None:
    while True:
        time.sleep(_seconds_to_next_run(now_ist()))
        if not enabled():
            continue
        try:
            with Session(engine) as session:
                run_all(session)
        except Exception:
            logger.exception("Reminder check failed")


def start_scheduler(engine) -> None:
    global _started
    if _started or engine is None:
        return
    if not enabled():
        logger.info("Meeting reminders disabled (PROSPECT_REMINDERS_ENABLED)")
        return
    _started = True
    threading.Thread(target=_loop, args=(engine,), daemon=True, name="meeting-reminders").start()
    logger.info("Reminders: every 30 minutes; meetings %s min ahead, meeting-over prompts, investment nudges from %s:00 (client messages %s)",
                lead_minutes(), INVESTMENT_FROM_HOUR, "on" if client_notify_enabled() else "off")
