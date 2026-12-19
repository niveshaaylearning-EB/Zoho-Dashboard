"""Each RM's day on WhatsApp at 9 AM India time: a short message plus a PDF of today's follow-ups.

For every relationship manager who has a pending follow-up today (a booked phone call, online or
in-person meeting, or a date-only call-back) or follow-ups that are overdue, the first scheduler check
at or after 9 AM sends, to the numbers that get their meeting reminders:

  * a caption with today's list (time, lead, mode) and the counts;
  * a PDF (render_pdf): today's follow-ups as cards sorted by time, with mode, venue or link, phone,
    type / baskets / temperature / status and the last note; then the overdue follow-ups; then the
    investment dates expected in the next 7 days.

Sent once per RM per day (prospect_daily_plan_log). Admins can send themselves their own plan at any
time from the API (POST /api/reminders/daily-plan/test) to see what it looks like.
"""
import logging
import re
from datetime import date, datetime, timedelta
from typing import Optional

from fpdf import FPDF
from sqlmodel import Session, text

import handlers
import messages
import whatsapp_utils
from exports import fmt_phone, slot_12h
from prospect_db import PENDING_FOLLOWUP_WHERE, SCHEMA, T_CLIENTS, T_JOURNEY, TERMINAL_STATUSES, latest_status_expr
from reminders import T_NUMBERS, ensure_reminder_tables, now_ist

logger = logging.getLogger(__name__)

T_PLAN_LOG = f"{SCHEMA}.prospect_daily_plan_log"
SEND_FROM_HOUR, SEND_UNTIL_HOUR = 9, 14      # the first check at or after 9 AM sends; nothing after 2 PM
OVERDUE_LIMIT = 15
INVEST_DAYS = 7
MODE_LABEL = {"Call": "Phone call", "Online": "Online", "In-Person": "In person"}
MODE_SHORT = {"Call": "phone call", "Online": "online", "In-Person": "in person"}
STATUS_LABEL = {"Subscribed": "Confirmed"}

# Colours (RGB), matching the CRM's palette.
INDIGO, INDIGO_SOFT = (79, 70, 229), (238, 242, 255)
TEXT, TEXT2, MUTED = (15, 23, 42), (51, 65, 85), (100, 116, 139)
LIGHT, BORDER, WHITE = (248, 250, 252), (226, 232, 240), (255, 255, 255)
AMBER, AMBER_SOFT = (180, 83, 9), (255, 251, 235)
EMERALD = (5, 150, 105)
MODE_COLOR = {"Call": (99, 102, 241), "Online": (14, 165, 233), "In-Person": (16, 185, 129)}

_ensured = False


def ensure_plan_table(session: Session) -> None:
    global _ensured
    if _ensured:
        return
    session.exec(text(f"""
        CREATE TABLE IF NOT EXISTS {T_PLAN_LOG} (
            id SERIAL PRIMARY KEY,
            user_email TEXT NOT NULL,
            plan_date DATE NOT NULL,
            recipients TEXT,
            sent_ok INTEGER DEFAULT 0,
            followups INTEGER DEFAULT 0,
            overdue INTEGER DEFAULT 0,
            created_at TIMESTAMP DEFAULT NOW(),
            UNIQUE (user_email, plan_date)
        )
    """))
    session.commit()
    _ensured = True


