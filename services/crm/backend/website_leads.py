"""Website leads: submissions from the website's Zoho Forms, received in real time.

Every form on the website posts to the dashboard's public webhook (apps/api routes/zohoForms.ts:
POST /api/webhooks/zoho-forms, secret key required), which forwards it here. Forms differ in their
fields, so a submission is stored as it came (all fields, JSON) plus the fields the CRM works with,
picked out by name whatever the form calls them:

    form id / form name / submission id / submitted at
    name (or first + last name), e-mail, mobile, company, city
    tracking: utm_source / utm_medium / utm_campaign / utm_term / utm_content, referrer, page

A submission is unique per (form id, submission id): the same submission sent twice is stored once.
When a form sends no submission id, a fingerprint of the form and its answers stands in for it.

Submissions are not CRM leads yet: they wait on the Website Leads page, where the admin assigns each
to an RM (it becomes their lead, source 'website', with every answer in its journey), adds it to the
lead we already have for that person, or ignores it (spam / tests).

Table dash_data.website_leads.
"""
import hashlib
import json
import logging
import os
import re
from datetime import datetime, timedelta, timezone
from typing import Optional
from urllib.parse import parse_qsl

from sqlmodel import Session, text

from prospect_db import SCHEMA, T_CLIENTS, clean_text

logger = logging.getLogger(__name__)

T_WEB = f"{SCHEMA}.website_leads"
SOURCE = "website"                 # prospective_clients.source of a lead made from a submission
MAX_FIELDS = 200
MAX_KEY = 200
MAX_VALUE = 10000
STATUSES = ("new", "assigned", "merged", "ignored")
IST = timezone(timedelta(hours=5, minutes=30))

table_ready = False


# ----------------------------------------------------------------------------- the secret
def secret() -> str:
    return (os.getenv("ZOHO_FORMS_WEBHOOK_SECRET") or "").strip()


def enabled() -> bool:
    """A secret short enough to guess counts as none: the webhook stays shut."""
    return len(secret()) >= 32


def secret_ok(supplied: Optional[str]) -> bool:
    import hmac
    if not enabled():
        return False
    return hmac.compare_digest(secret().encode(), (supplied or "").strip().encode())


# ----------------------------------------------------------------------------- table
def ensure_table(session: Session) -> None:
    global table_ready
    if table_ready:
        return
    try:
        session.exec(text(f"""
            CREATE TABLE IF NOT EXISTS {T_WEB} (
                id SERIAL PRIMARY KEY,
                form_id TEXT NOT NULL,
                form_name TEXT,
                submission_id TEXT NOT NULL,
                submitted_at TIMESTAMP,              -- when the visitor submitted (from the form, India time)
                submitted_at_raw TEXT,               -- as the form sent it
                received_at TIMESTAMP NOT NULL DEFAULT NOW(),
                name TEXT,
                email TEXT,
                mobile TEXT,
                company TEXT,
                city TEXT,
                utm_source TEXT,
                utm_medium TEXT,
                utm_campaign TEXT,
                utm_term TEXT,
                utm_content TEXT,
                referrer TEXT,
                page_url TEXT,
                fields JSON NOT NULL DEFAULT '{{}}'::json,     -- every answer, label -> text, in the form's order
                raw JSON,                                     -- the payload exactly as received
                status TEXT NOT NULL DEFAULT 'new',           -- new / assigned / merged / ignored
                client_id INTEGER,                            -- the CRM lead it became (or was added to)
                match_client_id INTEGER,                      -- a lead we already had with the same phone / e-mail
                assigned_to TEXT,
                assigned_by TEXT,
                assigned_at TIMESTAMP,
                updated_at TIMESTAMP DEFAULT NOW()
            )
        """))
        session.exec(text(f"CREATE UNIQUE INDEX IF NOT EXISTS uq_wl_form_submission ON {T_WEB} (form_id, submission_id)"))
        session.exec(text(f"CREATE INDEX IF NOT EXISTS idx_wl_received ON {T_WEB} (received_at)"))
        session.exec(text(f"CREATE INDEX IF NOT EXISTS idx_wl_status ON {T_WEB} (status)"))
        session.exec(text(f"CREATE INDEX IF NOT EXISTS idx_wl_client ON {T_WEB} (client_id)"))
        # Entries brought in from a Zoho Forms export (Import past entries) rather than the webhook.
        session.exec(text(f"ALTER TABLE {T_WEB} ADD COLUMN IF NOT EXISTS imported_at TIMESTAMP"))
        session.commit()
        table_ready = True
    except Exception:
        session.rollback()
        logger.exception("Could not create %s", T_WEB)


