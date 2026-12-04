"""Leads sent in on WhatsApp.

A team member texts the CRM's WhatsApp number (the Evolution API instance) from their own phone,
in either style:

  * a plain message, written the way one tells a colleague:
        "Rahul Shah 9876543210, interested in cat 3, small HNI, hot, Surat, runs a textile export
         business. Met at the Surat event, wants the Green Energy factsheet."
    The 10-digit mobile number is found anywhere in the text; the name is the words next to it or
    at the start; equity baskets (Green Energy, IPO Basket, …), lead type, temperature, a known Indian city, an e-mail
    and a "runs a ... / works at ..." background are picked out; whatever is left becomes the notes.
    When the name cannot be worked out the sender is asked for it and their next reply completes
    the lead (reply "cancel" to drop it).
  * the fixed template (messages.INTAKE_TEMPLATE): "LEAD" + "Key: value" lines, or the same pairs
    on one line separated by commas.

The Evolution API posts every incoming message to POST /api/webhooks/evolution (routers/webhooks.py).
The sender's number is matched to a team member (data_users.mob, or a number they saved under
Reminders) who is allowed into the CRM (admins, RMs and users granted access); messages from anyone
else are ignored. The lead is created owned and handled by that person, and a WhatsApp reply
confirms what was understood (or explains what was missing). When a lead with the same phone
already exists, the message is added to its journey as a note instead.

Every processed message id is logged in prospect_intake_log so a redelivered webhook never creates
the lead twice.
"""
import calendar
import hashlib
import json
import logging
import os
import re
import threading
import time
from datetime import date, timedelta
from typing import Optional

from fastapi import HTTPException
from sqlmodel import Session, text

import handlers
import messages
import reminders
import whatsapp_utils
from access import login_allowed, team_users, user_record
from india_locations import INDIA_LOCATIONS, STATE_OF_CITY, STATES_LOWER
from prospect_db import (OUTCOME_STATUSES, SCHEMA, T_CLIENTS, T_JOURNEY, T_USERS, clean_text, client_row,
                         ensure_prospect_tables, find_baskets, norm_category, norm_lead_type, norm_temperature)
from reminders import T_NUMBERS, ensure_reminder_tables

logger = logging.getLogger(__name__)

T_INTAKE = f"{SCHEMA}.prospect_intake_log"
T_PENDING = f"{SCHEMA}.prospect_intake_pending"
_ensured = False

TRIGGERS = {"lead", "#lead", "new lead", "newlead", "add lead", "prospect", "new prospect"}
CANCEL_WORDS = {"cancel", "ignore", "skip", "drop", "no", "stop"}
KEYS = {
    "name": "name", "client": "name", "client name": "name", "lead": "name",
    "phone": "contact", "contact": "contact", "mobile": "contact", "number": "contact", "mob": "contact",
    "ph": "contact", "whatsapp": "contact",
    "email": "email", "e mail": "email", "mail": "email",
    "category": "category_interest", "cat": "category_interest", "interested": "category_interest",
    "interested in": "category_interest", "category interested": "category_interest",
    "basket": "category_interest", "baskets": "category_interest", "product": "category_interest",
    "products": "category_interest", "smallcase": "category_interest", "smallcases": "category_interest",
    "type": "lead_type", "lead type": "lead_type", "profile": "lead_type", "segment": "lead_type",
    "temp": "lead_temperature", "temperature": "lead_temperature", "lead temp": "lead_temperature",
    "city": "city", "state": "state", "location": "city",
    "background": "professional_background", "profession": "professional_background",
    "professional background": "professional_background", "occupation": "professional_background",
    "business": "professional_background", "work": "professional_background",
    "notes": "notes", "note": "notes", "meeting": "notes", "meeting notes": "notes", "remarks": "notes",
    "discussion": "notes", "summary": "notes",
}

PHONE_RE = re.compile(r"(?<!\d)(?:\+?91[\s-]?)?0?([6-9]\d{4}[\s-]?\d{5})(?!\d)")
EMAIL_RE = re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]+")
MARK = "\x00"   # stands in for the phone number while the rest of the text is read
# Words that end a name when reading the text around the phone number.
NAME_STOP = {
    "interested", "interest", "cat", "category", "categories", "hot", "warm", "cold", "hni", "ultra", "small", "family",
    "office", "affluent", "from", "in", "at", "phone", "mobile", "number", "no", "num", "runs", "run", "works", "work",
    "working", "met", "meet", "meeting", "is", "was", "wants", "want", "and", "both", "lead", "client", "ph", "mob",
    "contact", "email", "mail", "city", "he", "she", "they", "his", "her", "a", "an", "the", "for", "with", "to", "of",
    "on", "has", "have", "had", "new", "prospect", "owner", "ceo", "director", "doctor", "dr", "ca", "founder", "mr",
    "mrs", "ms", "shri", "smt", "sir", "madam", "ji", "please", "pls", "add", "this", "that", "one", "person", "guy",
    "lady", "name", "called", "named", "type", "temp", "background", "notes", "note", "online", "offline", "call",
    "visit", "tomorrow", "today", "yesterday", "will", "would", "like", "likes", "about", "very", "much", "good", "ok",
    "okay", "hi", "hii", "hello", "hey", "helo", "dear", "team", "thanks", "thank", "you", "namaste", "morning",
    "evening", "afternoon", "spoke", "talked", "discussed", "discussion", "referred", "reference", "ref", "by", "via",
    "through", "as", "but", "so", "also", "just", "now", "later", "done", "its", "it",
}
# Words that only clutter a note when they dangle at its start or end.
DANGLING = {"with", "from", "and", "or", "the", "a", "an", "is", "was", "he", "she", "they", "in", "at", "of", "to",
            "for", "mr", "mrs", "ms", "dr", "by", "via", "but", "so"}