# ----------------------------------------------------------------------------- what each RM has on
def _pending(session: Session, today: date) -> list:
    """Every open lead's pending follow-up dated today or earlier, with the lead's details; also a closed
    lead's follow-up when it was asked for at closing (Confirm / Not interested with a follow-up date)."""
    rows = session.exec(text(f"""
        SELECT * FROM (
            SELECT DISTINCT ON (j.client_id)
                   j.id AS journey_id, j.client_id, j.follow_up_date, j.time_slot, j.meeting_mode, j.meeting_city,
                   j.meeting_state, j.meeting_venue, j.meeting_link, j.message AS booking_note, j.entry_kind AS pending_kind,
                   c.name, c.contact, c.handled_by, c.owner_email, c.lead_type, c.lead_temperature, c.category_interest,
                   c.professional_background, c.expected_investment_date,
                   {latest_status_expr('c')} AS status,
                   (SELECT j2.message FROM {T_JOURNEY} j2 WHERE j2.client_id = c.id ORDER BY j2.created_at DESC, j2.id DESC LIMIT 1) AS last_note
            FROM {T_JOURNEY} j JOIN {T_CLIENTS} c ON c.id = j.client_id
            WHERE {PENDING_FOLLOWUP_WHERE}
            ORDER BY j.client_id, j.created_at DESC, j.id DESC
        ) p
        WHERE follow_up_date <= :today
        ORDER BY follow_up_date, time_slot NULLS LAST, name
    """), params={"today": today}).mappings().all()
    return [dict(r) for r in rows if (r.get("status") or "") not in TERMINAL_STATUSES or r.get("pending_kind") == "close"]


def _investments(session: Session, today: date) -> list:
    rows = session.exec(text(f"""
        SELECT c.id AS client_id, c.name, c.contact, c.handled_by, c.owner_email, c.lead_type, c.lead_temperature,
               c.category_interest, c.expected_investment_date, {latest_status_expr('c')} AS status
        FROM {T_CLIENTS} c
        WHERE c.expected_investment_date BETWEEN :d0 AND :d1
        ORDER BY c.expected_investment_date, c.name
    """), params={"d0": today, "d1": today + timedelta(days=INVEST_DAYS)}).mappings().all()
    return [dict(r) for r in rows if (r.get("status") or "") not in TERMINAL_STATUSES]


def _numbers_for_email(session: Session, email: str) -> list:
    numbers = []
    p = handlers.user_phone(session, email)
    if p:
        numbers.append(p)
    for (phone,) in session.exec(text(f"SELECT DISTINCT phone FROM {T_NUMBERS} WHERE LOWER(user_email) = :e"), params={"e": email}).all():
        if phone and phone not in numbers:
            numbers.append(phone)
    return numbers


def plans_for(session: Session, today: date) -> dict:
    """{email: plan} for every RM with something pending; a plan is {name, numbers, today, overdue, investments}."""
    ensure_reminder_tables(session)
    users = handlers.directory(session)
    plans: dict = {}

    def plan_of(handled_by, owner_email):
        u = handlers.resolve(session, handled_by, owner_email, users)
        if u:
            email, name = u["email"], u["canonical"]
        else:
            email = (owner_email or "").strip().lower()
            if not email:
                return None
            name = handlers.contact_for(session, handled_by, owner_email)["name"]
        if email not in plans:
            plans[email] = {"email": email, "name": name, "numbers": _numbers_for_email(session, email), "today": [], "overdue": [], "investments": []}
        return plans[email]

    for r in _pending(session, today):
        p = plan_of(r.get("handled_by"), r.get("owner_email"))
        if p is not None:
            (p["today"] if r["follow_up_date"] == today else p["overdue"]).append(r)
    for r in _investments(session, today):
        p = plan_of(r.get("handled_by"), r.get("owner_email"))
        if p is not None:
            p["investments"].append(r)
    for p in plans.values():
        p["today"].sort(key=lambda r: (r.get("time_slot") is None, r.get("time_slot") or "", r["name"]))
        p["overdue"].sort(key=lambda r: (r["follow_up_date"], r.get("time_slot") or ""))
    return plans


def plan_for(session: Session, email: str, today: date) -> dict:
    email = (email or "").strip().lower()
    plan = plans_for(session, today).get(email)
    if plan:
        return plan
    return {"email": email, "name": handlers.contact_for(session, None, email)["name"], "numbers": _numbers_for_email(session, email),
            "today": [], "overdue": [], "investments": []}