# ----------------------------------------------------------------------------- reading a submission
class Invalid(ValueError):
    """The payload cannot be stored (the message is safe to return to the sender)."""


def parse_body(body: bytes, content_type: str) -> dict:
    """JSON object, or form-encoded fields (Zoho Forms can send either)."""
    if not body or not body.strip():
        raise Invalid("Empty body")
    ct = (content_type or "").split(";")[0].strip().lower()
    if ct == "application/x-www-form-urlencoded":
        try:
            pairs = parse_qsl(body.decode("utf-8"), keep_blank_values=True, max_num_fields=MAX_FIELDS + 10)
        except (UnicodeDecodeError, ValueError):
            raise Invalid("The form data could not be read")
        out: dict = {}
        for k, v in pairs:
            out[k] = [*out[k], v] if isinstance(out.get(k), list) else ([out[k], v] if k in out else v)
        return out
    try:
        data = json.loads(body)
    except (UnicodeDecodeError, ValueError):
        raise Invalid("The body is not valid JSON")
    if not isinstance(data, dict):
        raise Invalid("The JSON must be an object of field names and values")
    # Some senders wrap the answers: {"data": {...}} / {"fields": {...}} / {"entry": {...}}.
    for wrap in ("data", "fields", "entry", "submission", "response"):
        inner = data.get(wrap)
        if isinstance(inner, dict) and len(data) <= 6:
            return {**{k: v for k, v in data.items() if k != wrap}, **inner}
    return data


def _key(k) -> str:
    return re.sub(r"[^a-z0-9]", "", str(k).lower())


def _text(v) -> str:
    """Any answer as text: lists (checkboxes) joined, objects (name / address parts) joined in order."""
    if v is None:
        return ""
    if isinstance(v, bool):
        return "Yes" if v else "No"
    if isinstance(v, (int, float)):
        return str(v)
    if isinstance(v, list):
        return ", ".join(t for t in (_text(x) for x in v) if t)
    if isinstance(v, dict):
        return " ".join(t for t in (_text(x) for x in v.values()) if t)
    return str(v).strip()


ALIASES = {
    "form_id": ("formid", "formlinkname", "formlink", "formkey", "formuid"),
    "form_name": ("formname", "formtitle", "formdisplayname"),
    "submission_id": ("submissionid", "entryid", "recordid", "uniqueid", "responseid", "zfentryid", "zfrecordid", "id", "entryno"),
    "submitted_at": ("submissiondate", "submittedat", "submittedon", "submittedtime", "submissiontime", "addedtime", "createdtime",
                     "datesubmitted", "timestamp"),
    "name": ("name", "fullname", "yourname", "contactname", "clientname", "applicantname", "investorname", "customername"),
    "first_name": ("firstname", "fname", "givenname", "namefirst"),
    "last_name": ("lastname", "lname", "surname", "familyname", "namelast"),
    "email": ("email", "emailid", "emailaddress", "youremail", "mail", "emailaddr", "workemail"),
    "mobile": ("mobile", "mobilenumber", "mobileno", "phone", "phonenumber", "phoneno", "contactnumber", "contactno", "whatsapp",
               "whatsappnumber", "whatsappno", "cell", "cellphone", "telephone"),
    "company": ("company", "companyname", "organisation", "organization", "organisationname", "organizationname", "firm", "firmname",
                "business", "businessname"),
    "city": ("city", "yourcity", "town", "location"),
    "utm_source": ("utmsource",), "utm_medium": ("utmmedium",), "utm_campaign": ("utmcampaign",),
    "utm_term": ("utmterm",), "utm_content": ("utmcontent",),
    "referrer": ("referrer", "referrername", "referer", "referrerurl", "httpreferrer"),
    "page_url": ("pageurl", "formurl", "sourceurl", "landingpage", "landingpageurl", "pagelink"),
}
LOOKUP = {alias: field for field, aliases in ALIASES.items() for alias in aliases}
EMAIL_RE = re.compile(r"^[^@\s]{1,64}@[^@\s]{1,255}\.[A-Za-z]{2,}$")


