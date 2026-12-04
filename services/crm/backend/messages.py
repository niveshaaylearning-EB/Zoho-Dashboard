"""Every WhatsApp message the CRM sends, in one place.

(The welcome letter sent on Confirm lives in onboarding.py next to the documents mail it precedes.)

Two audiences, two voices:
  * the client / prospect gets a short, courteous note from "Team Niveshaay" (no internal
    details: no status, no temperature, no notes);
  * the RM gets a compact briefing with everything they need before the call or meeting.

Meeting modes: Call (a phone call), Online (video call), In-Person (physical meeting with a
venue / city).
"""
import re
from datetime import date, datetime
from typing import Optional

from prospect_db import slot_label, slot_start_label


BRAND = "Niveshaay CRM"


def _fmt_date(d: date) -> str:
    return d.strftime("%A, %d %B %Y")


def _when_phrase(d: date, today: Optional[date] = None) -> str:
    today = today or date.today()
    if d == today:
        return "today"
    if (d - today).days == 1:
        return "tomorrow"
    return f"on {_fmt_date(d)}"


def _place(mode: str, venue: Optional[str], city: Optional[str], state: Optional[str]) -> str:
    where = ", ".join(p for p in [(venue or "").strip(), (city or "").strip()] if p)
    if mode == "In-Person":
        return f"in person at {where}" if where else "in person"
    if mode == "Online":
        return "online (video call)"
    return "over a phone call"


def _rm_place(mode: str, venue: Optional[str], city: Optional[str], state: Optional[str]) -> str:
    if mode == "In-Person":
        where = ", ".join(p for p in [(venue or "").strip(), (city or "").strip(), (state or "").strip()] if p)
        return f"In person — {where}" if where else "In person"
    return "Online (video call)" if mode == "Online" else "Phone call"


# ----------------------------------------------------------------------------- to the client
def client_schedule_confirmation(*, client_name: str, rm_name: str, rm_phone: Optional[str], meeting_date: date,
                                 time_slot: str, mode: str, venue: Optional[str] = None,
                                 city: Optional[str] = None, state: Optional[str] = None,
                                 link: Optional[str] = None) -> str:
    """Sent the moment the RM books the follow-up."""
    lines = [
        f"Dear {client_name or 'Sir/Madam'},",
        "",
        f"As discussed, your meeting with {rm_name} from Niveshaay has been scheduled for "
        f"{_fmt_date(meeting_date)} at {slot_start_label(time_slot)}, {_place(mode, venue, city, state)}.",
        "",
    ]
    if mode == "Online" and (link or "").strip():
        lines += [f"Join the meeting here: {link.strip()}", ""]
    lines.append("You will also receive a reminder 30 minutes before the meeting.")
    if rm_phone:
        lines.append(f"If you need to reschedule, please reply to this message or call {rm_name} on +{rm_phone}.")
    else:
        lines.append("If you need to reschedule, please reply to this message.")
    lines += ["", "Warm regards,", "Team Niveshaay"]
    return "\n".join(lines)


def client_meeting_reminder(*, client_name: str, rm_name: str, meeting_date: date, time_slot: str, mode: str,
                            venue: Optional[str] = None, city: Optional[str] = None, state: Optional[str] = None,
                            today: Optional[date] = None, link: Optional[str] = None) -> str:
    """Sent 30 minutes before the slot."""
    when = _when_phrase(meeting_date, today)
    lines = [
        f"Dear {client_name or 'Sir/Madam'},",
        "",
        f"A gentle reminder: your meeting with {rm_name} from Niveshaay is in 30 minutes, "
        f"at {slot_start_label(time_slot)} {when}, {_place(mode, venue, city, state)}.",
        "",
    ]
    if mode == "In-Person":
        lines.append(f"{rm_name} will be waiting for you at the venue. We look forward to meeting you.")
    elif mode == "Online" and (link or "").strip():
        lines += [f"Join the meeting here: {link.strip()}", "", "We look forward to speaking with you."]
    elif mode == "Online":
        lines.append(f"{rm_name} will share the meeting link shortly. We look forward to speaking with you.")
    else:
        lines.append(f"{rm_name} will call you at the scheduled time. We look forward to speaking with you.")
    lines += ["", "Warm regards,", "Team Niveshaay"]
    return "\n".join(lines)


