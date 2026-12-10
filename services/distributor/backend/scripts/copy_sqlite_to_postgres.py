"""Copy the Distributor's SQLite database, and the files older versions kept in its storage folder, into PostgreSQL.

The target is what the engine itself would use (same settings, same TLS checks):
  DATABASE_URL=postgresql://user:password@host:5432/dbname   DATABASE_SCHEMA=hub_distributor
  DATABASE_CA_FILE=<certificate bundle>   (optional; default: the repo's certs/aws-rds-global-bundle.pem)

Run from services/distributor/backend with the engine STOPPED (so nothing written afterwards is missed):
  .venv/Scripts/python scripts/copy_sqlite_to_postgres.py --sqlite ../data/distributor.db --storage ../data/storage

What it does:
  1. creates the schema if needed and runs the migrations (alembic upgrade head) on the target;
  2. refuses if any of the engine's tables in that schema already hold rows (--replace empties them first,
     and only them);
  3. in ONE transaction: drops the schema's foreign keys, copies every table with COPY from one consistent
     read of the SQLite file (NUL characters removed, JSON PostgreSQL rejects repaired: NaN/Infinity become
     null, \\u0000 and broken surrogates removed; text is copied whole, the columns being TEXT), puts the foreign
     keys back (PostgreSQL re-checks every reference), continues the id sequences after the copied rows,
     moves the storage folder's files into stored_files and points attachment/export rows at them, and
     compares every table's row count with the source. Any error rolls everything back: the target is then
     exactly as before;
  4. ANALYZE on the copied tables, then a summary. The SQLite file and the storage folder are only read.
"""
import argparse
import json
import os
import sqlite3
import sys
import time
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND))


def _q(name: str) -> str:
    return '"' + name.replace('"', '""') + '"'