def _parse_time(raw: str) -> Optional[datetime]:
    """A submission time in the usual Zoho / ISO shapes -> naive India time; None when unreadable."""
    s = (raw or "").strip()
    if not s:
        return None
    if re.fullmatch(r"\d{10}(\d{3})?", s):          # epoch seconds / milliseconds
        n = int(s)
        return datetime.fromtimestamp(n / 1000 if len(s) == 13 else n, tz=IST).replace(tzinfo=None)
    try:
        dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
        return dt.astimezone(IST).replace(tzinfo=None) if dt.tzinfo else dt
    except ValueError:
        pass
    for fmt in ("%d-%b-%Y %H:%M:%S", "%d-%b-%Y %H:%M", "%d-%b-%Y", "%d/%m/%Y %H:%M:%S", "%d/%m/%Y %H:%M", "%d/%m/%Y",
                "%d-%m-%Y %H:%M:%S", "%d-%m-%Y %H:%M", "%d-%m-%Y", "%b %d, %Y %I:%M %p", "%d %b %Y %I:%M %p", "%d %b %Y"):
        try:
            return datetime.strptime(s, fmt)
        except ValueError:
            continue
    return None


def normalize(payload: dict, form_hint: Optional[str] = None, form_name_hint: Optional[str] = None) -> dict:
    """The columns of one submission, picked out of whatever fields the form sent."""
    if len(payload) > MAX_FIELDS:
        raise Invalid(f"Too many fields (at most {MAX_FIELDS})")
    picked: dict = {}
    fields: dict = {}
    for k, v in payload.items():
        label = str(k).strip()[:MAX_KEY]
        if not label:
            continue
        val = _text(v)[:MAX_VALUE]
        target = LOOKUP.get(_key(label))
        if target and target not in picked and val:
            picked[target] = val
            if isinstance(v, dict) and target == "name":       # Zoho's Name field: {first_name, last_name, ...}
                parts = {_key(a): _text(b) for a, b in v.items()}
                full = " ".join(x for x in (parts.get("firstname"), parts.get("lastname")) if x)
                if full:
                    picked["name"] = full
        if target in ("form_id", "form_name", "submission_id", "submitted_at"):
            continue                                            # kept in their own columns
        if val:
            fields[label] = val
    # Nothing called e-mail / mobile: any answer that is clearly one.
    if "email" not in picked:
        picked["email"] = next((v for v in fields.values() if EMAIL_RE.match(v)), "")
    if "mobile" not in picked:
        picked["mobile"] = next((v for k, v in fields.items() if re.search(r"phone|mobile|whatsapp|contact", k, re.I)
                                 and len(re.sub(r"\D", "", v)) >= 8), "")
    if "name" not in picked:
        picked["name"] = " ".join(x for x in (picked.get("first_name"), picked.get("last_name")) if x)
    if not fields:
        raise Invalid("The submission has no answers")

    form_id = clean_text(form_hint) or clean_text(picked.get("form_id")) or ""
    form_name = clean_text(picked.get("form_name")) or clean_text(form_name_hint) or ""
    if not form_id:
        form_id = re.sub(r"[^a-z0-9]+", "-", form_name.lower()).strip("-") or "unknown-form"
    form_id = form_id[:120]
    submission_id = clean_text(picked.get("submission_id"))
    if not submission_id:
        canon = json.dumps(payload, sort_keys=True, ensure_ascii=False, default=str)
        submission_id = "fp-" + hashlib.sha256(f"{form_id}|{canon}".encode()).hexdigest()[:40]
        logger.info("Website form %s sent no submission id; using a fingerprint of its answers", form_id)
    email = (picked.get("email") or "").strip()
    email = email.lower()[:200] if EMAIL_RE.match(email) else None
    mobile = re.sub(r"[^\d+]", "", picked.get("mobile") or "")[:20] or None
    raw_time = (picked.get("submitted_at") or "")[:60]

    def short(k, n=300):
        return (clean_text(picked.get(k)) or None) and clean_text(picked.get(k))[:n]

    return {
        "form_id": form_id, "form_name": form_name[:200] or form_id, "submission_id": submission_id[:200],
        "submitted_at": _parse_time(raw_time), "submitted_at_raw": raw_time or None,
        "name": short("name", 200), "email": email, "mobile": mobile, "company": short("company", 200), "city": short("city", 120),
        "utm_source": short("utm_source", 200), "utm_medium": short("utm_medium", 200), "utm_campaign": short("utm_campaign", 200),
        "utm_term": short("utm_term", 200), "utm_content": short("utm_content", 200),
        "referrer": short("referrer", 1000), "page_url": short("page_url", 1000), "fields": fields,
    }


def digits10(phone: Optional[str]) -> str:
    d = re.sub(r"\D", "", phone or "")
    return d[-10:] if len(d) >= 10 else ""