NOISE = DANGLING | {
    "lead", "new", "interested", "interest", "hot", "warm", "cold", "cat", "category", "categories", "both", "hni",
    "ultra", "small", "family", "office", "affluent", "phone", "mobile", "number", "contact", "name", "client",
    "prospect", "add", "please", "pls", "hi", "hii", "hello", "hey", "thanks", "thank", "you", "ok", "okay", "good",
    "morning", "evening", "afternoon", "namaste", "dear", "team", "no",
}
STRUCT_PATTERNS = (
    r"\bboth\b", r"\bcat(?:egory|egories)?\s*\.?\s*[-:]?\s*(?:iii|ii|3|2)?\b",
    r"\b(?:ultra\s*hni|uhni|family\s*office|affluent|small\s*hni|hni)\b", r"\b(?:hot|warm|cold)\b(?:\s+lead)?",
    r"\binterested(?:\s+in)?\b", r"\b(?:new\s+|add\s+)?lead\b", r"\bprospect\b",
)
BACKGROUND_RE = re.compile(
    r"\b((?:he|she|they|who)?\s*(?:runs?|owns?|manages?|heads?|works?\s+(?:at|in|for|with|as)|working\s+(?:at|in|for|with|as)|"
    r"is\s+(?:a|an|the)\s+(?:ceo|cfo|coo|cto|md|vp|director|doctor|dentist|surgeon|ca|cs|chartered|founder|co-?founder|"
    r"partner|owner|promoter|businessman|businesswoman|professional|consultant|lawyer|advocate|architect|engineer|banker|"
    r"trader|broker|distributor|dealer|builder|developer|exporter|importer|manufacturer|retailer|wholesaler|investor|"
    r"entrepreneur|professor|teacher|pilot|nri|retired)|is\s+into\s+\w+|deals?\s+in|"
    r"is\s+in\s+(?:the\s+)?\w+\s+(?:business|industry|sector|line|trade)|salaried|retired|"
    r"has\s+(?:a|an)\s+(?:business|company|firm|practice|clinic|factory|shop|showroom|hospital))[^.;,\n]*)",
    re.I)


def ensure_intake_table(session: Session) -> None:
    global _ensured
    if _ensured:
        return
    session.exec(text(f"""
        CREATE TABLE IF NOT EXISTS {T_INTAKE} (
            message_id TEXT PRIMARY KEY,
            sender TEXT,
            user_email TEXT,
            status TEXT,
            detail TEXT,
            lead_id INTEGER,
            raw_text TEXT,
            created_at TIMESTAMP DEFAULT NOW()
        )
    """))
    session.exec(text(f"""
        CREATE TABLE IF NOT EXISTS {T_PENDING} (
            sender TEXT PRIMARY KEY,
            fields TEXT,
            created_at TIMESTAMP DEFAULT NOW()
        )
    """))
    session.commit()
    _ensured = True


# ----------------------------------------------------------------------------- parsing: template
def _is_trigger(line: str) -> bool:
    return re.sub(r"[^a-z# ]+", "", (line or "").lower()).strip() in TRIGGERS


KEY_LINE_RE = re.compile(r"^\s*([A-Za-z][A-Za-z ]{0,24}?)\s*[:\-]\s*(.*)$")
KEY_SPLIT_RE = re.compile(r"\s*[,;|]\s*(?=[A-Za-z][A-Za-z ]{0,24}?\s*[:\-]\s*\S)")


def has_template_keys(body: str) -> bool:
    low = (body or "").lower()
    return bool(re.search(r"\bname\s*[:\-]", low) and re.search(r"\b(phone|contact|mobile|number|mob|ph)\s*[:\-]", low))


def _is_template(body: str) -> bool:
    lines = (body or "").strip().splitlines()
    return has_template_keys(body) or bool(lines and _is_trigger(lines[0]))


def _key_of(piece: str):
    m = KEY_LINE_RE.match(piece)
    return (KEYS.get(re.sub(r"\s+", " ", m.group(1).strip().lower())), m) if m else (None, None)


def parse_template(body: str) -> dict:
    """{field: value} from "Key: value" lines (several pairs on one line may be separated by commas);
    unknown lines after Notes: join the notes."""
    out: dict = {}
    notes: list = []
    in_notes = False
    for raw in (body or "").splitlines():
        line = raw.strip()
        if not line:
            continue
        if _is_trigger(line) and not out:
            continue
        pieces = KEY_SPLIT_RE.split(line)
        if len(pieces) < 2 or sum(1 for p in pieces if _key_of(p)[0]) < 2:
            pieces = [line]
        for piece in pieces:
            key, m = _key_of(piece)
            if key:
                val = m.group(2).strip()
                if key == "notes":
                    in_notes = True
                    if val:
                        notes.append(val)
                else:
                    in_notes = False
                    out[key] = val
            elif in_notes or out.get("name"):
                notes.append(piece.strip())
    if notes:
        out["notes"] = " ".join(n for n in notes if n).strip()
    return out


# ----------------------------------------------------------------------------- parsing: free text
def _find_city(t: str):
    """(city, state, matched_text) for the longest known city, else a state, named in the text."""
    low = " " + re.sub(r"[^a-z0-9 ]+", " ", t.lower()) + " "
    best = None
    for city_l, state in STATE_OF_CITY.items():
        if f" {city_l} " in low and (best is None or len(city_l) > len(best[1])):
            best = (state, city_l)
    if best:
        city = next((c for c in INDIA_LOCATIONS[best[0]] if c.lower() == best[1]), best[1].title())
        return city, best[0], best[1]
    for state_l, state in STATES_LOWER.items():
        if f" {state_l} " in low:
            return None, state, state_l
    return None, None, None


def _stop(word: str) -> bool:
    return re.sub(r"[^a-z]", "", word.lower()) in NAME_STOP


def _take(words) -> Optional[str]:
    """Up to four name words from the start of `words`, stopping at the first non-name word."""
    out = []
    for w in words:
        core = re.sub(r"[^A-Za-z']", "", w)
        if not core or _stop(core) or not re.match(r"^[A-Za-z][A-Za-z']*$", core):
            break
        out.append(core.capitalize() if core.islower() or core.isupper() else core)
        if len(out) == 4:
            break
    return " ".join(out) if out else None