# ----------------------------------------------------------------------------- to the RM
def rm_meeting_reminder(row: dict, slot_at: datetime, today: Optional[date] = None) -> str:
    """Briefing 30 minutes before the slot. `row` carries the lead and the journey entry."""
    mode = row.get("meeting_mode") or "Call"
    when = _when_phrase(slot_at.date(), today)
    tags = [t for t in (row.get("lead_temperature"), row.get("lead_type"), row.get("category_interest")) if t]
    lead = row.get("name") or "—"
    if tags:
        lead += f" ({' · '.join(tags)})"
    lines = [
        "⏰ *Meeting in 30 minutes*",
        "",
        f"*Lead:* {lead}",
        f"*Phone:* {row.get('contact') or '—'}",
        f"*Mode:* {_rm_place(mode, row.get('meeting_venue'), row.get('meeting_city'), row.get('meeting_state'))}",
        f"*Time:* {slot_label(row['time_slot'])} {when}",
    ]
    if mode == "Online" and row.get("meeting_link"):
        lines.append(f"*Link:* {row['meeting_link']}")
    if row.get("follow_up_status"):
        lines.append(f"*Status:* {row['follow_up_status']}")
    if row.get("professional_background"):
        bg = str(row["professional_background"]).strip()
        lines.append(f"*Background:* {bg[:200]}{'…' if len(bg) > 200 else ''}")
    if row.get("message"):
        note = str(row["message"]).strip()
        lines.append(f"*Last note:* {note[:300]}{'…' if len(note) > 300 else ''}")
    if row.get("handled_by"):
        lines.append(f"*Handled by:* {row['handled_by']}")
    lines += ["", f"— {BRAND}"]
    return "\n".join(lines)


def _short_date(d: date, today: Optional[date] = None) -> str:
    """'15 Jan 2027 (in 45 days)'."""
    today = today or date.today()
    n = (d - today).days
    rel = "today" if n == 0 else "tomorrow" if n == 1 else f"in {n} days" if n > 1 else f"{-n} days ago"
    return f"{d.strftime('%d %b %Y')} ({rel})"


def rm_meeting_over(row: dict, slot_at: datetime, today: Optional[date] = None) -> str:
    """Sent to the RM once a booked slot has ended: a short checklist of what to reply."""
    mode = row.get("meeting_mode") or "Call"
    when = _when_phrase(slot_at.date(), today)
    tags = " · ".join(t for t in (row.get("lead_type"), row.get("category_interest")) if t)
    head = f"{_rm_place(mode, row.get('meeting_venue'), row.get('meeting_city'), row.get('meeting_state'))} · {slot_label(row['time_slot'])} {when}"
    lines = [
        f"✅ *Meeting over: {row.get('name') or '—'}*",
        head + (f" · {tags}" if tags else ""),
        "",
        "How did it go? Reply in one message with:",
        "• *Outcome* – interested / call back / not reachable / not interested",
        "• *Temperature now* – hot / warm / cold",
        "• *Expected investment* – by when (15 Jan, mid Feb, in 2 weeks…)",
        "• *Notes* – anything useful for the next meeting",
        "",
        "_Example: Interested, warm, will invest by 15 Jan. Wants the Cat III deck and a call with the fund manager._",
        "",
        f"— {BRAND}",
    ]
    return "\n".join(lines)