def find_match(session: Session, mobile: Optional[str], email: Optional[str]) -> Optional[int]:
    """A CRM lead we already have with the same phone (last 10 digits) or e-mail."""
    p, e = digits10(mobile), (email or "").lower()
    conds, params = [], {}
    if p:
        conds.append("RIGHT(REGEXP_REPLACE(COALESCE(contact, ''), '[^0-9]', '', 'g'), 10) = :p")
        params["p"] = p
    if e:
        conds.append("LOWER(TRIM(COALESCE(email, ''))) = :e")
        params["e"] = e
    if not conds:
        return None
    row = session.exec(text(f"SELECT id FROM {T_CLIENTS} WHERE {' OR '.join(conds)} ORDER BY id DESC LIMIT 1"), params=params).first()
    return row[0] if row else None


def _seen_before(session: Session, rec: dict) -> Optional[int]:
    """An imported entry we already hold (e.g. it also came through the webhook): same form, same submission
    time to the second, and the same e-mail or phone."""
    if not rec["submitted_at"] or not (rec["email"] or digits10(rec["mobile"])):
        return None
    conds, params = [], {"f": rec["form_id"], "t": rec["submitted_at"]}
    if rec["email"]:
        conds.append("LOWER(COALESCE(email, '')) = :e")
        params["e"] = rec["email"]
    if digits10(rec["mobile"]):
        conds.append("RIGHT(REGEXP_REPLACE(COALESCE(mobile, ''), '[^0-9]', '', 'g'), 10) = :p")
        params["p"] = digits10(rec["mobile"])
    row = session.exec(text(f"""
        SELECT id FROM {T_WEB} WHERE form_id = :f AND date_trunc('second', submitted_at) = date_trunc('second', CAST(:t AS TIMESTAMP))
          AND ({' OR '.join(conds)}) LIMIT 1
    """), params=params).first()
    return row[0] if row else None


def store(session: Session, payload: dict, form_hint: Optional[str], form_name_hint: Optional[str],
          imported: bool = False) -> tuple:
    """Save one submission. Returns (row id, created: bool); created is False for a duplicate.
    imported: from a Zoho Forms export; dated when it was submitted, and skipped when we already hold it."""
    rec = normalize(payload, form_hint, form_name_hint)
    existing = session.exec(text(f"SELECT id FROM {T_WEB} WHERE form_id = :f AND submission_id = :s"),
                            params={"f": rec["form_id"], "s": rec["submission_id"]}).first()
    if existing:
        return existing[0], False
    if imported:
        seen = _seen_before(session, rec)
        if seen:
            return seen, False
    match = find_match(session, rec["mobile"], rec["email"])
    raw = json.dumps(payload, ensure_ascii=False, default=str)
    if len(raw) > 200_000:
        raw = json.dumps({"_truncated": True}, ensure_ascii=False)
    try:
        row_id = session.exec(text(f"""
            INSERT INTO {T_WEB} (form_id, form_name, submission_id, submitted_at, submitted_at_raw, name, email, mobile, company, city,
                                 utm_source, utm_medium, utm_campaign, utm_term, utm_content, referrer, page_url, fields, raw,
                                 match_client_id, received_at, imported_at)
            VALUES (:form_id, :form_name, :submission_id, :submitted_at, :submitted_at_raw, :name, :email, :mobile, :company, :city,
                    :utm_source, :utm_medium, :utm_campaign, :utm_term, :utm_content, :referrer, :page_url,
                    CAST(:fields AS JSON), CAST(:raw AS JSON), :match,
                    COALESCE(CAST(:recv AS TIMESTAMP), NOW()), CASE WHEN :imp THEN NOW() END)
            ON CONFLICT (form_id, submission_id) DO NOTHING
            RETURNING id
        """), params={**rec, "fields": json.dumps(rec["fields"], ensure_ascii=False), "raw": raw, "match": match,
                      "recv": rec["submitted_at"] if imported else None, "imp": bool(imported)}).first()
        session.commit()
    except Exception:
        session.rollback()
        raise
    if row_id is None:          # sent twice at the same moment: the other copy won
        again = session.exec(text(f"SELECT id FROM {T_WEB} WHERE form_id = :f AND submission_id = :s"),
                             params={"f": rec["form_id"], "s": rec["submission_id"]}).first()
        return (again[0] if again else None), False
    return row_id[0], True


def answers_text(fields: dict, limit: int = 6000) -> str:
    """Every answer as 'Label: value' lines, for the lead's journey note."""
    out = "\n".join(f"{k}: {v}" for k, v in (fields or {}).items())
    return out[:limit]
