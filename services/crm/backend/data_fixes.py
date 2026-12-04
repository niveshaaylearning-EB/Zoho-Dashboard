"""One-off corrections to data already in the CRM tables. Dry run by default; add --apply to change it.

    python data_fixes.py timestamps-ist [--apply]
        Lead "added" times and journey-entry times used to be written in UTC (the database's clock),
        while every other time in the CRM is Indian time, so they showed 5½ hours early. New rows are
        IST now (database.py sets the session time zone); this shifts the old rows once. A marker in
        dash_data.prospect_meta stops it running twice. Leads whose added-time was taken from their
        last-contact date are already Indian time and are left alone.

    python data_fixes.py placeholders [--apply]
        Clears placeholder text ("Nill", "N/A", "-") stored in city, state, remarks, e-mail and
        background by old uploads. New uploads and edits store such values as blank already.
"""
import sys

from sqlmodel import Session, text

from database import engine
from prospect_db import PLACEHOLDERS, SCHEMA, T_CLIENTS, T_JOURNEY

T_META = f"{SCHEMA}.prospect_meta"
SHIFT = "INTERVAL '5 hours 30 minutes'"
UTC_LEADS = "created_at IS NOT NULL AND (last_contact_date_time IS NULL OR created_at <> last_contact_date_time)"


def _ensure_meta(session: Session) -> None:
    session.exec(text(f"CREATE TABLE IF NOT EXISTS {T_META} (key TEXT PRIMARY KEY, value TEXT, created_at TIMESTAMP DEFAULT NOW())"))
    session.commit()


def timestamps_ist(session: Session, apply: bool) -> None:
    _ensure_meta(session)
    if session.exec(text(f"SELECT value FROM {T_META} WHERE key = 'timestamps_ist'")).first():
        print("timestamps-ist: already applied, nothing to do")
        return
    n_journey = session.exec(text(f"SELECT COUNT(*) FROM {T_JOURNEY} WHERE created_at IS NOT NULL")).first()[0]
    n_leads = session.exec(text(f"SELECT COUNT(*) FROM {T_CLIENTS} WHERE {UTC_LEADS}")).first()[0]
    n_kept = session.exec(text(f"SELECT COUNT(*) FROM {T_CLIENTS} WHERE created_at = last_contact_date_time")).first()[0]
    print(f"journey entries to shift +5:30 : {n_journey}")
    print(f"lead added-times to shift +5:30: {n_leads}  (left as they are: {n_kept}, taken from the last-contact date)")
    if not apply:
        print("dry run only; add --apply to change the data")
        return
    session.exec(text(f"UPDATE {T_CLIENTS} SET created_at = created_at + {SHIFT} WHERE {UTC_LEADS}"))
    session.exec(text(f"UPDATE {T_JOURNEY} SET created_at = created_at + {SHIFT} WHERE created_at IS NOT NULL"))
    session.exec(text(f"INSERT INTO {T_META} (key, value) VALUES ('timestamps_ist', 'applied')"))
    session.commit()
    print("applied")


def placeholders(session: Session, apply: bool) -> None:
    vals = sorted(PLACEHOLDERS)
    total = 0
    for col in ("city", "state", "remarks", "email", "professional_background"):
        n = session.exec(text(f"SELECT COUNT(*) FROM {T_CLIENTS} WHERE LOWER(TRIM({col})) = ANY(:p)"), params={"p": vals}).first()[0]
        total += n
        print(f"{col:24s} placeholder values: {n}")
        if apply and n:
            session.exec(text(f"UPDATE {T_CLIENTS} SET {col} = NULL WHERE LOWER(TRIM({col})) = ANY(:p)"), params={"p": vals})
    if apply:
        session.commit()
        print(f"applied: {total} values cleared")
    else:
        print("dry run only; add --apply to change the data")


def main(argv) -> int:
    cmds = {"timestamps-ist": timestamps_ist, "placeholders": placeholders}
    if not argv or argv[0] not in cmds:
        print(__doc__)
        return 2
    with Session(engine) as session:
        cmds[argv[0]](session, "--apply" in argv[1:])
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