def _name_before_phone(before: str) -> Optional[str]:
    """The name words that sit right before the phone number ("meeting done with Suresh Kumar 98...")."""
    tail = re.split(r"[,;:\n(|]", before)[-1]
    words = re.findall(r"[A-Za-z][A-Za-z.']*", tail)
    picked = []
    for w in reversed(words):
        if _stop(w) or len(picked) == 4:
            break
        picked.append(w)
    picked.reverse()
    return _take(picked) if picked else None


def _guess_name(t_wo: str) -> Optional[str]:
    """The person's name from text whose phone (MARK), e-mail, city and keywords were blanked out."""
    m = re.search(r"\b(?:name(?:\s+is)?|client|lead|prospect|mr|mrs|ms|dr|shri|smt)\.?\s*[:\-]?\s+"
                  r"([A-Za-z][A-Za-z.']*(?:\s+[A-Za-z][A-Za-z.']*){0,3})", t_wo, re.I)
    if m:
        n = _take(m.group(1).split())
        if n:
            return n
    if MARK in t_wo:
        n = _name_before_phone(t_wo.split(MARK, 1)[0])
        if n:
            return n
    lines = [x for x in (line.strip(" ,;:-.") for line in t_wo.replace(MARK, "\n").splitlines()) if x and not _is_trigger(x)]
    for line in lines[:2]:
        n = _take([w for w in re.split(r"[\s,;:/|()]+", line) if w])
        if n:
            return n
    for cm in re.finditer(r"\b([A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,3})\b", t_wo):
        words = cm.group(1).split()
        while words and _stop(words[0]):
            words.pop(0)
        n = _take(words)
        if n and len(n.split()) >= 2:
            return n
    return None


def _tidy_background(b: str) -> Optional[str]:
    b = re.sub(r"^(?:he|she|they|who)\s+", "", b.strip(" ,.;"), flags=re.I)
    b = re.sub(r"^is\s+(?:a|an|the)\s+", "", b, flags=re.I)
    b = re.sub(r"^is\s+", "", b, flags=re.I)
    return (b[:1].upper() + b[1:]) if b else None


def _notes_from(base: str, name: Optional[str], raw_bg: Optional[str], matched: Optional[str]) -> Optional[str]:
    """The message minus the parts already structured: fragments that only name the category, type,
    temperature, city or the person are dropped; the others keep their wording."""
    if name:   # "met with Rahul Shah" -> "met"
        base = re.sub(r"(?:\b(?:with|to|of|from|for)\s+)?" + re.escape(name), " ", base, count=1, flags=re.I)
    if raw_bg:
        base = base.replace(raw_bg, " ")
    parts = re.split(r"([,.;:\n]+)", base)
    kept = []
    for i in range(0, len(parts), 2):
        frag = parts[i].strip()
        delim = parts[i + 1] if i + 1 < len(parts) else ""
        sentence_end = bool(delim) and not delim.startswith(",")
        if not frag or _is_trigger(frag):
            if kept and sentence_end:
                kept[-1][1] = ". "
            continue
        residual = frag
        for pat in STRUCT_PATTERNS:
            residual = re.sub(pat, " ", residual, flags=re.I)
        if matched:
            residual = re.sub(r"\b" + re.escape(matched) + r"\b", " ", residual, flags=re.I)
        words = frag.split()
        while words and re.sub(r"[^a-z]", "", words[0].lower()) in DANGLING:
            words.pop(0)
        while words and re.sub(r"[^a-z]", "", words[-1].lower()) in DANGLING:
            words.pop()
        if not words or not [w for w in re.findall(r"[a-z]+", residual.lower()) if w not in NOISE and len(w) >= 3]:
            if kept and sentence_end:
                kept[-1][1] = ". "   # the dropped bit closed the sentence, so the kept one does now
            continue
        kept.append([" ".join(words), ". " if sentence_end else ", " if delim else " "])
    out = ""
    for t, d in kept:
        if not out or out.endswith(". "):
            t = t[:1].upper() + t[1:]
        out += t + d
    s = re.sub(r"\s+", " ", out).strip(" ,.;:")
    return s if len(re.sub(r"[^a-z]", "", s.lower())) >= 4 else None


def parse_free(body: str) -> dict:
    """Best-effort fields from a plain-language message."""
    t = body or ""
    out: dict = {}
    pm = PHONE_RE.search(t)
    if pm:
        out["contact"] = re.sub(r"\D", "", pm.group(1))
        t = t[:pm.start()] + " " + MARK + " " + t[pm.end():]
    em = EMAIL_RE.search(t)
    if em:
        out["email"] = em.group(0)
        t = t.replace(em.group(0), " ")

    low = t.lower()
    baskets = find_baskets(t)
    if baskets:
        out["category_interest"] = baskets
    if re.search(r"\b(ultra\s*hni|uhni)\b", low):
        out["lead_type"] = "Ultra HNI"
    elif re.search(r"\bfamily\s*office\b", low):
        out["lead_type"] = "Family Office"
    elif re.search(r"\baffluent\b", low):
        out["lead_type"] = "Affluent"
    elif re.search(r"\b(small\s*hni|hni)\b", low):
        out["lead_type"] = "Small HNI"
    tm = re.search(r"\b(hot|warm|cold)\b", low)
    if tm:
        out["lead_temperature"] = tm.group(1).capitalize()
    city, state, matched = _find_city(t)
    if city:
        out["city"] = city
    if state:
        out["state"] = state
    bm = BACKGROUND_RE.search(t)
    raw_bg = bm.group(1).strip(" ,.;") if bm else None
    if raw_bg:
        out["professional_background"] = _tidy_background(raw_bg)

    t_wo = t
    for pat in STRUCT_PATTERNS:
        t_wo = re.sub(pat, " ", t_wo, flags=re.I)
    if matched:
        t_wo = re.sub(r"\b" + re.escape(matched) + r"\b", " ", t_wo, flags=re.I)
    if raw_bg:
        t_wo = t_wo.replace(raw_bg, " ")
    name = _guess_name(t_wo)
    if name:
        out["name"] = name
    notes = _notes_from(t.replace(MARK, " "), name, raw_bg, matched)
    if notes:
        out["notes"] = notes
    return out