# ----------------------------------------------------------------------------- the PDF
def _clean(v) -> str:
    """Core PDF fonts cover Latin-1 only: swap the few common characters outside it."""
    s = str(v if v is not None else "")
    for a, b in (("–", "-"), ("—", "-"), ("‘", "'"), ("’", "'"), ("“", '"'), ("”", '"'),
                 ("₹", "Rs "), ("…", "..."), ("→", "->")):
        s = s.replace(a, b)
    return s.encode("latin-1", "replace").decode("latin-1")


def _note(v) -> str:
    return re.sub(r"\s+", " ", re.sub(r"^\[WhatsApp\]\s*", "", str(v or ""))).strip()


def _days(d: date, today: date) -> str:
    n = (d - today).days
    return "today" if n == 0 else "tomorrow" if n == 1 else f"in {n} days" if n > 0 else "yesterday" if n == -1 else f"{-n} days ago"


def _tags(r: dict) -> str:
    return " · ".join(x for x in (r.get("lead_type"), r.get("category_interest"),
                                  r.get("lead_temperature"), STATUS_LABEL.get(r.get("status"), r.get("status"))) if x)


def _where(r: dict) -> str:
    mode = r.get("meeting_mode") or "Call"
    if mode == "In-Person":
        place = ", ".join(x for x in (r.get("meeting_venue"), r.get("meeting_city"), r.get("meeting_state")) if x)
        return f"At {place}" if place else ""
    if mode == "Online":
        return f"Join: {r['meeting_link']}" if r.get("meeting_link") else "Online (video call)"
    return ""


