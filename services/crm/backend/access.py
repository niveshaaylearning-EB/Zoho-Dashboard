"""Who may sign in to the Prospect Portal.

    admin / rm   always (role on dash_data.data_users)
    user         only when data_users.is_prospect is TRUE, which admins set from the AIF
                 dashboard's User Access page; the user must also be an AIF team member
    anyone else  no (PE-only accounts, unknown e-mails)

Nothing is granted inside the portal itself.
"""
from typing import Optional

from sqlmodel import Session, text

from auth_utils import normalize_role
from handlers import canonical_name

SCHEMA = "dash_data"
T_USERS = f"{SCHEMA}.data_users"

_ensured = False


def ensure_access_columns(session: Session) -> None:
    """The AIF dashboard adds this column too; both are idempotent."""
    global _ensured
    if _ensured:
        return
    session.exec(text(f"ALTER TABLE {T_USERS} ADD COLUMN IF NOT EXISTS is_prospect BOOLEAN DEFAULT FALSE"))
    session.commit()
    _ensured = True


def user_record(session: Session, email: str) -> Optional[dict]:
    ensure_access_columns(session)
    row = session.exec(text(
        f"SELECT email_id, role, name, COALESCE(is_aif, TRUE), COALESCE(is_prospect, FALSE) "
        f"FROM {T_USERS} WHERE LOWER(email_id) = LOWER(:e) LIMIT 1"
    ), params={"e": (email or "").strip()}).first()
    if not row:
        return None
    return {"email_id": row[0], "role": normalize_role(row[1]), "name": row[2], "is_aif": bool(row[3]), "is_prospect": bool(row[4])}


def login_allowed(session: Session, rec: dict) -> tuple:
    """(allowed, reason) for a user record from user_record()."""
    if rec["role"] in ("admin", "rm"):
        return True, "role"
    if not rec["is_aif"]:
        return False, "This account is not part of the AIF team."
    if rec["is_prospect"]:
        return True, "granted"
    return False, "Your account has no access to the Prospect Portal yet. Ask an admin to enable it from the AIF dashboard."


def team_users(session: Session) -> list:
    """AIF team members (for the lead-sharing picker)."""
    ensure_access_columns(session)
    rows = session.exec(text(f"""
        SELECT email_id, name, role, COALESCE(is_prospect, FALSE) FROM {T_USERS}
        WHERE COALESCE(is_aif, TRUE) = TRUE ORDER BY name NULLS LAST, email_id
    """)).all()
    return [{"email_id": e, "name": n, "handler_name": canonical_name(e, n), "role": normalize_role(r),
             "portal_access": normalize_role(r) in ("admin", "rm") or bool(p)}
            for e, n, r, p in rows]


# For now (one person on the CRM team) incoming leads are assigned on arrival to the CRM admin: website form
# submissions (routers/website_leads.py) and leads from the AIF team (routers/partner.py). Set to False to go
# back to assigning them by hand from the Website Leads / From AIF pages.
AUTO_ASSIGN = True


def auto_assignee(session: Session) -> Optional[dict]:
    """Who incoming leads go to: the CRM admin (role admin in the team list) when there is exactly one, else None."""
    if not AUTO_ASSIGN:
        return None
    admins = [u for u in team_users(session) if u["role"] == "admin" and u["portal_access"] and u.get("email_id")]
    return admins[0] if len(admins) == 1 else None