def looks_like_lead(body: str) -> bool:
    """Template, trigger word, or a plain message that carries a mobile number."""
    return _is_template(body) or bool(PHONE_RE.search(body or ""))


def parse_lead(body: str) -> dict:
    """Template fields win; the free-text reader fills whatever the template did not give."""
    fields = parse_template(body) if _is_template(body) else {}
    for k, v in parse_free(body).items():
        if not (fields.get(k) or "").strip():
            fields[k] = v
    return fields


def _digits(raw) -> str:
    return re.sub(r"\D", "", str(raw or ""))


def _valid_phone(raw) -> Optional[str]:
    d = _digits(raw)
    if len(d) == 11 and d.startswith("0"):
        d = d[1:]
    if len(d) == 12 and d.startswith("91"):
        d = d[2:]
    return d if len(d) == 10 else None


# ----------------------------------------------------------------------------- who sent it
def _allowed(session: Session, email: str) -> Optional[dict]:
    rec = user_record(session, email)
    if not rec or not login_allowed(session, rec)[0]:
        return None
    return {"email": rec["email_id"].lower(), "name": handlers.canonical_name(rec["email_id"], rec["name"]), "role": rec["role"]}


def sender_user(session: Session, sender_digits: str) -> Optional[dict]:
    """The CRM user whose mobile (data_users.mob) or saved reminder number is the sender; None for
    anyone who may not use the CRM."""
    ensure_reminder_tables(session)
    sd = whatsapp_utils.normalize_number(sender_digits)
    if not sd:
        return None
    for email, mob in session.exec(text(f"SELECT email_id, mob FROM {T_USERS} WHERE mob IS NOT NULL")).all():
        if whatsapp_utils.normalize_number(mob) == sd:
            return _allowed(session, email)
    row = session.exec(text(f"SELECT user_email FROM {T_NUMBERS} WHERE phone = :p LIMIT 1"), params={"p": sd}).first()
    return _allowed(session, row[0]) if row else None


def sender_roster(session: Session) -> list:
    """Every team member allowed into the CRM, with the number their leads would be accepted from."""
    ensure_reminder_tables(session)
    saved = {}
    for email, phone in session.exec(text(f"SELECT user_email, phone FROM {T_NUMBERS} ORDER BY id")).all():
        saved.setdefault((email or "").lower(), phone)
    out = []
    for u in team_users(session):
        if not u["portal_access"]:
            continue
        phone = handlers.user_phone(session, u["email_id"]) or saved.get(u["email_id"].lower())
        out.append({"email": u["email_id"], "name": u["handler_name"], "role": u["role"], "phone": phone})
    return sorted(out, key=lambda x: (x["phone"] is None, (x["name"] or "").lower()))


# ----------------------------------------------------------------------------- pending (asked for the name)
def _pending_get(session: Session, sender: str) -> Optional[dict]:
    row = session.exec(text(f"SELECT fields FROM {T_PENDING} WHERE sender = :s AND created_at > NOW() - INTERVAL '2 hours'"),
                       params={"s": sender}).first()
    try:
        return json.loads(row[0]) if row else None
    except Exception:
        return None


def _pending_set(session: Session, sender: str, fields: Optional[dict]) -> None:
    session.exec(text(f"DELETE FROM {T_PENDING} WHERE sender = :s"), params={"s": sender})
    if fields:
        session.exec(text(f"INSERT INTO {T_PENDING} (sender, fields) VALUES (:s, :f)"), params={"s": sender, "f": json.dumps(fields)})
    session.commit()


# ----------------------------------------------------------------------------- handling
def _log(session: Session, message_id: str, sender: str, user_email: Optional[str], status: str, detail: str,
         lead_id: Optional[int], raw: str) -> None:
    session.exec(text(f"""
        UPDATE {T_INTAKE} SET sender = :s, user_email = :u, status = :st, detail = :d, lead_id = :l, raw_text = :r
        WHERE message_id = :m
    """), params={"m": message_id, "s": sender, "u": user_email, "st": status, "d": detail[:500], "l": lead_id, "r": (raw or "")[:4000]})
    session.commit()


CLOSED_STATUSES = {"Subscribed", "Not Interested", "Transferred to AIF"}


def _pick_existing(rows: list, typed_name: Optional[str]) -> Optional[dict]:
    """Several leads can share a number (test entries, prospects added twice): prefer an open lead whose
    name matches what was typed, then any open lead, then the newest."""
    if not rows:
        return None

    def squash(v) -> str:
        return re.sub(r"[^a-z]", "", str(v or "").lower())

    def rank(r):
        is_open = (r.get("current_status") or "") not in CLOSED_STATUSES
        same = bool(typed_name) and squash(r.get("name")) == squash(typed_name)
        return (is_open and same, is_open, same, r["id"])

    return max(rows, key=rank)


