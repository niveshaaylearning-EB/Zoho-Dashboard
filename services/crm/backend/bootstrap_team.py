"""Set up the team on a fresh database, so the CRM can be used on its own (without the AIF dashboard).

The CRM reads who may sign in from dash_data.data_users (e-mail, name, role, mobile). The AIF dashboard
normally creates and maintains that table; this script creates it when it is missing and adds or
updates team members. Everything else (leads, journeys, reminders, logs) is created by the backend on
its first start.

    python bootstrap_team.py --add varun.agarwal@example.com "Varun Agarwal" admin 9876543210
    python bootstrap_team.py --add yugal.rathi@example.com "Yugal Rathi" rm 9123456789
    python bootstrap_team.py --csv team.csv        # columns: email,name,role,mobile
    python bootstrap_team.py --list

Roles: admin (everything), rm (relationship manager: their own leads, WhatsApp intake, reminders),
user (view-only until an admin grants access). The mobile number is what the CRM texts the morning
plan, meeting reminders and prompts to, and the number it accepts WhatsApp leads from.
Run from backend/ with backend/.env filled in (DB_* or DATABASE_URL).
"""
import argparse
import csv
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from dotenv import load_dotenv  # noqa: E402

load_dotenv(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".env"))

from sqlmodel import Session, text  # noqa: E402

from database import engine  # noqa: E402

SCHEMA = "dash_data"
T_USERS = f"{SCHEMA}.data_users"
ROLES = {"admin", "rm", "user"}


def ensure_users_table(session: Session) -> None:
    session.exec(text(f"CREATE SCHEMA IF NOT EXISTS {SCHEMA}"))
    session.exec(text(f"""
        CREATE TABLE IF NOT EXISTS {T_USERS} (
            email_id TEXT PRIMARY KEY,
            name TEXT,
            role TEXT NOT NULL DEFAULT 'user',
            mob TEXT,
            is_aif BOOLEAN DEFAULT TRUE,
            is_prospect BOOLEAN DEFAULT FALSE,
            created_at TIMESTAMP DEFAULT NOW()
        )
    """))
    for col, typ in (("name", "TEXT"), ("role", "TEXT"), ("mob", "TEXT"), ("is_aif", "BOOLEAN DEFAULT TRUE"),
                     ("is_prospect", "BOOLEAN DEFAULT FALSE")):
        session.exec(text(f"ALTER TABLE {T_USERS} ADD COLUMN IF NOT EXISTS {col} {typ}"))
    session.commit()


def mobile(raw: str):
    d = re.sub(r"\D", "", raw or "")
    if not d:
        return None
    if len(d) == 10:
        d = "91" + d
    if not 11 <= len(d) <= 15:
        raise SystemExit(f"'{raw}' is not a valid mobile number (10 digits, or with country code)")
    return d


def upsert(session: Session, email: str, name: str, role: str, mob) -> None:
    email = email.strip().lower()
    role = (role or "user").strip().lower()
    if role not in ROLES:
        raise SystemExit(f"role must be one of {sorted(ROLES)}, got '{role}'")
    if not re.match(r"^[^@\s]+@[^@\s]+\.[^@\s]+$", email):
        raise SystemExit(f"'{email}' is not an e-mail address")
    session.exec(text(f"""
        INSERT INTO {T_USERS} (email_id, name, role, mob, is_aif, is_prospect)
        VALUES (:e, :n, :r, :m, TRUE, :p)
        ON CONFLICT (email_id) DO UPDATE SET name = EXCLUDED.name, role = EXCLUDED.role,
            mob = COALESCE(EXCLUDED.mob, {T_USERS}.mob), is_aif = TRUE, is_prospect = EXCLUDED.is_prospect
    """), params={"e": email, "n": name.strip(), "r": role, "m": mob, "p": role == "user"})
    session.commit()
    print(f"  {email:<40} {name:<24} {role:<6} {('+' + mob) if mob else 'no mobile'}")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--add", nargs=4, metavar=("EMAIL", "NAME", "ROLE", "MOBILE"), action="append", help="add or update one team member")
    ap.add_argument("--csv", metavar="FILE", help="add or update members from a CSV with columns email,name,role,mobile")
    ap.add_argument("--list", action="store_true", help="show the team")
    args = ap.parse_args()
    if engine is None:
        raise SystemExit("Database not configured: fill DB_* (or DATABASE_URL) in backend/.env first")
    with Session(engine) as session:
        ensure_users_table(session)
        if args.add:
            print("Saved:")
            for email, name, role, mob in args.add:
                upsert(session, email, name, role, mobile(mob))
        if args.csv:
            print(f"Saved from {args.csv}:")
            with open(args.csv, newline="", encoding="utf-8-sig") as fh:
                for row in csv.DictReader(fh):
                    upsert(session, row["email"], row.get("name") or row["email"], row.get("role") or "user", mobile(row.get("mobile") or ""))
        if args.list or not (args.add or args.csv):
            rows = session.exec(text(f"SELECT email_id, name, role, mob FROM {T_USERS} ORDER BY role, name")).all()
            print(f"Team ({len(rows)}):")
            for e, n, r, m in rows:
                print(f"  {e:<40} {(n or ''):<24} {(r or ''):<6} {('+' + m) if m else 'no mobile'}")
            if not rows:
                print("  (empty) add the first admin with --add")


if __name__ == "__main__":
    main()