class PlanPDF(FPDF):
    def __init__(self, rm_name: str, today: date, generated: datetime):
        super().__init__(orientation="P", unit="mm", format="A4")
        self.rm_name, self.today, self.generated = rm_name, today, generated
        self.set_margins(14, 14, 14)
        self.set_auto_page_break(True, margin=18)
        self.alias_nb_pages()

    @property
    def width(self) -> float:
        return self.w - self.l_margin - self.r_margin

    def header(self):
        if self.page_no() == 1:
            self.set_fill_color(*INDIGO)
            self.rect(0, 0, self.w, 30, "F")
            self.set_text_color(*WHITE)
            self.set_xy(self.l_margin, 7)
            self.set_font("Helvetica", "B", 9)
            self.cell(0, 5, "NIVESHAAY CRM", new_x="LMARGIN", new_y="NEXT")
            self.set_font("Helvetica", "B", 18)
            self.cell(0, 9, f"Your plan for {self.today.strftime('%A, %d %B %Y')}", new_x="LMARGIN", new_y="NEXT")
            self.set_font("Helvetica", "", 10)
            self.cell(0, 5, _clean(self.rm_name), new_x="LMARGIN", new_y="NEXT")
            self.set_y(36)
        else:
            self.set_fill_color(*INDIGO)
            self.rect(0, 0, self.w, 10, "F")
            self.set_text_color(*WHITE)
            self.set_xy(self.l_margin, 2.5)
            self.set_font("Helvetica", "B", 9)
            self.cell(0, 5, f"Niveshaay CRM  ·  {self.today.strftime('%A, %d %B %Y')}  ·  {_clean(self.rm_name)}", new_x="LMARGIN", new_y="NEXT")
            self.set_y(16)

    def footer(self):
        self.set_y(-12)
        self.set_font("Helvetica", "", 8)
        self.set_text_color(*MUTED)
        self.cell(0, 5, f"Generated {self.generated.strftime('%d %b %Y, %I:%M %p').lstrip('0')}  ·  "
                        f"After each meeting, reply to the CRM's WhatsApp message with how it went  ·  Page {self.page_no()}/{{nb}}", align="C")

    # ---- building blocks
    def summary(self, tiles: list) -> None:
        gap, h = 4, 17
        w = (self.width - gap * (len(tiles) - 1)) / len(tiles)
        x, y = self.l_margin, self.get_y()
        for value, label in tiles:
            self.set_fill_color(*LIGHT)
            self.set_draw_color(*BORDER)
            self.rect(x, y, w, h, "FD")
            self.set_xy(x + 4, y + 2.5)
            self.set_font("Helvetica", "B", 15)
            self.set_text_color(*TEXT)
            self.cell(w - 8, 7, str(value))
            self.set_xy(x + 4, y + 10)
            self.set_font("Helvetica", "", 8)
            self.set_text_color(*MUTED)
            self.cell(w - 8, 4, _clean(label))
            x += w + gap
        self.set_y(y + h + 7)

    def section(self, title: str, note: str = "") -> None:
        if self.get_y() + 20 > self.page_break_trigger:
            self.add_page()
        self.set_font("Helvetica", "B", 12.5)
        self.set_text_color(*INDIGO)
        self.cell(self.width * 0.6, 7, _clean(title))
        if note:
            self.set_font("Helvetica", "", 9)
            self.set_text_color(*MUTED)
            self.cell(self.width * 0.4, 7, _clean(note), align="R")
        self.ln(7)
        self.set_draw_color(*BORDER)
        self.line(self.l_margin, self.get_y(), self.l_margin + self.width, self.get_y())
        self.ln(2)

    def empty(self, text_: str) -> None:
        self.set_font("Helvetica", "I", 9.5)
        self.set_text_color(*MUTED)
        self.cell(0, 8, _clean(text_), new_x="LMARGIN", new_y="NEXT")
        self.ln(2)

    def _lines(self, width: float, size: float, text_: str, max_lines: int) -> list:
        self.set_font("Helvetica", "", size)
        lines = self.multi_cell(width, 4.5, _clean(text_), dry_run=True, output="LINES")
        if len(lines) > max_lines:
            lines = lines[:max_lines]
            lines[-1] = lines[-1].rstrip(" .,;") + "..."
        return lines

    def card(self, r: dict, today: date, zebra: bool, overdue: bool = False) -> None:
        """One follow-up: time column, a colour bar for the mode, then name, tags, phone, place, last note."""
        W, time_w, bar_w, pad, lh = self.width, 30, 1.6, 3, 4.6
        body_w = W - time_w - bar_w - pad * 3
        mode = r.get("meeting_mode") or "Call"
        when = slot_12h(r.get("time_slot")) if r.get("time_slot") else "Any time"
        if overdue:
            when = r["follow_up_date"].strftime("%d %b")
        sub = _days(r["follow_up_date"], today) if overdue else MODE_LABEL.get(mode, mode)
        where = _where(r)
        note = _note(r.get("last_note"))
        where_lines = self._lines(body_w, 9, where, 2) if where else []
        note_lines = self._lines(body_w, 9, "Last note: " + note, 3) if note else []
        h = pad + 5.5 + lh + lh + lh * len(where_lines) + lh * len(note_lines) + pad
        if self.get_y() + h > self.page_break_trigger:
            self.add_page()
        x0, y0 = self.l_margin, self.get_y()
        if zebra:
            self.set_fill_color(*LIGHT)
            self.rect(x0, y0, W, h, "F")
        self.set_fill_color(*(AMBER if overdue else MODE_COLOR.get(mode, INDIGO)))
        self.rect(x0 + time_w + pad, y0 + pad, bar_w, h - 2 * pad, "F")
        # time column
        self.set_xy(x0 + pad, y0 + pad)
        self.set_font("Helvetica", "B", 11)
        self.set_text_color(*(AMBER if overdue else INDIGO))
        self.cell(time_w - pad, 5.5, when)
        self.set_xy(x0 + pad, y0 + pad + 5.5)
        self.set_font("Helvetica", "", 8)
        self.set_text_color(*MUTED)
        self.cell(time_w - pad, lh, _clean(sub))
        if overdue:
            self.set_xy(x0 + pad, y0 + pad + 5.5 + lh)
            self.cell(time_w - pad, lh, _clean(MODE_LABEL.get(mode, mode)))
        # body
        bx, y = x0 + time_w + bar_w + pad * 2, y0 + pad
        self.set_xy(bx, y)
        self.set_font("Helvetica", "B", 11)
        self.set_text_color(*TEXT)
        self.cell(body_w, 5.5, _clean(r.get("name") or "-"))
        y += 5.5
        self.set_xy(bx, y)
        self.set_font("Helvetica", "", 8.5)
        self.set_text_color(*MUTED)
        self.cell(body_w, lh, _clean(_tags(r) or "No status yet"))
        y += lh
        self.set_xy(bx, y)
        self.set_font("Helvetica", "", 9.5)
        self.set_text_color(*TEXT2)
        self.cell(body_w, lh, _clean(fmt_phone(r.get("contact")) or "-"))
        y += lh
        for line in where_lines:
            self.set_xy(bx, y)
            self.set_font("Helvetica", "", 9)
            self.set_text_color(*(EMERALD if mode == "In-Person" else (14, 116, 182)))
            self.cell(body_w, lh, line)
            y += lh
        for line in note_lines:
            self.set_xy(bx, y)
            self.set_font("Helvetica", "", 9)
            self.set_text_color(*TEXT2)
            self.cell(body_w, lh, line)
            y += lh
        self.set_draw_color(*BORDER)
        self.line(x0, y0 + h, x0 + W, y0 + h)
        self.set_y(y0 + h)

    def investment_row(self, r: dict, today: date, zebra: bool) -> None:
        W, h, pad = self.width, 9, 3
        if self.get_y() + h > self.page_break_trigger:
            self.add_page()
        x0, y0 = self.l_margin, self.get_y()
        if zebra:
            self.set_fill_color(*LIGHT)
            self.rect(x0, y0, W, h, "F")
        d = r["expected_investment_date"]
        self.set_xy(x0 + pad, y0 + 2)
        self.set_font("Helvetica", "B", 9.5)
        self.set_text_color(*EMERALD)
        self.cell(42, 5, f"{d.strftime('%d %b')}  ({_days(d, today)})")
        self.set_font("Helvetica", "B", 9.5)
        self.set_text_color(*TEXT)
        self.cell(52, 5, _clean(r.get("name") or "-"))
        self.set_font("Helvetica", "", 9)
        self.set_text_color(*TEXT2)
        self.cell(30, 5, _clean(fmt_phone(r.get("contact"))))
        self.set_text_color(*MUTED)
        self.cell(W - 42 - 52 - 30 - 2 * pad, 5, _clean(_tags(r)), align="R")
        self.set_draw_color(*BORDER)
        self.line(x0, y0 + h, x0 + W, y0 + h)
        self.set_y(y0 + h)


