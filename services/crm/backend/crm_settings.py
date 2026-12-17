"""Settings the CRM admin changes from the dashboard itself, kept in dash_data.crm_settings (one row per setting).

Today: aif_transfer_emails, who gets the e-mail with a lead's details and history when it is transferred to AIF.
The Transfer to AIF box lists these addresses (ticked); the person transferring can untick some or add others for
that one transfer, and an admin can save the list for next time.

A list saved here wins; until one is saved, the server setting (AIF_TEAM_EMAIL) is used, then the built-in default.
Only addresses on the company's own e-mail domain are accepted, so lead details never go outside the company.
"""
import json
import logging
import os
import re
import threading
import time
from typing import Optional

from sqlmodel import Session, text

from prospect_db import SCHEMA

logger = logging.getLogger(__name__)

T_SETTINGS = f"{SCHEMA}.crm_settings"
EMAIL_RE = re.compile(r"^[^@\s,;<>\"']+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$")
MAX_EMAILS = 10
CACHE_SECONDS = 30

# key -> (environment variable used until the admin saves one, built-in default)
EMAIL_SETTINGS = {
    "aif_transfer_emails": ("AIF_TEAM_EMAIL", "contactaif@niveshaay.com,varun.agarwal@niveshaay.com"),
}

table_ready = False
_lock = threading.Lock()
_cache: dict = {}     # key -> (expires_at, row or None)


def ensure_table(session: Session) -> None:
    global table_ready
    if table_ready:
        return
    try:
        session.exec(text(f"""
            CREATE TABLE IF NOT EXISTS {T_SETTINGS} (
                key         TEXT PRIMARY KEY,
                value       TEXT NOT NULL,
                updated_by  TEXT,
                updated_at  TIMESTAMP NOT NULL DEFAULT NOW()
            )
        """))
        session.commit()
        table_ready = True
    except Exception:
        session.rollback()
        logger.exception("Could not create %s", T_SETTINGS)


def split_emails(raw) -> list:
    """'a@x.com, b@x.com' or ['a@x.com', ...] -> cleaned, lower-cased, de-duplicated list (invalid ones kept, for the caller to reject)."""
    items = raw if isinstance(raw, list) else re.split(r"[,;\s]+", str(raw or ""))
    out = []
    for e in items:
        e = str(e or "").strip().lower()
        if e and e not in out:
            out.append(e)
    return out


def _row(key: str) -> Optional[dict]:
    """The saved row for key, or None; cached briefly so every e-mail does not hit the database."""
    now = time.time()
    with _lock:
        hit = _cache.get(key)
        if hit and hit[0] > now:
            return hit[1]
    row = None
    try:
        from database import engine
        with Session(engine) as session:
            ensure_table(session)
            if table_ready:
                r = session.exec(text(f"SELECT value, updated_by, updated_at FROM {T_SETTINGS} WHERE key = :k"),
                                 params={"k": key}).first()
                if r:
                    row = {"value": r[0], "updated_by": r[1], "updated_at": r[2]}
    except Exception:
        logger.exception("Could not read the CRM setting %s", key)
        return None          # not cached: tried again next time
    with _lock:
        _cache[key] = (now + CACHE_SECONDS, row)
    return row


def emails(key: str) -> list:
    """The addresses for an e-mail setting: saved in the dashboard, else the server setting, else the default."""
    env_name, default = EMAIL_SETTINGS[key]
    row = _row(key)
    if row is not None:
        try:
            return [e for e in json.loads(row["value"]) if EMAIL_RE.match(e)]
        except Exception:
            logger.warning("CRM setting %s is unreadable; using the server setting", key)
    return [e for e in split_emails(os.getenv(env_name) or default) if EMAIL_RE.match(e)]


def describe(key: str) -> dict:
    env_name, default = EMAIL_SETTINGS[key]
    row = _row(key)
    source = "dashboard" if row is not None else "server" if (os.getenv(env_name) or "").strip() else "default"
    return {"emails": emails(key), "source": source,
            "updated_by": row["updated_by"] if row else None,
            "updated_at": row["updated_at"].isoformat(sep=" ", timespec="minutes") if row and row["updated_at"] else None}


def save_emails(session: Session, key: str, addresses: list, by: str) -> None:
    ensure_table(session)
    if not table_ready:
        raise RuntimeError("settings table unavailable")
    session.exec(text(f"""
        INSERT INTO {T_SETTINGS} (key, value, updated_by, updated_at) VALUES (:k, :v, :by, NOW())
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = NOW()
    """), params={"k": key, "v": json.dumps(addresses), "by": by})
    session.commit()
    with _lock:
        _cache.pop(key, None)


def domain_of(email: str) -> str:
    return (email or "").rsplit("@", 1)[-1].strip().lower() if "@" in (email or "") else ""


def check_emails(raw, own_email: str) -> list:
    """Clean and check a list typed in the dashboard: valid, on the company's domain (the signed-in person's own),
    1..MAX_EMAILS of them. Raises ValueError with a message for the person."""
    addresses = split_emails(raw)
    domain = domain_of(own_email)
    if not addresses:
        raise ValueError("Pick or add at least one e-mail address")
    if len(addresses) > MAX_EMAILS:
        raise ValueError(f"At most {MAX_EMAILS} e-mail addresses")
    for e in addresses:
        if len(e) > 200 or not EMAIL_RE.match(e):
            raise ValueError(f"Not a valid e-mail address: {e[:80]}")
        if not domain or domain_of(e) != domain:
            raise ValueError(f"Only @{domain or 'company'} addresses can be used ({e[:80]})")
    return addresses