def _clean_json_value(obj, changed: list):
    """NUL characters and lone surrogates (both rejected by jsonb) out of every string in a parsed JSON value."""
    if isinstance(obj, str):
        s = obj.replace("\x00", "")
        try:
            s.encode("utf-8")
        except UnicodeEncodeError:
            s = s.encode("utf-8", "replace").decode("utf-8")
        if s != obj:
            changed.append(1)
        return s
    if isinstance(obj, list):
        return [_clean_json_value(v, changed) for v in obj]
    if isinstance(obj, dict):
        return {_clean_json_value(k, changed): _clean_json_value(v, changed) for k, v in obj.items()}
    return obj


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--sqlite", required=True, help="the SQLite database file (e.g. ../data/distributor.db)")
    ap.add_argument("--storage", help="the old storage folder with exports/, uploads/, comm_attachments/ (e.g. ../data/storage)")
    ap.add_argument("--replace", action="store_true", help="empty the engine's tables in this schema first (nothing else)")
    args = ap.parse_args()

    if not os.environ.get("DATABASE_URL", "").startswith(("postgresql://", "postgres://")):
        print("DATABASE_URL must be the target postgresql:// URL (see the top of this file).")
        return 2
    src_path = Path(args.sqlite).resolve()
    if not src_path.is_file():
        print(f"No SQLite file at {src_path}")
        return 2
    storage = Path(args.storage).resolve() if args.storage else None
    if storage and not storage.is_dir():
        print(f"No storage folder at {storage}")
        return 2

    import sqlalchemy as sa
    from alembic import command
    from alembic.config import Config
    from psycopg import sql
    from sqlalchemy import pool, text
    from sqlalchemy.engine import make_url

    from app import models  # noqa: F401 - registers every table
    from app.config import BASE_DIR, get_settings
    from app.db import Base, make_engine
    from app.services import filestore

    s = get_settings()
    schema = s.database_schema
    if not schema:
        print("Set DATABASE_SCHEMA (e.g. hub_distributor): the engine's tables live in their own schema.")
        return 2
    u = make_url(s.sqlalchemy_url)
    print(f"Target: PostgreSQL {u.host}:{u.port or 5432}/{u.database}, schema {schema}")
    print(f"Source: {src_path} ({src_path.stat().st_size / 1e6:.0f} MB)" + (f"; files from {storage}" if storage else ""))
    wal = src_path.with_name(src_path.name + "-wal")
    if wal.exists() and wal.stat().st_size > 0:
        print("  note: the SQLite write-ahead log is not empty. If the engine is still running, stop it and run this"
              " again, or whatever it writes from now on will not be in PostgreSQL.")
    t_start = time.time()

    # 1. Schema + migrations, with the same settings as the engine's startup.
    cfg = Config(str(BASE_DIR / "alembic.ini"), attributes={"skip_logging": True})
    cfg.set_main_option("script_location", str(BASE_DIR / "alembic"))
    cfg.set_main_option("sqlalchemy.url", s.sqlalchemy_url.replace("%", "%%"))
    command.upgrade(cfg, "head")
    print(f"  migrations: up to date ({time.time() - t_start:.1f}s)")

    src = sqlite3.connect(f"file:{src_path.as_posix()}?mode=ro", uri=True)
    src.text_factory = lambda b: b.decode("utf-8", "replace")
    src.execute("BEGIN")  # one consistent read of every table
    src_tables = {r[0] for r in src.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
    if "alembic_version" in src_tables:
        print(f"  source migration: {src.execute('SELECT version_num FROM alembic_version').fetchone()[0]}")
    unknown = sorted(src_tables - set(Base.metadata.tables) - {"alembic_version", "sqlite_sequence", "sqlite_stat1"})
    if unknown:
        print(f"  note: source tables this version doesn't know (not copied): {', '.join(unknown)}")

    engine = make_engine(s, poolclass=pool.NullPool)
    tables = list(Base.metadata.sorted_tables)
    qt = {t.name: f"{_q(schema)}.{_q(t.name)}" for t in tables}  # always this schema, never anything else
    stats = {"nul": 0, "json": 0, "cut": 0}
    copied: dict[str, int] = {}
    moved = {"files": 0, "bytes": 0, "references": 0, "missing": 0}
    with engine.connect() as conn:
        trans = conn.begin()
        try:
            conn.execute(text("SET LOCAL statement_timeout = 0"))
            filled = [(t.name, n) for t in tables if (n := conn.scalar(text(f"SELECT count(*) FROM {qt[t.name]}")))]
            if filled and not args.replace:
                trans.rollback()
                print("The target already holds data (" + ", ".join(f"{t}: {n}" for t, n in filled) + ").\n"
                      "Nothing was changed. Run again with --replace to empty the engine's tables in schema"
                      f" {schema} and copy afresh.")
                return 1
            if filled:
                # Every engine table in one statement, so no CASCADE: it can never reach another schema's tables.
                conn.execute(text(f"TRUNCATE {', '.join(qt.values())} RESTART IDENTITY"))
                print(f"  --replace: emptied the engine's tables in schema {schema} ({len(filled)} of them held rows)")

            # 3a. Foreign keys off for the load: rows may point at rows copied later (e.g. merged organizations).
            fks = conn.execute(text("""
                SELECT c.relname, k.conname, pg_get_constraintdef(k.oid)
                FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace
                WHERE k.contype = 'f' AND n.nspname = :s ORDER BY 1, 2"""), {"s": schema}).all()
            for tbl, name, _ in fks:
                conn.execute(text(f"ALTER TABLE {_q(schema)}.{_q(tbl)} DROP CONSTRAINT {_q(name)}"))

            target_cols = {}
            for tbl, col in conn.execute(text("SELECT table_name, column_name FROM information_schema.columns"
                                              " WHERE table_schema = :s"), {"s": schema}):
                target_cols.setdefault(tbl, set()).add(col)

            raw = conn.connection.driver_connection  # the same psycopg connection, inside the same transaction
            print(f"  {'table':28s} {'rows':>9s}  seconds")
            for t in tables:
                if t.name not in src_tables:
                    continue
                t0 = time.time()
                have = {r[1] for r in src.execute(f"PRAGMA table_info({_q(t.name)})")}
                cols = [c for c in t.columns if c.name in have and c.name in target_cols.get(t.name, ())]
                conv = []
                for c in cols:
                    ty = c.type
                    if isinstance(ty, sa.JSON):
                        def fix_json(v):
                            if v is None:
                                return None
                            if isinstance(v, (bytes, memoryview)):
                                v = bytes(v).decode("utf-8", "replace")
                            if not isinstance(v, str):
                                return json.dumps(v)
                            if not ("NaN" in v or "Infinity" in v or "\\u0000" in v or "\x00" in v or "\\ud" in v or "\\uD" in v):
                                return v
                            consts, changed = [], []
                            obj = _clean_json_value(json.loads(v.replace("\x00", ""), parse_constant=consts.append), changed)
                            if consts or changed or "\x00" in v:
                                stats["json"] += 1
                                return json.dumps(obj)
                            return v
                        conv.append(fix_json)
                    elif isinstance(ty, sa.LargeBinary):
                        conv.append(lambda v: v if v is None or isinstance(v, bytes) else
                                    bytes(v) if isinstance(v, (bytearray, memoryview)) else str(v).encode())
                    elif isinstance(ty, sa.String):  # String and Text
                        def fix_text(v, n=ty.length):
                            if isinstance(v, (bytes, memoryview)):
                                v = bytes(v).decode("utf-8", "replace")
                            if isinstance(v, str):
                                if "\x00" in v:
                                    stats["nul"] += 1
                                    v = v.replace("\x00", "")
                                if n and len(v) > n:
                                    stats["cut"] += 1
                                    v = v[:n]
                            return v
                        conv.append(fix_text)
                    else:
                        # Integers, floats, booleans (SQLite's 0/1 is valid boolean input), dates and times as
                        # stored (ISO text; read in UTC, which every engine session uses).
                        conv.append(None)
                n = 0
                cur = src.execute(f"SELECT {', '.join(_q(c.name) for c in cols)} FROM {_q(t.name)}")
                stmt = sql.SQL("COPY {} ({}) FROM STDIN").format(
                    sql.Identifier(schema, t.name), sql.SQL(", ").join(sql.Identifier(c.name) for c in cols))
                fixers = [(i, f) for i, f in enumerate(conv) if f]
                with raw.cursor() as pc, pc.copy(stmt) as cp:
                    while rows := cur.fetchmany(5000):
                        for row in rows:
                            if fixers:
                                row = list(row)
                                for i, f in fixers:
                                    row[i] = f(row[i])
                            cp.write_row(row)
                        n += len(rows)
                copied[t.name] = n
                print(f"  {t.name:28s} {n:9d}  {time.time() - t0:6.1f}")

            # 3b. Foreign keys back on: PostgreSQL re-checks every reference.
            t0 = time.time()
            for tbl, name, definition in fks:
                conn.execute(text(f"ALTER TABLE {_q(schema)}.{_q(tbl)} ADD CONSTRAINT {_q(name)} {definition}"))
            print(f"  foreign keys back on and re-checked: {len(fks)} ({time.time() - t0:.1f}s)")

            # 3c. id sequences continue after the copied rows (before any new row below takes an id).
            seqs = conn.execute(text("""
                SELECT table_name, column_name FROM information_schema.columns
                WHERE table_schema = :s AND (left(column_default, 8) = 'nextval(' OR is_identity = 'YES')"""),
                {"s": schema}).all()
            for tbl, col in seqs:
                conn.execute(text(f"SELECT setval(pg_get_serial_sequence(:t, :c),"
                                  f" COALESCE((SELECT MAX({_q(col)}) FROM {_q(schema)}.{_q(tbl)}), 0) + 1, false)"),
                             {"t": f"{_q(schema)}.{_q(tbl)}", "c": col})

            # 3c'. A source from before migration 0007 has no step cursors: work them out from step_index exactly
            # as that migration does for a database it upgrades (the migrations above ran on empty tables).
            if "comm_enrollments" in src_tables and "step_cursor" not in {
                    r[1] for r in src.execute("PRAGMA table_info(comm_enrollments)")}:
                n = _backfill_step_cursors(conn, qt)
                print(f"  step progress worked out for {n} enrolment(s) (as migration 0007 does)")

            # 3d. Files: the storage folder into stored_files; attachment/export rows point at them.
            t0 = time.time()
            moved = filestore.import_storage_dir(conn, storage)
            print(f"  files moved in: {moved['files']} ({moved['bytes'] / 1e6:.1f} MB) in {time.time() - t0:.1f}s;"
                  f" references updated: {moved['references']}; referenced files not found: {moved['missing']}")

            # 3e. Every table's row count must match the source (stored_files: + the files moved in).
            bad = []
            for name, n in copied.items():
                got = conn.scalar(text(f"SELECT count(*) FROM {qt[name]}"))
                want = n + (moved["files"] if name == "stored_files" else 0)
                if got != want:
                    bad.append(f"{name}: expected {want}, found {got}")
            if bad:
                raise RuntimeError("row counts differ: " + "; ".join(bad))
            trans.commit()
        except Exception as e:  # noqa: BLE001 - report, roll back, exit non-zero
            if trans.is_active:
                trans.rollback()
            print(f"\nCopy FAILED and was rolled back; the target is unchanged.\n  {type(e).__name__}: {e}")
            return 1
        finally:
            src.rollback()
            src.close()

    with engine.connect().execution_options(isolation_level="AUTOCOMMIT") as conn:
        t0 = time.time()
        conn.execute(text(f"ANALYZE {', '.join(qt.values())}"))  # planner statistics for the freshly loaded tables
        print(f"  analyze: {time.time() - t0:.1f}s")
    print(f"\nDone in {time.time() - t_start:.0f}s: {sum(copied.values())} rows in {len(copied)} tables and"
          f" {moved['files']} file(s) copied; row counts match the source.\n"
          f"Repairs: NUL characters removed from {stats['nul']} text value(s); {stats['json']} JSON value(s) repaired;"
          f" {stats['cut']} over-long text value(s) cut to their column's length.")
    missing = [t.name for t in tables if t.name not in src_tables]
    if missing:
        print(f"Not in the source (left empty unless files were moved in): {', '.join(missing)}")
    return 0


def _backfill_step_cursors(conn, qt: dict) -> int:
    import importlib.util

    import sqlalchemy as sa
    from sqlalchemy import text

    from app.config import BASE_DIR

    spec = importlib.util.spec_from_file_location("m0007", BASE_DIR / "alembic" / "versions" / "0007_step_cursor.py")
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    steps: dict[int, list[tuple]] = {}
    for sid, track_id, delay, position, active in conn.execute(text(
            f"SELECT id, track_id, delay_days, position, is_active FROM {qt['comm_steps']}")):
        steps.setdefault(track_id, []).append((sid, delay, position, bool(active)))
    n = 0
    for eid, track_id, idx in conn.execute(text(
            f"SELECT id, track_id, step_index FROM {qt['comm_enrollments']} WHERE step_index > 0")).all():
        cursor = m.cursor_for(steps.get(track_id, []), idx)
        if cursor is not None:
            conn.execute(text(f"UPDATE {qt['comm_enrollments']} SET step_cursor = CAST(:c AS jsonb) WHERE id = :i"),
                         {"c": json.dumps(cursor), "i": eid})
            n += 1
    return n


if __name__ == "__main__":
    sys.exit(main())