def render_pdf(plan: dict, today: date, generated: Optional[datetime] = None) -> bytes:
    generated = generated or now_ist()
    pdf = PlanPDF(plan.get("name") or plan.get("email") or "", today, generated)
    pdf.add_page()
    todays, overdue, invest = plan["today"], plan["overdue"], plan["investments"]
    in_person = sum(1 for r in todays if (r.get("meeting_mode") or "Call") == "In-Person")
    online = sum(1 for r in todays if r.get("meeting_mode") == "Online")
    pdf.summary([(len(todays), "follow-ups today"), (online, "online"), (in_person, "in person"),
                 (len(overdue), "overdue"), (len(invest), "investments this week")])

    pdf.section("Today", f"{len(todays)} follow-up{'' if len(todays) == 1 else 's'}, in order of time" if todays else "")
    if todays:
        for i, r in enumerate(todays):
            pdf.card(r, today, zebra=i % 2 == 1)
    else:
        pdf.empty("Nothing scheduled for today.")
    pdf.ln(4)

    if overdue:
        pdf.section("Overdue follow-ups", f"{len(overdue)} waiting" + (f", oldest {OVERDUE_LIMIT} shown" if len(overdue) > OVERDUE_LIMIT else ""))
        for i, r in enumerate(overdue[:OVERDUE_LIMIT]):
            pdf.card(r, today, zebra=i % 2 == 1, overdue=True)
        pdf.ln(4)

    pdf.section(f"Expected investments in the next {INVEST_DAYS} days", f"{len(invest)} lead{'' if len(invest) == 1 else 's'}" if invest else "")
    if invest:
        for i, r in enumerate(invest):
            pdf.investment_row(r, today, zebra=i % 2 == 1)
    else:
        pdf.empty("None due this week.")
    return bytes(pdf.output())


