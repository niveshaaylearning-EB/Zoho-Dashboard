"""Prospect tables (shared with the AIF dashboard's database) and the visibility rules.

Tables, all in schema dash_data:
    prospective_clients          one row per lead; owner_email = who created / uploaded it
    prospective_client_journey   follow-up history per lead (status, notes, date, 30-min slot,
                                 meeting mode and, for in-person meetings, the city / state / venue)
    prospective_access           owner -> grantee: the grantee may VIEW the owner's leads

Lead attributes added for the CRM:
    lead_type                Small HNI / Ultra HNI / Family Office / Affluent
    category_interest        equity baskets of interest, comma-separated (BASKETS below)
    lead_temperature         Hot / Warm / Cold
    professional_background  free text written by the RM (business / salaried, company, role ...)
    referred_by              who referred the lead (a person, partner, client ...), free text; tracked in Analytics
    created_at               when the lead entered the CRM (backfilled from the last-contact date)
    source                   portal / upload / whatsapp

Visibility: admins see every lead. Everyone else sees the leads they own plus the leads of
owners who granted them access. Editing a lead or adding follow-ups is owner-only (admins
excepted); granted users are view-only.
"""
import logging
import re
from typing import Optional

from fastapi import HTTPException
from sqlmodel import Session, text

logger = logging.getLogger(__name__)

SCHEMA = "dash_data"
T_CLIENTS = f"{SCHEMA}.prospective_clients"
T_JOURNEY = f"{SCHEMA}.prospective_client_journey"
T_ACCESS = f"{SCHEMA}.prospective_access"
T_USERS = f"{SCHEMA}.data_users"

# 30-minute slots from 10:00 to 19:00 -> starts 10:00 .. 18:30
SLOT_STARTS = [f"{h:02d}:{m:02d}" for h in range(10, 19) for m in (0, 30)]

# Statuses that CLOSE a lead: no follow-up date/slot, hidden from the default list.
# Closed: Confirmed (Subscribed), Not Interested, or handed over to the AIF team.
TRANSFERRED_AIF = "Transferred to AIF"
TERMINAL_STATUSES = {"Not Interested", "Subscribed", TRANSFERRED_AIF}
# What an RM records after a call or a meeting. (Older entries may carry NPC, Busy, Switch Off, Closed,
# Other: they still display, they are just no longer offered.)
OUTCOME_STATUSES = ["Interested", "Call Back", "Not Reachable", "Not Interested"]
# Kinds of journey entry: a meeting booked from the portal, a call the RM made and logged, the outcome
# recorded after a meeting, a plain note, and the two system entries (close / revive).
ENTRY_KINDS = {"meeting", "call", "outcome", "note", "close", "revive"}

# ---- option lists (the frontend mirrors these in lib/prospectiveOptions.js) ----
LEAD_TYPES = ["Small HNI", "Ultra HNI", "Family Office", "Affluent"]
# Niveshaay's equity baskets (smallcases). A lead may be interested in several: category_interest
# holds them comma-separated in this order, e.g. "Green Energy, IPO Basket".
BASKETS = ["Green Energy", "TechStack", "Trends Trilogy", "IPO Basket", "Consumer Trends", "Make in India",
           "Mid & Small Cap"]
CATEGORIES = BASKETS  # the field kept its old name (category_interest / 'categories' in the API)
TEMPERATURES = ["Hot", "Warm", "Cold"]
MEETING_MODES = ["Call", "Online", "In-Person"]

_ensured = False


def _norm(s) -> str:
    return re.sub(r"[^a-z0-9]+", " ", str(s or "").lower()).strip()


def norm_choice(value, options: list, aliases: Optional[dict] = None) -> Optional[str]:
    """Case/spacing-insensitive match of a typed value to one of the fixed options, or None."""
    v = _norm(value)
    if not v:
        return None
    if aliases:
        for alias, target in aliases.items():
            if v == _norm(alias):
                return target
    for opt in options:
        if v == _norm(opt):
            return opt
    return None


