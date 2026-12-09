"""Copy the Email tracker's data folder into the shared database (once, when moving to it).

  python import_files_to_db.py --hub                 with the settings the Niveshaay app gives this engine
                                                     (apps/api/.env on the PC, the environment on the server)
  python import_files_to_db.py --data-dir <folder>   copy another folder
                                                     (default: EMAIL_TRACKER_DATA_DIR, DATA_DIR, or ./data)

Without --hub it needs DATABASE_URL, DATABASE_SCHEMA (default hub_email_tracker) and DASHBOARD_PASSWORD,
the engine's secret, which encrypts the mailbox sign-in (signin_cache.bin) before it is stored.

Every other file is stored byte for byte. Safe to run again: a file already in the database with the
same content is skipped; one whose database copy differs is reported and left alone unless --replace
is given. It ends by checking every file of the folder against the database, with counts and bytes
per folder. Prints names and sizes only, never contents. Stop the engine first.
"""
import argparse
import hashlib
import os
import sys
from collections import defaultdict
from pathlib import Path

import datastore

HERE = Path(__file__).parent


def local_files(root):
    """path relative to the folder (with /) -> file, skipping half-written *.tmp files."""
    return {f.relative_to(root).as_posix(): f for f in sorted(root.rglob("*"))
            if f.is_file() and not f.name.endswith(".tmp")}


def folder_of(rel):
    return rel.rsplit("/", 1)[0] if "/" in rel else "(top)"


def _describe_target(url: str) -> dict:
    """Host and database name of a DATABASE_URL, for printing (never the password)."""
    from urllib.parse import urlsplit
    parts = urlsplit(url.strip())
    host = (parts.hostname or "").lower()
    return {"host": host or "(local socket)", "db": parts.path.lstrip("/") or "(default)",
            "local": host in ("", "localhost", "127.0.0.1", "::1", "host.docker.internal")}


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--data-dir", help="the folder to copy")
    p.add_argument("--hub", action="store_true", help="use the settings the Niveshaay app gives this engine")
    p.add_argument("--replace", action="store_true", help="overwrite database files whose content differs")
    p.add_argument("--allow-local", action="store_true",
                   help="allow a database on this computer (by default only a remote database is accepted)")
    a = p.parse_args()

    if (HERE / ".env").is_file():   # the engine's own settings, as main.py reads them
        for key, value in datastore.read_env_file(HERE / ".env").items():
            os.environ.setdefault(key, value)
    if a.hub:
        datastore.apply_hub_settings()
    if not datastore.db_mode():
        sys.exit("DATABASE_URL is not set (use --hub for the app's settings). Nothing was copied.")
    root = Path(a.data_dir or os.environ.get("EMAIL_TRACKER_DATA_DIR") or os.environ.get("DATA_DIR") or HERE / "data")
    if not root.is_dir():
        sys.exit(f"No data folder at {root}. Nothing was copied.")
    files = local_files(root)
    if not files:
        sys.exit(f"{root} is empty. Nothing was copied.")
    can_encrypt = datastore._fernet() is not None

    target = _describe_target(os.environ["DATABASE_URL"])
    if target["local"] and not a.allow_local:
        sys.exit(f"DATABASE_URL points at this computer ({target['host']}), not the shared database. "
                 "Set DATABASE_URL to the shared database, or add --allow-local if this is really meant. "
                 "Nothing was copied.")
    print(f"Copying {root}  ->  {target['host']}/{target['db']}, schema {datastore.schema()}, table files")
    before = datastore.file_stats()
    to_write, skipped, conflicts, problems = [], 0, [], []
    signin_text = None
    for rel, f in files.items():
        if rel == datastore.SIGNIN_CACHE:
            if not can_encrypt:
                problems.append(f"{rel}: not copied - set DASHBOARD_PASSWORD (or use --hub) so it can be encrypted")
                continue
            signin_text = f.read_text()        # as the engine reads it
            same = rel in before and datastore.decrypt_signin(datastore.read_file(rel)) == signin_text
            data = None if same else datastore.encrypt_signin(signin_text)
        else:
            data = f.read_bytes()
            same = rel in before and before[rel][2] == hashlib.sha256(data).hexdigest()
        if same:
            skipped += 1
        elif rel in before and not a.replace:
            conflicts.append(rel)
        else:
            to_write.append((rel, data))
    datastore.write_files(to_write)

    # Check every file of the folder against the database
    after = datastore.file_stats()
    per = defaultdict(lambda: [0, 0, 0, 0, 0])   # files, in db, bytes, db bytes, mismatches
    for rel, f in files.items():
        row = per[folder_of(rel)]
        if rel == datastore.SIGNIN_CACHE:
            if signin_text is None:
                row[4] += 1
                continue
            stored = datastore.decrypt_signin(datastore.read_file(rel)) if rel in after else None
            row[0] += 1
            row[2] += len(signin_text.encode("utf-8"))
            if stored is not None:
                row[1] += 1
                row[3] += len(stored.encode("utf-8"))
            if stored != signin_text:
                row[4] += 1
            continue
        data = f.read_bytes()
        row[0] += 1
        row[2] += len(data)
        if rel in after:
            row[1] += 1
            row[3] += after[rel][1]
        if rel not in after or after[rel][2] != hashlib.sha256(data).hexdigest():
            row[4] += 1

    print(f"\n{'folder':28s} {'files (folder/db)':>18s} {'bytes (folder/db)':>26s}  check")
    for folder in sorted(per):
        n, n_db, b, b_db, bad = per[folder]
        note = "  (sign-in: encrypted, compared after decrypting)" if folder == "(top)" and signin_text else ""
        print(f"{folder:28s} {f'{n}/{n_db}':>18s} {f'{b:,}/{b_db:,}':>26s}  {'OK' if not bad else f'{bad} DIFFER'}{note}")
    extra = sorted(set(after) - set(files))
    print(f"\nCopied {len(to_write)}, already there {skipped}, differing and left alone {len(conflicts)}"
          + (f", only in the database {len(extra)}" if extra else ""))
    for rel in conflicts[:20]:
        print(f"  differs (use --replace to overwrite): {rel}")
    for msg in problems:
        print(f"  {msg}")
    ok = not conflicts and not problems and not any(row[4] for row in per.values())
    print("Everything in the folder is in the database: " + ("OK" if ok else "NO - see above"))
    datastore.close()
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
