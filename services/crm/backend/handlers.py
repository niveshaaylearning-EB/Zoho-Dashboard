"""One canonical "Handled By" name per team member.

data_users.name holds a short first name ("Yugal"), while the AIF client data and most existing
leads use the full name ("Yugal Rathi"). Free-text entry produced variants of the same person
("yugal", "Yugal", "Yugal Rathi"), which showed up as separate handlers in the filters.

Canonical name = the e-mail's local part in title case when it has a dot (yugal.rathi ->
"Yugal Rathi", vidhya.sanwal -> "Vidhya Sanwal"), else data_users.name. Every Handled By value
is resolved to a user and stored under that name; values that match nobody are kept as typed.
"""
import logging
import re
from typing import Optional

from sqlmodel import Session, text

logger = logging.getLogger(__name__)

T_USERS = "dash_data.data_users"
T_CLIENTS = "dash_data.prospective_clients"


def canonical_name(email: str, name: Optional[str] = None) -> str:
    local = (email or "").split("@")[0].strip()
    parts = [p for p in re.split(r"[._]+", local) if p]
    if len(parts) >= 2 and all(p.isalpha() for p in parts):
        return " ".join(p.capitalize() for p in parts)
    return (name or "").strip() or local


def _key(s: str) -> str:
    return re.sub(r"\s+", " ", (s or "").strip().lower())


def directory(session: Session) -> list:
    """[{email, name, canonical}] for every account (all of them, so a name is never pinned on the wrong person)."""
    rows = session.exec(text(f"SELECT LOWER(email_id), name FROM {T_USERS}")).all()
    return [{"email": e, "name": n or "", "canonical": canonical_name(e, n)} for e, n in rows if e]


def _keys_for(u: dict) -> set:
    local = u["email"].split("@")[0]
    return {_key(u["canonical"]), _key(u["name"]), u["email"], local, _key(local.replace(".", " "))} - {""}


def _first(u: dict) -> set:
    return {_key(u["canonical"]).split(" ")[0], _key(u["name"]).split(" ")[0]} - {""}


def resolve(session: Session, value: Optional[str], owner_email: Optional[str] = None, users: Optional[list] = None) -> Optional[dict]:
    """The team member a Handled By value refers to, or None.

    Order: the lead's owner when the value names them (full name, first name or e-mail); an exact
    full name / account name / e-mail match; a bare first name that fits exactly one person.
    """
    v = _key(value)
    if not v:
        return None
    users = users if users is not None else directory(session)
    owner = (owner_email or "").strip().lower()
    for u in users:
        if u["email"] == owner and (v in _keys_for(u) or v in _first(u)):
            return u
    exact = [u for u in users if v in _keys_for(u)]
    if len(exact) == 1:
        return exact[0]
    if " " not in v:
        by_first = [u for u in users if v in _first(u)]
        if len(by_first) == 1:
            return by_first[0]
    return None


def canonical_for(session: Session, value: Optional[str], owner_email: Optional[str] = None) -> Optional[str]:
    """Canonical name for a typed / uploaded Handled By value; unmatched values are kept trimmed."""
    v = (value or "").strip()
    if not v:
        return None
    u = resolve(session, v, owner_email)
    return u["canonical"] if u else v


def name_for_user(email: str, name: Optional[str] = None) -> str:
    return canonical_name(email, name)


def emails_for_handler(session: Session, handled_by: Optional[str], owner_email: Optional[str] = None) -> set:
    u = resolve(session, handled_by, owner_email)
    return {u["email"]} if u else set()


def user_phone(session: Session, email: Optional[str]) -> Optional[str]:
    """The team member's WhatsApp number from data_users.mob (digits, India code added), or None."""
    if not email:
        return None
    try:
        row = session.exec(text(f"SELECT mob FROM {T_USERS} WHERE LOWER(email_id) = LOWER(:e) LIMIT 1"),
                           params={"e": email.strip()}).first()
    except Exception:
        session.rollback()
        return None
    digits = re.sub(r"\D", "", str(row[0] if row and row[0] else ""))
    if len(digits) == 10:
        digits = "91" + digits
    return digits if 11 <= len(digits) <= 15 else None


def contact_for(session: Session, handled_by: Optional[str], owner_email: Optional[str] = None,
                fallback_email: Optional[str] = None) -> dict:
    """{email, name, phone} of the RM a lead belongs to: the Handled By person when it resolves to
    a team member, else the lead's owner, else the given fallback (e.g. who booked the follow-up)."""
    u = resolve(session, handled_by, owner_email)
    email = u["email"] if u else ((owner_email or fallback_email or "").strip().lower())
    name = u["canonical"] if u else None
    if not name and email:
        row = session.exec(text(f"SELECT name FROM {T_USERS} WHERE LOWER(email_id) = :e LIMIT 1"), params={"e": email}).first()
        name = canonical_name(email, row[0] if row else None)
    return {"email": email, "name": name or (handled_by or "").strip() or "your relationship manager",
            "phone": user_phone(session, email)}


def normalize_existing(session: Session) -> int:
    """Rewrite stored Handled By values to the canonical name (idempotent; run at startup)."""
    users = directory(session)
    rows = session.exec(text(f"""
        SELECT handled_by, LOWER(COALESCE(owner_email, '')), COUNT(*) FROM {T_CLIENTS}
        WHERE COALESCE(TRIM(handled_by), '') <> '' GROUP BY 1, 2
    """)).all()
    changed = 0
    for value, owner, _n in rows:
        u = resolve(session, value, owner, users)
        if u and u["canonical"] != value:
            res = session.exec(text(f"""
                UPDATE {T_CLIENTS} SET handled_by = :new
                WHERE handled_by = :old AND LOWER(COALESCE(owner_email, '')) = :owner
            """), params={"new": u["canonical"], "old": value, "owner": owner})
            changed += res.rowcount or 0
            logger.info("Handled By %r -> %r (owner %s)", value, u["canonical"], owner or "-")
    session.commit()
    return changed