# Ways people write each basket. FREE_TEXT_ALIASES are the ones specific enough to spot inside a
# sentence ("runs a tech company" must not become TechStack); the rest only count in a basket field.
FREE_TEXT_ALIASES = {
    "green energy": "Green Energy", "renewable energy": "Green Energy",
    "techstack": "TechStack", "tech stack": "TechStack",
    "trends trilogy": "Trends Trilogy", "trend trilogy": "Trends Trilogy", "trilogy": "Trends Trilogy",
    "ipo basket": "IPO Basket", "ipo portfolio": "IPO Basket",
    "consumer trends": "Consumer Trends", "consumer trend": "Consumer Trends", "consumption basket": "Consumer Trends",
    "make in india": "Make in India",
    "mid and small cap": "Mid & Small Cap", "mid small cap": "Mid & Small Cap", "mid small": "Mid & Small Cap",
    "midsmall": "Mid & Small Cap", "small and mid cap": "Mid & Small Cap", "small mid cap": "Mid & Small Cap",
}
BASKET_ALIASES = {
    **FREE_TEXT_ALIASES,
    "green": "Green Energy", "renewable": "Green Energy", "tech": "TechStack", "technology": "TechStack",
    "ipo": "IPO Basket", "consumer": "Consumer Trends", "consumption": "Consumer Trends", "mii": "Make in India",
    "manufacturing": "Make in India", "msc": "Mid & Small Cap", "midcap": "Mid & Small Cap", "smallcap": "Mid & Small Cap",
}
# Words that may surround a basket name (as smallcase writes them) and carry no meaning of their own.
_BASKET_FILLER = {"and", "or", "basket", "baskets", "portfolio", "portfolios", "smallcase", "smallcases", "theme",
                  "fundamental", "niveshaay", "focused", "the", "also", "plus", "with"}


def _scan_baskets(value, aliases: dict):
    """(baskets found, words left over) in a value, a list of values, or free text."""
    items = value if isinstance(value, (list, tuple)) else [value]
    s = " " + "  ".join(_norm(x) for x in items) + " "
    found = set()
    keys = sorted({**{_norm(b): b for b in BASKETS}, **{_norm(k): v for k, v in aliases.items()}}.items(),
                  key=lambda kv: len(kv[0]), reverse=True)
    for alias, target in keys:
        pat = f" {alias} "
        while pat in s:
            found.add(target)
            s = s.replace(pat, " ", 1)
    return found, [w for w in s.split() if w not in _BASKET_FILLER]


def _basket_text(found) -> Optional[str]:
    return ", ".join(b for b in BASKETS if b in found) or None


def norm_baskets(value) -> Optional[str]:
    """A basket field ("green, ipo", "Green Energy; TechStack", ["IPO Basket"]) -> "Green Energy, IPO
    Basket"; None when it is blank or names something that is not one of the baskets."""
    found, leftover = _scan_baskets(value, BASKET_ALIASES)
    return None if leftover else _basket_text(found)


def find_baskets(text_value) -> Optional[str]:
    """Baskets mentioned anywhere in free text (WhatsApp leads), by their specific names only."""
    found, _ = _scan_baskets(text_value, FREE_TEXT_ALIASES)
    return _basket_text(found)
TYPE_ALIASES = {
    "small": "Small HNI", "small hni": "Small HNI", "hni": "Small HNI",
    "ultra": "Ultra HNI", "ultra hni": "Ultra HNI", "uhni": "Ultra HNI",
    "family": "Family Office", "family office": "Family Office", "fo": "Family Office",
    "affluent": "Affluent", "mass affluent": "Affluent",
}
MODE_ALIASES = {
    "phone": "Call", "call": "Call", "telephonic": "Call",
    "online": "Online", "video": "Online", "virtual": "Online", "zoom": "Online", "google meet": "Online", "meet": "Online",
    "offline": "In-Person", "physical": "In-Person", "in person": "In-Person", "inperson": "In-Person",
    "face to face": "In-Person", "visit": "In-Person", "office": "In-Person",
}


def norm_category(v):
    return norm_baskets(v)