# ----------------------------------------------------------------------------- sending
def send_plan(session: Session, plan: dict, now: datetime, force: bool = False) -> dict:
    ensure_plan_table(session)
    today, email = now.date(), plan["email"]
    if force:
        claimed = session.exec(text(f"""
            INSERT INTO {T_PLAN_LOG} (user_email, plan_date) VALUES (:e, :d)
            ON CONFLICT (user_email, plan_date) DO UPDATE SET created_at = NOW() RETURNING id
        """), params={"e": email, "d": today}).first()
    else:
        claimed = session.exec(text(f"""
            INSERT INTO {T_PLAN_LOG} (user_email, plan_date) VALUES (:e, :d)
            ON CONFLICT (user_email, plan_date) DO NOTHING RETURNING id
        """), params={"e": email, "d": today}).first()
    session.commit()
    if not claimed:
        return {"email": email, "name": plan["name"], "status": "already sent today"}
    numbers = plan["numbers"]
    data = render_pdf(plan, today, now)
    caption = messages.daily_plan_caption(plan, today)
    filename = f"Niveshaay-plan-{today.strftime('%d-%b-%Y')}.pdf"
    ok = sum(1 for n in numbers if whatsapp_utils.send_whatsapp_document(n, data, filename, caption))
    session.exec(text(f"UPDATE {T_PLAN_LOG} SET recipients = :rc, sent_ok = :ok, followups = :f, overdue = :o WHERE id = :id"),
                 params={"rc": ",".join(numbers), "ok": ok, "f": len(plan["today"]), "o": len(plan["overdue"]), "id": claimed[0]})
    session.commit()
    if not numbers:
        logger.info("Daily plan for %s: no WhatsApp number on file", email)
    return {"email": email, "name": plan["name"], "status": "sent" if ok else ("no number on file" if not numbers else "send failed"),
            "rm_numbers": len(numbers), "sent": ok, "today": len(plan["today"]), "overdue": len(plan["overdue"]),
            "investments": len(plan["investments"]), "pdf_bytes": len(data)}


def run_daily_plans(session: Session, now: Optional[datetime] = None) -> dict:
    """One tick of the scheduler: send every RM's plan once a day, in the morning window."""
    now = now or now_ist()
    if not (SEND_FROM_HOUR <= now.hour < SEND_UNTIL_HOUR):
        return {"date": str(now.date()), "skipped": f"outside {SEND_FROM_HOUR}:00-{SEND_UNTIL_HOUR}:00"}
    out = {"date": str(now.date()), "messages_sent": 0, "already_sent": 0, "plans": []}
    for plan in plans_for(session, now.date()).values():
        if not plan["today"] and not plan["overdue"]:
            continue
        res = send_plan(session, plan, now)
        if res.get("status") == "already sent today":
            out["already_sent"] += 1
            continue
        out["messages_sent"] += res.get("sent", 0)
        out["plans"].append(res)
    if out["plans"]:
        logger.info("Daily plans %s: %s", now.date(), out["plans"])
    return out


def send_my_plan(session: Session, email: str, now: Optional[datetime] = None) -> dict:
    """The caller's own plan for today, sent now to their numbers (a test / on-demand copy)."""
    now = now or now_ist()
    return send_plan(session, plan_for(session, email, now.date()), now, force=True)