def _create_or_note(session: Session, user: dict, fields: dict) -> tuple:
    """(status, detail, lead_id, reply_text) for parsed fields with a valid name and phone."""
    name = fields["name"].strip()
    phone = fields["phone"]
    # A "Basket:" line in any wording; else the baskets named anywhere in the message.
    category = norm_category(fields.get("category_interest")) or find_baskets(fields.get("category_interest") or "")
    lead_type = norm_lead_type(fields.get("lead_type"))
    temperature = norm_temperature(fields.get("lead_temperature"))
    notes = clean_text(fields.get("notes"))
    background = clean_text(fields.get("professional_background"))
    city = clean_text(fields.get("city"))
    state = clean_text(fields.get("state"))
    if city and not state:
        state = STATE_OF_CITY.get(city.lower())
    handler_name = user["name"]

    candidates = session.exec(text(f"""
        SELECT c.id, c.name, c.contact, c.handled_by, c.owner_email,
               (SELECT j.follow_up_status FROM {T_JOURNEY} j
                WHERE j.client_id = c.id AND COALESCE(j.follow_up_status, '') <> '' ORDER BY j.id DESC LIMIT 1) AS current_status
        FROM {T_CLIENTS} c
        WHERE regexp_replace(COALESCE(c.contact, ''), '\\D', '', 'g') LIKE :p
    """), params={"p": f"%{phone}"}).mappings().all()
    existing = _pick_existing([dict(r) for r in candidates], name)
    if existing:
        # Same number -> same person: fill in whatever the lead lacks and attach the message as a note.
        sets = [f"{col} = COALESCE({col}, :{col})" for col, val in (("category_interest", category), ("lead_type", lead_type),
                                                                 ("lead_temperature", temperature), ("professional_background", background)) if val]
        if sets or notes:
            session.exec(text(f"UPDATE {T_CLIENTS} SET {', '.join(sets + ['last_contact_date_time = NOW()'])} WHERE id = :id"),
                         params={"id": existing["id"], "category_interest": category, "lead_type": lead_type,
                                 "lead_temperature": temperature, "professional_background": background})
        if notes:
            session.exec(text(f"INSERT INTO {T_JOURNEY} (client_id, follow_up_status, message, created_by) VALUES (:c, '', :msg, :by)"),
                         params={"c": existing["id"], "msg": f"[WhatsApp] {notes}", "by": user["email"]})
        session.commit()
        if notes:
            reply = messages.intake_success({**existing, "category_interest": category, "lead_type": lead_type,
                                             "lead_temperature": temperature, "notes": notes}, created=False, typed_name=name)
            return "note_added", f"note added to lead {existing['id']}", existing["id"], reply
        return "exists", f"lead {existing['id']} already exists", existing["id"], messages.intake_exists(existing)

    lead_id = session.exec(text(f"""
        INSERT INTO {T_CLIENTS}
        (name, contact, email, city, state, handled_by, remarks, last_contact_date_time, owner_email,
         lead_type, category_interest, lead_temperature, professional_background, source, created_at)
        VALUES (:name, :contact, :email, :city, :state, :hb, :remarks, NOW(), :owner,
                :lead_type, :category, :temperature, :background, 'whatsapp', NOW())
        RETURNING id
    """), params={
        "name": name, "contact": phone, "email": clean_text(fields.get("email")), "city": city, "state": state,
        "hb": handler_name, "remarks": notes, "owner": user["email"], "lead_type": lead_type, "category": category,
        "temperature": temperature, "background": background,
    }).first()[0]
    if notes:
        session.exec(text(f"INSERT INTO {T_JOURNEY} (client_id, follow_up_status, message, created_by) VALUES (:c, '', :msg, :by)"),
                     params={"c": lead_id, "msg": f"[WhatsApp] {notes}", "by": user["email"]})
    session.commit()
    lead = {"name": name, "contact": phone, "category_interest": category, "lead_type": lead_type, "lead_temperature": temperature,
            "city": city, "professional_background": background, "notes": notes}
    logger.info("WhatsApp lead %s created by %s", lead_id, user["email"])
    return "created", f"lead {lead_id} created", lead_id, messages.intake_success(lead, created=True)


# ----------------------------------------------------------------------------- "how did the meeting go?" replies
# After a booked slot ends, reminders.py asks the RM on WhatsApp how it went. The reply, in any wording,
# is read here: outcome, temperature now, expected investment date; the whole text becomes the note.
# A month name or its usual short form, as a whole word ("dec" but not "deck" or "decision").
MONTH_RE = r"(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)(?:uary|ruary|ch|il|e|y|ust|tember|t|ober|ember)?\.?\b"
MONTH_NUM = {"jan": 1, "feb": 2, "mar": 3, "apr": 4, "may": 5, "jun": 6, "jul": 7, "aug": 8, "sep": 9, "oct": 10, "nov": 11, "dec": 12}
NUM_WORDS = {"a": 1, "an": 1, "one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "eight": 8, "nine": 9,
             "ten": 10, "couple of": 2, "few": 3}
OUTCOME_CUES = [   # first match wins
    ("Not Interested", r"\b(not interested|no interest|uninterested|not keen|declined?|refused|don'?t want|not looking|dropped out|no longer interested)\b"),
    ("Interested", r"\b(interested|keen|positive|went well|good meeting|great meeting|all good|good|excellent|promising|encouraging|liked|"
                   r"convinced|ready to invest|will invest|wants? to invest|plans? to invest|planning to invest|on ?board|agreed|"
                   r"happy to proceed|wants? to proceed|go ahead)\b"),
    ("Not Reachable", r"\b(not reachable|unreachable|no answer|didn'?t pick|did not pick|not picking|npc|switched off|switch off|busy|"
                      r"no response|not responding|couldn'?t connect|could not connect|didn'?t happen|did not happen|cancelled|canceled|"
                      r"postponed|rescheduled?|no show|missed)\b"),
    ("Call Back", r"\b(call back|callback|call again|call (?:him|her|them )?later|follow ?up later|will think|thinking|will decide|"
                  r"decided?|deciding|decision|undecided|get back|revert|asked to call|ring later|later)\b"),
]
TEMP_RE = re.compile(r"\b(hot|warm|cold|lukewarm)\b", re.I)


def _month_end(y: int, m: int) -> date:
    return date(y, m, calendar.monthrange(y, m)[1])


def _add_months(d: date, n: int) -> date:
    y, m = d.year, d.month + n
    y += (m - 1) // 12
    m = (m - 1) % 12 + 1
    return date(y, m, 1)


def _safe_date(y: int, m: int, d: int) -> Optional[date]:
    try:
        return date(y, m, d)
    except ValueError:
        return None


def _next_occurrence(month: int, day: Optional[int], today: date) -> Optional[date]:
    """A month (and day) without a year: this year while still ahead, otherwise next year."""
    for y in (today.year, today.year + 1):
        d = _safe_date(y, month, day) if day else _month_end(y, month)
        if d and d >= today:
            return d
    return None