def norm_lead_type(v):
    return norm_choice(v, LEAD_TYPES, TYPE_ALIASES)


def norm_temperature(v):
    return norm_choice(v, TEMPERATURES)


def norm_mode(v):
    return norm_choice(v, MEETING_MODES, MODE_ALIASES)


def ensure_prospect_tables(session: Session) -> None:
    """Idempotent DDL; the same statements the AIF dashboard used to run, plus the CRM columns."""
    global _ensured
    if _ensured:
        return
    try:
        session.exec(text(f"""
            CREATE TABLE IF NOT EXISTS {T_CLIENTS} (
                id SERIAL PRIMARY KEY,
                name TEXT NOT NULL,
                contact TEXT,
                email TEXT,
                city TEXT,
                state TEXT,
                handled_by TEXT,
                remarks TEXT,
                last_contact_date_time TIMESTAMP,
                profile TEXT,
                follow_up_reminder DATE,
                action TEXT,
                meeting_type TEXT,
                owner_email TEXT
            );
        """))
        for col, typ in (("action", "TEXT"), ("meeting_type", "TEXT"), ("owner_email", "TEXT"),
                         ("lead_type", "TEXT"), ("category_interest", "TEXT"), ("lead_temperature", "TEXT"),
                         ("professional_background", "TEXT"), ("source", "TEXT"), ("created_at", "TIMESTAMP"),
                         ("expected_investment_date", "DATE"), ("referred_by", "TEXT")):
            session.exec(text(f"ALTER TABLE {T_CLIENTS} ADD COLUMN IF NOT EXISTS {col} {typ}"))
        # created_at: backfill existing rows from the last-contact date (or the first follow-up),
        # then make it default to NOW() for everything added from here on.
        first_followup = (f"(SELECT MIN(j.created_at) FROM {T_JOURNEY} j WHERE j.client_id = t.id)"
                          if _table_exists(session, T_JOURNEY) else "NULL")
        # The first follow-up is the earliest trace of a lead; last_contact_date_time moves forward
        # with every follow-up, so it only serves leads that never had one.
        session.exec(text(f"""
            UPDATE {T_CLIENTS} t SET created_at = COALESCE({first_followup}, t.last_contact_date_time, NOW())
            WHERE t.created_at IS NULL
        """))
        session.exec(text(f"ALTER TABLE {T_CLIENTS} ALTER COLUMN created_at SET DEFAULT NOW()"))
        for idx, col in (("idx_prospective_clients_city", "city"), ("idx_prospective_clients_state", "state"),
                         ("idx_prospective_clients_handled_by", "handled_by"), ("idx_pc_created_at", "created_at"),
                         ("idx_pc_temperature", "lead_temperature")):
            session.exec(text(f"CREATE INDEX IF NOT EXISTS {idx} ON {T_CLIENTS} ({col})"))
        session.exec(text(f"CREATE INDEX IF NOT EXISTS idx_pc_owner ON {T_CLIENTS} (LOWER(owner_email))"))

        session.exec(text(f"""
            CREATE TABLE IF NOT EXISTS {T_JOURNEY} (
                id SERIAL PRIMARY KEY,
                client_id INTEGER NOT NULL,
                follow_up_status TEXT,
                message TEXT NOT NULL,
                follow_up_date DATE,
                time_slot TEXT,
                created_by TEXT,
                created_at TIMESTAMP DEFAULT NOW()
            );
        """))
        for col, typ in (("meeting_mode", "TEXT"), ("meeting_city", "TEXT"), ("meeting_state", "TEXT"),
                         ("meeting_venue", "TEXT"), ("meeting_link", "TEXT"), ("client_notified_at", "TIMESTAMP"),
                         ("entry_kind", "TEXT"), ("outcome_for", "INTEGER"), ("lead_temperature", "TEXT"),
                         ("expected_investment_date", "DATE")):
            session.exec(text(f"ALTER TABLE {T_JOURNEY} ADD COLUMN IF NOT EXISTS {col} {typ}"))
        session.exec(text(f"CREATE INDEX IF NOT EXISTS idx_pcj_client ON {T_JOURNEY} (client_id)"))
        session.exec(text(f"CREATE INDEX IF NOT EXISTS idx_pcj_outcome_for ON {T_JOURNEY} (outcome_for)"))
        session.exec(text(f"CREATE INDEX IF NOT EXISTS idx_pcj_date_slot ON {T_JOURNEY} (follow_up_date, time_slot)"))
        session.exec(text(f"CREATE INDEX IF NOT EXISTS idx_pcj_mode ON {T_JOURNEY} (meeting_mode)"))
        # "The lead's latest entry / status" (latest_status_expr and friends) runs for every lead on every
        # list, tile and chart: this lets each one be a single index lookup instead of a sort.
        session.exec(text(f"CREATE INDEX IF NOT EXISTS idx_pcj_client_latest ON {T_JOURNEY} (client_id, created_at DESC, id DESC)"))

        session.exec(text(f"""
            CREATE TABLE IF NOT EXISTS {T_ACCESS} (
                id SERIAL PRIMARY KEY,
                owner_email TEXT NOT NULL,
                grantee_email TEXT NOT NULL,
                created_at TIMESTAMP DEFAULT NOW()
            );
        """))
        session.exec(text(f"CREATE UNIQUE INDEX IF NOT EXISTS uq_pca_owner_grantee ON {T_ACCESS} (LOWER(owner_email), LOWER(grantee_email))"))
        # The field now holds equity baskets; the AIF categories it used to hold mean nothing here.
        session.exec(text(f"UPDATE {T_CLIENTS} SET category_interest = NULL "
                          f"WHERE category_interest IN ('Category II', 'Category III', 'Both')"))
        session.commit()
        _ensured = True
    except Exception:
        logger.exception("ensure_prospect_tables failed")
        session.rollback()