def outcome_recorded(lead_name: str, status: str, temperature: Optional[str], expected: Optional[date], note: str,
                     status_guessed: bool, duplicate: bool = False, previous_temperature: Optional[str] = None,
                     today: Optional[date] = None) -> str:
    """Reply to the RM after their WhatsApp answer was written to the lead's journey."""
    if duplicate:
        return (f"📝 *Added as a note on {lead_name}*\n\nAn outcome was already recorded for that meeting in {BRAND}, "
                f"so your message was saved as a note on the lead instead.\n\n— {BRAND}")
    bits = [f"*Outcome:* {status}" + (" _(unchanged: reply interested / call back / not reachable / not interested to set it)_" if status_guessed else "")]
    if temperature:
        was = f" (was {previous_temperature})" if previous_temperature and previous_temperature != temperature else ""
        bits.append(f"*Temperature now:* {temperature}{was}")
    if expected:
        bits.append(f"*Expected investment:* {_short_date(expected, today)}")
    note = (note or "").strip()
    bits.append(f"*Notes for next time:* {note[:240]}{'…' if len(note) > 240 else ''}" if note else "*Notes for next time:* —")
    if status == "Not Interested":
        tail = f"The lead is now marked not interested; it can be revived from {BRAND} any time."
    elif expected:
        tail = f"Next: book the follow-up in {BRAND}. I will nudge you 7 days and 2 days before {expected.strftime('%d %b')}."
    else:
        tail = f"Next: book the follow-up in {BRAND}."
    return f"📝 *Recorded on {lead_name}'s journey*\n\n" + "\n".join(bits) + f"\n\n{tail}\n\n— {BRAND}"


def daily_plan_caption(plan: dict, today: date) -> str:
    """The text that goes with the morning PDF: today's list at a glance and the counts."""
    todays, overdue, invest = plan.get("today", []), plan.get("overdue", []), plan.get("investments", [])
    mode_word = {"Call": "phone call", "Online": "online", "In-Person": "in person"}
    first = (plan.get("name") or "").split(" ")[0]
    lines = [f"📋 *Your plan for {today.strftime('%a, %d %b')}*" + (f" · {first}" if first else ""), ""]
    if todays:
        lines.append(f"*Today ({len(todays)})*")
        for r in todays[:8]:
            when = slot_start_label(r["time_slot"]) if r.get("time_slot") else "Any time"
            mode = r.get("meeting_mode") or "Call"
            place = f", {r['meeting_city']}" if mode == "In-Person" and r.get("meeting_city") else ""
            lines.append(f"{when} · {r.get('name') or '—'} · {mode_word.get(mode, mode)}{place}")
        if len(todays) > 8:
            lines.append(f"… and {len(todays) - 8} more in the PDF")
    else:
        lines.append("Nothing scheduled for today.")
    bits = []
    if overdue:
        bits.append(f"{len(overdue)} overdue")
    if invest:
        bits.append(f"{len(invest)} investment{'' if len(invest) == 1 else 's'} due this week")
    if bits:
        lines += ["", " · ".join(bits)]
    lines += ["", "Full details in the PDF. After each meeting, reply to the CRM's message with how it went.", "", f"— {BRAND}"]
    return "\n".join(lines)


def rm_investment_reminder(row: dict, days_before: int) -> str:
    """To the RM 7 and 2 days before the date the client said they would invest."""
    tags = [t for t in (row.get("lead_temperature"), row.get("lead_type"), row.get("category_interest")) if t]
    lead = row.get("name") or "—"
    if tags:
        lead += f" ({' · '.join(tags)})"
    target = row.get("expected_investment_date")
    when = "tomorrow" if days_before == 1 else f"in {days_before} days"
    lines = [
        f"💰 *Expected investment {when}*",
        "",
        f"*Lead:* {lead}",
        f"*Phone:* {row.get('contact') or '—'}",
        f"*Expected by:* {_fmt_date(target) if isinstance(target, date) else target or '—'}",
    ]
    if row.get("follow_up_status"):
        lines.append(f"*Status:* {row['follow_up_status']}")
    if row.get("message"):
        note = str(row["message"]).strip()
        lines.append(f"*Last note:* {note[:300]}{'…' if len(note) > 300 else ''}")
    if row.get("handled_by"):
        lines.append(f"*Handled by:* {row['handled_by']}")
    lines += ["", "A good moment to check in and help them complete it.", "", f"— {BRAND}"]
    return "\n".join(lines)