def parse_when_span(body: str, today: Optional[date] = None):
    """(date, (start, end)) of the expected investment date written in plain words: 15 Jan, 15/01/2027,
    mid Feb, end of March, by April, in 2 weeks, next month, within a month, tomorrow... (None, None)
    when nothing is said. The span is the matched phrase, used to lift it out of the notes."""
    today = today or date.today()
    t = (body or "").lower()
    m = re.search(r"\b(\d{4})-(\d{1,2})-(\d{1,2})\b", t)
    if m:
        return _safe_date(int(m.group(1)), int(m.group(2)), int(m.group(3))), m.span()
    m = re.search(r"\b(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{2,4}))?\b", t)
    if m:
        dd, mm, yy = int(m.group(1)), int(m.group(2)), m.group(3)
        if 1 <= mm <= 12 and 1 <= dd <= 31:
            if yy:
                return _safe_date(int(yy) + (2000 if len(yy) == 2 else 0), mm, dd), m.span()
            return _next_occurrence(mm, dd, today), m.span()
    m = re.search(rf"\b(?:(?:by|on|around|before|till|until)\s+)?(\d{{1,2}})(?:st|nd|rd|th)?\s*(?:of\s+)?{MONTH_RE}(?:\s*,?\s*(\d{{4}}))?\b", t)
    if m:
        dd, mon, yy = int(m.group(1)), MONTH_NUM[m.group(2)], m.group(3)
        return (_safe_date(int(yy), mon, dd) if yy else _next_occurrence(mon, dd, today)), m.span()
    m = re.search(rf"\b(?:(?:by|on|around|before|till|until)\s+)?{MONTH_RE}\s+(\d{{1,2}})(?:st|nd|rd|th)?(?:\s*,?\s*(\d{{4}}))?\b", t)
    if m:
        mon, dd, yy = MONTH_NUM[m.group(1)], int(m.group(2)), m.group(3)
        return (_safe_date(int(yy), mon, dd) if yy else _next_occurrence(mon, dd, today)), m.span()
    m = re.search(rf"\b(?:(mid|middle of|early|start of|beginning of|end of|by end of|by|in|during|within|before|around|till|until|upto|up to)\s+)?"
                  rf"{MONTH_RE}(?:\s+(end|mid|start|beginning))?(?:\s*,?\s*(\d{{4}}))?\b", t)
    if m:
        q = (m.group(1) or m.group(3) or "").strip()
        mon = MONTH_NUM[m.group(2)]
        yy = m.group(4)
        if q in ("mid", "middle of"):
            day = 15
        elif q in ("early", "start of", "beginning of", "start", "beginning"):
            day = 7
        else:
            day = None                     # "by March", "end of March", "March end": the last day
        if yy:
            return (_safe_date(int(yy), mon, day) if day else _month_end(int(yy), mon)), m.span()
        return _next_occurrence(mon, day, today), m.span()
    m = re.search(r"\b(?:in|within|after)\s+(\d+|a|an|one|two|three|four|five|six|seven|eight|nine|ten|couple of|few)\s+(day|week|month|year)s?\b", t)
    if m:
        n = int(m.group(1)) if m.group(1).isdigit() else NUM_WORDS[m.group(1)]
        unit = m.group(2)
        if unit == "day":
            return today + timedelta(days=n), m.span()
        if unit == "week":
            return today + timedelta(weeks=n), m.span()
        if unit == "month":
            if n > 1:
                nm = _add_months(today, n)
                return _month_end(nm.year, nm.month), m.span()
            return today + timedelta(days=30), m.span()
        return today + timedelta(days=365 * n), m.span()
    m = re.search(r"\b(next|this|coming)\s+(week|month|year)\b", t)
    if m:
        unit = m.group(2)
        if unit == "week":
            return today + timedelta(days=7 if m.group(1) == "this" else 14), m.span()
        if unit == "month":
            nm = _add_months(today, 0 if m.group(1) == "this" else 1)
            return _month_end(nm.year, nm.month), m.span()
        return _month_end(today.year + (0 if m.group(1) == "this" else 1), 3), m.span()   # "next year": by that March end
    m = re.search(r"\bday after tomorrow\b", t)
    if m:
        return today + timedelta(days=2), m.span()
    m = re.search(r"\btomorrow\b", t)
    if m:
        return today + timedelta(days=1), m.span()
    return None, None


def parse_when(body: str, today: Optional[date] = None) -> Optional[date]:
    return parse_when_span(body, today)[0]


def parse_outcome(body: str, today: Optional[date] = None) -> dict:
    """{status, temperature, expected, note} read from an RM's free-text reply; each is None when not
    said. `note` is what is left once the outcome, temperature and date phrases are lifted out: the
    insight worth keeping for the next meeting."""
    t = (body or "").lower()
    status, status_span = None, None
    for s, pat in OUTCOME_CUES:
        m = re.search(pat, t)
        if m:
            status, status_span = s, m.span()
            break
    temps = list(TEMP_RE.finditer(body or ""))
    temperature = None
    if temps:
        last = temps[-1].group(1).lower()
        temperature = "Warm" if last == "lukewarm" else last.capitalize()
    expected, when_span = parse_when_span(body, today)
    if not status and expected:
        status = "Interested"          # a date by which they plan to invest says it all
    return {"status": status, "temperature": temperature, "expected": expected,
            "note": extract_insight(body, [status_span, when_span] + [m.span() for m in temps])}


LEAD_IN_RE = re.compile(
    r"\b(?:(?:he|she|they|client)\s+)?(?:plans?|planning|wants?|will|would|likely|expects?|expected|ready|going|hopes?|intends?)\s+"
    r"(?:to\s+)?(?:invest|start|put\s+in|come\s+in|go\s+ahead|commit|proceed|decide)(?:\s+(?:by|in|around|before|till|until|on))?\b"
    r"|\b(?:invest(?:ing|ment)?|investment\s+expected|expected|timeline|timing)(?:\s+(?:by|in|around|before|till|until|on))?\b"
    r"|\b(?:temp(?:erature)?|status|outcome|now|currently|for now|at present|still|very|quite|a bit|lead)\b", re.I)