def _table_exists(session: Session, qualified: str) -> bool:
    try:
        return bool(session.exec(text("SELECT to_regclass(:t) IS NOT NULL"), params={"t": qualified}).one()[0])
    except Exception:
        session.rollback()
        return False


# ---- the two derived facts every screen needs, as SQL fragments (alias = the clients table alias) ----

def latest_status_expr(alias: str = "t") -> str:
    """The lead's current status: the newest journey entry that carries one (a booking or a plain
    note leaves the status as it was)."""
    return (f"(SELECT j.follow_up_status FROM {T_JOURNEY} j WHERE j.client_id = {alias}.id "
            f"AND COALESCE(j.follow_up_status, '') <> '' ORDER BY j.created_at DESC, j.id DESC LIMIT 1)")


PENDING_FOLLOWUP_WHERE = (f"j.follow_up_date IS NOT NULL "
                          f"AND NOT EXISTS (SELECT 1 FROM {T_JOURNEY} o WHERE o.outcome_for = j.id)")


def next_followup_expr(alias: str = "t") -> str:
    """'YYYY-MM-DD HH:MM|Mode|kind' (time blank for a date-only call-back) of the lead's pending follow-up:
    the newest dated entry whose outcome has not been recorded yet. kind 'close' = a follow-up set when the
    lead was confirmed or marked not interested (it stays live although the lead is closed)."""
    return (f"(SELECT j.follow_up_date::text || ' ' || COALESCE(j.time_slot, '') || '|' || COALESCE(j.meeting_mode, 'Call') "
            f"|| '|' || COALESCE(j.entry_kind, '') "
            f"FROM {T_JOURNEY} j WHERE j.client_id = {alias}.id AND {PENDING_FOLLOWUP_WHERE} "
            f"ORDER BY j.created_at DESC, j.id DESC LIMIT 1)")


def pending_kind_expr(alias: str = "t") -> str:
    """entry_kind of the lead's pending follow-up. A closed lead's follow-up counts (due today, overdue, the
    daily plan) only when this is 'close': one asked for when the lead was closed, not a meeting left open."""
    return (f"(SELECT j.entry_kind FROM {T_JOURNEY} j WHERE j.client_id = {alias}.id AND {PENDING_FOLLOWUP_WHERE} "
            f"ORDER BY j.created_at DESC, j.id DESC LIMIT 1)")