def rm_test_reminder(lead_minutes: int) -> str:
    return ("✅ *Test reminder*\n\nThis number will get a WhatsApp reminder "
            f"{lead_minutes} minutes before each of your follow-ups and meetings.\n\n— {BRAND}")


# ----------------------------------------------------------------------------- WhatsApp lead intake
INTAKE_TEMPLATE = (
    "LEAD\n"
    "Name: <client name>\n"
    "Phone: <10-digit number>\n"
    "Category: 2 / 3 / Both\n"
    "Type: Small HNI / Ultra HNI / Family Office / Affluent\n"
    "Temp: Hot / Warm / Cold\n"
    "City: <city>\n"
    "Background: <business / job, company>\n"
    "Notes: <what was discussed in the meeting>"
)
INTAKE_FREE_EXAMPLE = ("Rahul Shah 9876543210, interested in cat 3, small HNI, hot, Surat, runs a textile export business. "
                       "Met at the Surat event, wants the Cat III deck.")
INTAKE_REQUIRED_NOTE = ("No fixed format needed: write it the way you would tell a colleague, with the name and the 10-digit "
                        "mobile number anywhere in the message. The CRM picks out the category, type, temperature, city and "
                        "background itself; whatever is left becomes the notes. If it cannot work out the name it asks you.")


def _squash(v) -> str:
    return re.sub(r"[^a-z]", "", str(v or "").lower())


def intake_success(lead: dict, created: bool, typed_name: Optional[str] = None) -> str:
    bits = [f"*Name:* {lead.get('name')}", f"*Phone:* {lead.get('contact')}"]
    for label, key in (("Category", "category_interest"), ("Type", "lead_type"), ("Temp", "lead_temperature"),
                       ("City", "city"), ("Background", "professional_background"), ("Notes", "notes")):
        if lead.get(key):
            bits.append(f"*{label}:* {str(lead[key])[:160]}")
    if created:
        head = f"✅ *Lead added to {BRAND}* under your name"
        tail = f"Open {BRAND} to schedule the follow-up."
    else:
        who = f" (handled by {lead['handled_by']})" if lead.get("handled_by") else ""
        head = (f"📝 *Note added to the existing lead*\n\nThis number is already in {BRAND} as *{lead.get('name')}*{who}, "
                f"so your message was attached to that lead instead of creating a duplicate.")
        bits = bits[1:]
        tail = f"Open {BRAND} to schedule the follow-up."
        if typed_name and _squash(typed_name) != _squash(lead.get("name")):
            tail = (f"You wrote *{typed_name}*. If this number belongs to a different person, open {BRAND} and correct "
                    f"the lead's name; otherwise schedule the follow-up there.")
    return head + "\n\n" + "\n".join(bits) + f"\n\n{tail}\n\n— {BRAND}"


def intake_need_name(phone: str) -> str:
    return (f"Got the number {phone}. What is the client's name? Reply with just the name and I will add the lead "
            f"(or reply *cancel*).\n\n— {BRAND}")


def intake_error(reason: str) -> str:
    return (f"❌ *Could not add the lead:* {reason}\n\nJust send the name and the mobile number together, e.g.\n"
            f"{INTAKE_FREE_EXAMPLE}\n\nOr use the template:\n\n{INTAKE_TEMPLATE}\n\n— {BRAND}")


def intake_exists(lead: dict) -> str:
    return (f"ℹ️ A lead with phone {lead.get('contact')} already exists in {BRAND} ({lead.get('name')}, "
            f"handled by {lead.get('handled_by') or '—'}). Open the CRM to add a follow-up.\n\n— {BRAND}")
