"""scripts/copy_sqlite_to_postgres.py, run against PostgreSQL (only when the suite runs there: TEST_DATABASE_URL).

A small SQLite file with the awkward values real data can hold (NUL characters, NaN/Infinity and \\u0000 in JSON, a
lone surrogate, text longer than its column, a row pointing at a row copied after it, binary file content, an
export left in an old storage folder) is copied into a schema of its own, which is dropped afterwards."""
import math
import os
import subprocess
import sys
from pathlib import Path

import psycopg
import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.orm import Session

from app.db import Base
from app.models import AuditLog, BusinessContact, City, ExportJob, Organization, StoredFile, User

pytestmark = pytest.mark.skipif(not os.environ.get("DATABASE_SCHEMA"), reason="needs PostgreSQL (TEST_DATABASE_URL)")

BACKEND = Path(__file__).resolve().parents[1]
SCHEMA = f"{os.environ.get('DATABASE_SCHEMA', 'unused')}_copy"


def _copy(source: Path, storage: Path, *extra: str) -> subprocess.CompletedProcess:
    env = dict(os.environ, DATABASE_SCHEMA=SCHEMA, PYTHONIOENCODING="utf-8")
    return subprocess.run([sys.executable, "scripts/copy_sqlite_to_postgres.py", "--sqlite", str(source), "--storage", str(storage),
                           *extra], cwd=BACKEND, env=env, capture_output=True, text=True, encoding="utf-8", timeout=300)


def _sqlite(path: Path, rows) -> None:
    eng = create_engine(f"sqlite:///{path.as_posix()}")  # plain engine: foreign keys unchecked, as in an old file
    Base.metadata.create_all(eng)
    with Session(eng) as s:
        rows(s)
        s.commit()
    eng.dispose()


def _drop_schema() -> None:
    with psycopg.connect(os.environ["DATABASE_URL"], autocommit=True) as c:
        c.execute(f'DROP SCHEMA IF EXISTS "{SCHEMA}" CASCADE')


def test_copy_repairs_values_moves_files_and_refuses_or_rolls_back(tmp_path):
    def good(s):
        city = City(name="Pune", state="Maharashtra", aliases=["Poona\x00", "Hinjewadi"])
        s.add_all([User(email="a@niveshaay.com", full_name="A", password_hash="x", role="admin"), city])
        s.flush()
        s.add_all([  # 1 was merged into 2: copied before the row it points at
            Organization(id=1, name="N" * 310, normalized_name="n", business_model="Mutual\x00 funds", city_id=city.id, merged_into_id=2),
            Organization(id=2, name="Target Wealth", normalized_name="target wealth"),
            AuditLog(action="test", details={"score": math.nan, "inf": math.inf, "lone": "\ud800", "nul": "a\x00b"}),
            ExportJob(export_type="all", file_format="xlsx", filters={}, file_path=r"C:\old\pc\storage\exports\prospects_old.xlsx"),
            StoredFile(key="uploads/amfi_kept.csv", name="amfi_kept.csv", content_type="text/csv", size=4, content=b"\x00\x01\xff\n"),
        ])
        s.flush()
        # Text longer than the old column length (SQLite never enforced it): copied whole, as the columns are TEXT.
        s.execute(text("UPDATE organizations SET name = :n WHERE id = 1"), {"n": "N" * 310})

    source, storage = tmp_path / "source.db", tmp_path / "storage"
    _sqlite(source, good)
    (storage / "exports").mkdir(parents=True)
    (storage / "exports" / "prospects_old.xlsx").write_bytes(b"old xlsx")
    _drop_schema()
    try:
        r = _copy(source, storage)
        assert r.returncode == 0, r.stdout + r.stderr
        assert ("NUL characters removed from 1 text value(s); 2 JSON value(s) repaired; 0 over-long text value(s) cut"
                in r.stdout), r.stdout
        with psycopg.connect(os.environ["DATABASE_URL"]) as c:
            c.execute(f'SET search_path TO "{SCHEMA}"')
            assert c.execute("SELECT aliases FROM cities").fetchone()[0] == ["Poona", "Hinjewadi"]
            assert c.execute("SELECT details FROM audit_logs").fetchone()[0] == {"score": None, "inf": None, "lone": "?", "nul": "ab"}
            assert c.execute("SELECT name, business_model, merged_into_id FROM organizations WHERE id = 1").fetchone() == (
                "N" * 310, "Mutual funds", 2)
            # The file already in the source keeps id 1; the one moved in from the folder takes the next id.
            assert c.execute("SELECT id, key, content FROM stored_files ORDER BY id").fetchall() == [
                (1, "uploads/amfi_kept.csv", b"\x00\x01\xff\n"), (2, "exports/prospects_old.xlsx", b"old xlsx")]
            assert c.execute("SELECT file_path FROM export_jobs").fetchone()[0] == "exports/prospects_old.xlsx"
            assert c.execute("SELECT nextval(pg_get_serial_sequence('organizations', 'id'))").fetchone()[0] == 3
            assert c.execute("SELECT version_num FROM alembic_version").fetchone()[0] == "0009"  # the newest migration

        again = _copy(source, storage)
        assert again.returncode == 1 and "already holds data" in again.stdout, again.stdout + again.stderr

        def broken(s):  # a contact of a firm that doesn't exist: the foreign key check must undo everything
            s.add(BusinessContact(organization_id=999, contact_type="email", value="x@y.in", normalized_value="x@y.in"))

        bad_source = tmp_path / "broken.db"
        _sqlite(bad_source, broken)
        failed = _copy(bad_source, storage, "--replace")
        assert failed.returncode == 1 and "rolled back" in failed.stdout, failed.stdout + failed.stderr
        with psycopg.connect(os.environ["DATABASE_URL"]) as c:  # the --replace emptying was undone too
            c.execute(f'SET search_path TO "{SCHEMA}"')
            assert c.execute("SELECT count(*) FROM organizations").fetchone()[0] == 2
            assert c.execute("SELECT count(*) FROM business_contacts").fetchone()[0] == 0
            assert c.execute("SELECT count(*) FROM stored_files").fetchone()[0] == 2

        replaced = _copy(source, storage, "--replace")
        assert replaced.returncode == 0 and "--replace: emptied" in replaced.stdout, replaced.stdout + replaced.stderr
    finally:
        _drop_schema()