def sync_follow_up_reminder(session: Session, client_id: int) -> None:
    """Keep clients.follow_up_reminder (what Due today / Overdue count) equal to the pending follow-up's date."""
    session.exec(text(f"""
        UPDATE {T_CLIENTS} t SET follow_up_reminder = (
            SELECT j.follow_up_date FROM {T_JOURNEY} j WHERE j.client_id = t.id AND {PENDING_FOLLOWUP_WHERE}
            ORDER BY j.created_at DESC, j.id DESC LIMIT 1)
        WHERE t.id = :c
    """), params={"c": client_id})


def accessible_owner_emails(session: Session, user: dict):
    """Owner e-mails (lower-case) whose leads this user may see; None = unrestricted (admin)."""
    if user.get("role") == "admin":
        return None
    me = (user.get("email_id") or "").strip().lower()
    owners = {me}
    try:
        rows = session.exec(text(f"SELECT owner_email FROM {T_ACCESS} WHERE LOWER(grantee_email) = :g"),
                            params={"g": me}).all()
        owners.update((r[0] or "").strip().lower() for r in rows)
    except Exception:
        logger.exception("Failed to read prospect access grants")
        session.rollback()
    return sorted(o for o in owners if o)


def require_client_access(session: Session, user: dict, client_row: dict) -> None:
    """404 (not 403) so the existence of inaccessible leads is not leaked."""
    owners = accessible_owner_emails(session, user)
    if owners is None:
        return
    owner = (client_row.get("owner_email") or "").strip().lower()
    if not owner or owner not in owners:
        raise HTTPException(status_code=404, detail="Prospective lead not found")


def require_client_owner(session: Session, user: dict, client_row: dict) -> None:
    """Editing (details or follow-ups) is owner-only; granted users are view-only."""
    require_client_access(session, user, client_row)
    if user.get("role") == "admin":
        return
    me = (user.get("email_id") or "").strip().lower()
    if (client_row.get("owner_email") or "").strip().lower() != me:
        raise HTTPException(status_code=403, detail="Only the owner of this lead can edit it")


def slot_label(start: str) -> str:
    """'14:30' -> '2:30–3:00 PM'."""
    h, m = map(int, start.split(":"))
    end_h, end_m = (h, 30) if m == 0 else (h + 1, 0)

    def fmt(hh, mm):
        ampm = "AM" if hh < 12 else "PM"
        return f"{hh % 12 or 12}:{mm:02d}", ampm

    s_txt, s_ap = fmt(h, m)
    e_txt, e_ap = fmt(end_h, end_m)
    return f"{s_txt}–{e_txt} {e_ap}" if s_ap == e_ap else f"{s_txt} {s_ap}–{e_txt} {e_ap}"


def slot_start_label(start: str) -> str:
    """'14:30' -> '2:30 PM' (the start time only, for messages to the client)."""
    h, m = map(int, start.split(":"))
    return f"{h % 12 or 12}:{m:02d} {'AM' if h < 12 else 'PM'}"


# Placeholder text that uploaded sheets carry for "nothing" ("Nill", "N/A", "-"): stored and shown as blank.
PLACEHOLDERS = {"nil", "nill", "nil.", "nill.", "nill nill", "n/a", "na", "n.a", "n.a.", "none", "null", "nan", "nat",
                "-", "--", ".", "x", "xx", "not available", "not applicable"}


def clean_text(val) -> Optional[str]:
    """Trimmed text, or None when blank or a placeholder."""
    if val is None:
        return None
    s = str(val).strip()
    return None if not s or s.lower() in PLACEHOLDERS else s


CLIENT_COLS = ("id, name, contact, email, city, state, handled_by, remarks, owner_email, lead_type, "
               "category_interest, lead_temperature, professional_background, created_at, source, expected_investment_date, referred_by")


def client_row(session: Session, client_id: int):
    return session.exec(text(f"SELECT {CLIENT_COLS} FROM {T_CLIENTS} WHERE id = :id"),
                        params={"id": client_id}).mappings().first()