FILLER = {"now", "and", "but", "also", "he", "she", "they", "it", "is", "was", "are", "the", "a", "an", "so", "very", "still", "yet",
          "currently", "for", "to", "will", "then", "ok", "okay", "lead", "client", "meeting", "done", "over", "went", "well", "with", "in",
          "on", "by", "of", "as", "at", "up", "him", "her", "them", "this", "that", "just", "only", "too", "though", "overall"}


def extract_insight(body: str, spans: list) -> str:
    """The reply minus the phrases already captured as fields, tidied into short sentences."""
    text_ = body or ""
    chars = list(text_)
    for span in spans:
        if span:
            for i in range(span[0], min(span[1], len(chars))):
                chars[i] = " "
    rest = LEAD_IN_RE.sub(" ", "".join(chars))
    out = []
    for frag in re.split(r"[.;\n!?]|,", rest):
        frag = re.sub(r"\s+", " ", frag).strip(" -–—:()\"'")
        words = [w for w in re.split(r"[^a-z0-9]+", frag.lower()) if w]
        if len(frag) < 3 or not words or all(w in FILLER for w in words):
            continue
        out.append(frag[0].upper() + frag[1:])
    return ". ".join(out) + ("." if out else "")


def _looks_like_new_lead(body: str, prompts: list) -> bool:
    """While a 'how did it go?' prompt is open, only a message with a different mobile number or a
    'lead' trigger line is treated as a new lead instead of the reply."""
    phones = {_valid_phone(m.group(0)) for m in PHONE_RE.finditer(body or "")} - {None}
    if phones - {_valid_phone(p.get("contact")) for p in prompts}:
        return True
    first = (body or "").strip().lower().split("\n")[0].strip(" :#-")
    return first in TRIGGERS


def _match_prompt(prompts: list, body: str) -> dict:
    """Several meetings may be waiting for a reply: the one whose lead is named wins, else the newest."""
    if len(prompts) > 1:
        t = (body or "").lower()
        for p in prompts:
            words = [w for w in re.split(r"\s+", (p.get("name") or "").lower()) if len(w) >= 3]
            if words and any(re.search(rf"\b{re.escape(w)}\b", t) for w in words):
                return p
    return prompts[0]


def _record_outcome_reply(session: Session, user: dict, message_id: str, sender: str, body: str, prompts: list) -> dict:
    from routers import journey as journey_router   # imported here: routers.journey is loaded after this module

    prompt = _match_prompt(prompts, body)
    client = client_row(session, prompt["client_id"])
    if not client:
        _log(session, message_id, sender, user["email"], "ignored", "prompted lead no longer exists", None, body)
        return {"handled": False, "status": "ignored"}
    client = dict(client)
    parsed = parse_outcome(body)
    status, guessed = parsed["status"], False
    if not status:
        cur = prompt.get("current_status")
        status, guessed = (cur if cur in OUTCOME_STATUSES else "Interested"), True
    # The journey keeps the insight (what is useful next time); the raw reply stays in the intake log.
    insight = parsed["note"] or (body or "").strip()
    note = f"[WhatsApp] {insight}"
    previous_temperature = client.get("lead_temperature")
    try:
        res = journey_router.record_from_whatsapp(session, user["email"], client, "outcome", status, note,
                                                  outcome_for=prompt["journey_id"], temperature=parsed["temperature"],
                                                  expected=parsed["expected"])
        reply = messages.outcome_recorded(client["name"], status, parsed["temperature"], parsed["expected"], insight, guessed,
                                          previous_temperature=previous_temperature)
        st, detail = "outcome", f"outcome {status} recorded on lead {client['id']} (meeting entry {prompt['journey_id']})"
    except HTTPException as e:
        if e.status_code != 409:
            raise
        # The outcome was recorded in the portal meanwhile: keep the message as a plain note.
        res = journey_router.record_from_whatsapp(session, user["email"], client, "note", "", f"[WhatsApp] {(body or '').strip()}")
        reply = messages.outcome_recorded(client["name"], status, None, None, body, False, duplicate=True)
        st, detail = "note_added", f"outcome already recorded; note added to lead {client['id']}"
    whatsapp_utils.send_whatsapp_text(sender, reply)
    _log(session, message_id, sender, user["email"], st, detail, client["id"], body)
    logger.info("WhatsApp meeting reply from %s: %s", user["email"], detail)
    return {"handled": True, "status": st, "lead_id": client["id"], "entry_id": res["id"]}


def handle_message(session: Session, message_id: str, sender_digits: str, body: str) -> dict:
    """Process one incoming WhatsApp text. Returns {handled, status, ...}."""
    ensure_prospect_tables(session)
    ensure_intake_table(session)
    user = sender_user(session, sender_digits)
    if not user:
        # Clients and strangers write to this number too: their messages are neither stored nor answered.
        return {"handled": False, "status": "unknown_sender"}
    if not message_id:
        message_id = f"{sender_digits}:{hashlib.sha1((body or '').encode('utf-8')).hexdigest()[:16]}"
    claimed = session.exec(text(f"INSERT INTO {T_INTAKE} (message_id, sender) VALUES (:m, :s) ON CONFLICT (message_id) DO NOTHING RETURNING message_id"),
                           params={"m": message_id, "s": sender_digits}).first()
    session.commit()
    if not claimed:
        return {"handled": False, "status": "duplicate"}

    pending = _pending_get(session, sender_digits)
    # A reply to "Meeting over, how did it go?" is recorded as that meeting's outcome.
    prompts = [] if pending else reminders.open_prompts_for(session, sender_digits)
    if prompts and not _looks_like_new_lead(body, prompts):
        return _record_outcome_reply(session, user, message_id, sender_digits, body, prompts)
    if not looks_like_lead(body) and not pending:
        _log(session, message_id, sender_digits, user["email"], "ignored", "not a lead message", None, body)
        return {"handled": False, "status": "ignored", "reason": "not a lead message"}

    # A short reply after "what is the client's name?" completes (or cancels) the pending lead.
    if pending and not PHONE_RE.search(body or "") and not has_template_keys(body):
        if (body or "").strip(" .!").lower() in CANCEL_WORDS:
            _pending_set(session, sender_digits, None)
            whatsapp_utils.send_whatsapp_text(sender_digits, f"Okay, dropped.\n\n— {messages.BRAND}")
            _log(session, message_id, sender_digits, user["email"], "cancelled", "pending lead dropped", None, body)
            return {"handled": True, "status": "cancelled"}
        name = _guess_name(body) or re.sub(r"\s+", " ", (body or "").strip(" .,:;-\"'")).title()
        if 0 < len(name.split()) <= 5:
            status, detail, lead_id, reply = _create_or_note(session, user, {**pending, "name": name})
            _pending_set(session, sender_digits, None)
            whatsapp_utils.send_whatsapp_text(sender_digits, reply)
            _log(session, message_id, sender_digits, user["email"], status, detail, lead_id, body)
            return {"handled": True, "status": status, "lead_id": lead_id}

    fields = parse_lead(body)
    phone = _valid_phone(fields.get("contact"))
    name = (fields.get("name") or "").strip()
    if not phone:
        reply = messages.intake_error("I could not find a 10-digit mobile number in the message")
        whatsapp_utils.send_whatsapp_text(sender_digits, reply)
        _log(session, message_id, sender_digits, user["email"], "rejected", "phone missing", None, body)
        return {"handled": False, "status": "rejected", "reason": ["phone missing"]}
    if not name:
        _pending_set(session, sender_digits, {**fields, "phone": phone})
        whatsapp_utils.send_whatsapp_text(sender_digits, messages.intake_need_name(phone))
        _log(session, message_id, sender_digits, user["email"], "need_name", "asked the sender for the name", None, body)
        return {"handled": False, "status": "need_name"}
    fields["phone"] = phone
    status, detail, lead_id, reply = _create_or_note(session, user, fields)
    _pending_set(session, sender_digits, None)
    whatsapp_utils.send_whatsapp_text(sender_digits, reply)
    _log(session, message_id, sender_digits, user["email"], status, detail, lead_id, body)
    return {"handled": True, "status": status, "lead_id": lead_id}


# ----------------------------------------------------------------------------- polling fallback
def poll_seconds() -> int:
    """EVOLUTION_INTAKE_POLL_SECONDS: how often to pull new messages off the instance (0 / unset = off)."""
    try:
        return max(0, int(os.getenv("EVOLUTION_INTAKE_POLL_SECONDS") or 0))
    except ValueError:
        return 0


def _message_ts(rec) -> int:
    t = rec.get("messageTimestamp") or 0
    try:
        t = int(t)
    except (TypeError, ValueError):
        return 0
    return t // 1000 if t >= 10 ** 11 else t


def poll_recent(session: Session, since_ts: int) -> int:
    """Pull the newest messages from the instance and handle the incoming ones newer than since_ts
    (epoch seconds). Returns the newest timestamp seen. This is how the CRM gets leads when the
    webhook cannot reach it (a laptop) and a safety net beside the webhook on the server; the
    message-id log keeps the two from handling a message twice."""
    newest = since_ts
    for rec in whatsapp_utils.fetch_recent_messages():
        if not isinstance(rec, dict):
            continue
        t = _message_ts(rec)
        newest = max(newest, t)
        if t <= since_ts:
            continue
        for message_id, sender, body in extract_text_messages({"event": "messages.upsert", "data": rec}):
            try:
                handle_message(session, message_id, sender, body)
            except Exception:
                logger.exception("WhatsApp lead polling failed for message %s", message_id)
                session.rollback()
    return newest


def start_poller(engine) -> None:
    """Background thread polling every EVOLUTION_INTAKE_POLL_SECONDS (off when 0 or WhatsApp unconfigured)."""
    every = poll_seconds()
    if every <= 0 or not whatsapp_utils.is_configured():
        return
    every = max(5, every)

    def _loop():
        since = int(time.time()) - 10 * 60     # catch up on the last ten minutes after a restart
        while True:
            time.sleep(every)
            try:
                with Session(engine) as session:
                    newest = poll_recent(session, since)
                since = max(since, newest - 60)   # a minute of overlap; the message-id log de-duplicates
            except Exception:
                logger.exception("WhatsApp lead polling failed")

    threading.Thread(target=_loop, daemon=True, name="whatsapp-lead-poller").start()
    logger.info("WhatsApp lead polling every %s s", every)


# ----------------------------------------------------------------------------- Evolution payload
def extract_text_messages(payload) -> list:
    """[(message_id, sender_digits, text)] from an Evolution API webhook body (v1 and v2 shapes).
    Group chats and the instance's own outgoing messages are skipped."""
    out = []
    items = payload if isinstance(payload, list) else [payload]
    for item in items:
        if not isinstance(item, dict):
            continue
        event = str(item.get("event") or item.get("type") or "").lower().replace("_", ".")
        if event and "messages.upsert" not in event and "message" not in event:
            continue
        data = item.get("data", item)
        datas = data if isinstance(data, list) else [data]
        for d in datas:
            if not isinstance(d, dict):
                continue
            key = d.get("key") or {}
            jid = str(key.get("remoteJid") or d.get("remoteJid") or d.get("from") or "")
            if not jid or jid.endswith("@g.us") or key.get("fromMe"):
                continue
            if jid.endswith("@lid"):
                # Newer WhatsApp accounts chat under a "linked id"; the phone number travels alongside.
                jid = str(key.get("remoteJidAlt") or key.get("senderPn") or d.get("remoteJidAlt") or d.get("senderPn") or "")
                if not jid:
                    continue
            msg = d.get("message") or {}
            body = (msg.get("conversation") or (msg.get("extendedTextMessage") or {}).get("text")
                    or (msg.get("ephemeralMessage") or {}).get("message", {}).get("conversation")
                    or d.get("body") or d.get("text") or "")
            if not isinstance(body, str) or not body.strip():
                continue
            out.append((str(key.get("id") or d.get("id") or ""), _digits(jid.split("@")[0]), body.strip()))
    return out
