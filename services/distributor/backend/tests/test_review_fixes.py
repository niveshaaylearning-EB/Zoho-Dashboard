"""Fixes from the independent review: the communication sender isolates each enrolment and caps what it stores,
text too long for its column is cut before a flush, AMFI / CSV imports fetch per chunk instead of per row, the
engine waits for an unreachable database at startup, the CA path works in a shallow install, and an attachment
is read once per sending pass."""
import asyncio
import io
import logging
from contextlib import contextmanager
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import pandas as pd
import pytest
from sqlalchemy import event, func, select, text
from sqlalchemy.exc import OperationalError, ProgrammingError

from app import main
from app.config import default_ca_file, get_settings
from app.db import SessionLocal, engine
from app.enums import SourceKey
from app.models import CommEnrollment, CommMessage, CommStep, DistributorRegistration, Organization, SourceEvidence
from app.services import amfi_import, filestore, governance
from app.services import communications as comm
from app.services.ingest import IngestCache, RawProspect, ingest_prospect

PG = engine.dialect.name == "postgresql"


@contextmanager
def _count_statements():
    n = [0]

    def count(*_):
        n[0] += 1

    event.listen(engine, "before_cursor_execute", count)
    try:
        yield n
    finally:
        event.remove(engine, "before_cursor_execute", count)


# ------------------------------------------------------------------ [0] communication sender

def _firm(client, h, name, n):
    slug = name.lower().replace(" ", "")
    r = client.post("/api/prospects", headers=h, json={
        "name": name, "website": f"{slug}.in", "email": f"hello@{slug}.in", "phone": f"+91 98201 66{n:03d}",
        "city": "Pune", "source_url": f"https://{slug}.in/contact"})
    assert r.status_code == 200, r.text
    return r.json()["id"]


@pytest.fixture
def mail(monkeypatch):
    s = get_settings()
    monkeypatch.setattr(s, "smtp_host", "smtp.test.local")
    monkeypatch.setattr(s, "email_from", "partners@niveshaay.com")
    sent = []
    monkeypatch.setattr(comm, "send_email", lambda to, subject, body, attachment=None, reply_to=None:
                        sent.append((to, subject, attachment)) or f"<id{len(sent)}>")
    return sent


def _enrol_two(client, h, db, tag):
    a, b = _firm(client, h, f"Sender Alpha {tag}", 1 + tag), _firm(client, h, f"Sender Beta {tag}", 50 + tag)
    track = next(t for t in client.get("/api/comm/tracks", headers=h).json() if t["key"] == "new_distributor")
    for oid in (a, b):  # one at a time (several at once is bulk outreach, which needs its own approval)
        r = client.post("/api/comm/enroll", headers=h, json={"organization_ids": [oid], "track_id": track["id"], "approve": True})
        assert r.json()["enrolled"] == 1, r.text
    db.expire_all()
    ea, eb = (db.scalar(select(CommEnrollment).where(CommEnrollment.organization_id == o)) for o in (a, b))
    eb.next_due_at = ea.next_due_at + timedelta(minutes=1)  # Alpha is processed first
    db.commit()
    return a, b, ea, eb


def _sent(org_id):
    with SessionLocal() as s:  # what is committed, seen from another connection
        return s.scalar(select(func.count()).select_from(CommMessage).where(CommMessage.organization_id == org_id,
                                                                             CommMessage.status == "sent"))


def test_long_suppression_reason_stops_the_enrolment_without_failing_the_pass(client, admin_headers, db, mail):
    a, b, ea, eb = _enrol_two(client, admin_headers, db, 1)
    assert _sent(a) == 1 and _sent(b) == 1  # day-0 emails
    client.post("/api/suppression", headers=admin_headers, json={
        "kind": "email", "value": f"hello@{'senderbeta1'}.in", "reason": "Asked us in writing to stop. " * 20})
    later = datetime.now(timezone.utc) + timedelta(days=4)
    counts = comm.process_due(db, now=later)
    assert counts["errors"] == 0 and counts["stopped"] == 1 and counts["sent"] == 1
    db.expire_all()
    assert eb.status == "stopped" and eb.stopped_reason.startswith("Suppressed: ") and len(eb.stopped_reason) > 300  # whole
    assert _sent(a) == 2 and ea.status == "completed"
    before = len(mail)
    assert comm.process_due(db, now=later + timedelta(minutes=1))["processed"] == 0
    assert len(mail) == before  # nothing re-sent on the next pass


def test_a_failing_enrolment_never_undoes_messages_already_sent(client, admin_headers, db, mail, monkeypatch):
    a, b, ea, eb = _enrol_two(client, admin_headers, db, 2)
    real = governance.is_suppressed

    def broken_for_beta(s, org):
        if org.id == b:
            raise RuntimeError("simulated database error for one firm")
        return real(s, org)

    monkeypatch.setattr(governance, "is_suppressed", broken_for_beta)
    later = datetime.now(timezone.utc) + timedelta(days=4)
    counts = comm.process_due(db, now=later)
    assert counts["sent"] == 1 and counts["errors"] == 1
    assert _sent(a) == 2  # Alpha's follow-up is committed, though Beta failed after it in the same pass
    db.expire_all()
    # As before the move: Beta stays due and is tried again on the next minute's pass.
    assert eb.status == "active" and eb.next_due_at.replace(tzinfo=timezone.utc) <= later and not eb.waiting_reason
    sent_before = len(mail)
    again = comm.process_due(db, now=later + timedelta(minutes=1))  # Alpha is complete: nothing goes out again
    assert len(mail) == sent_before and again["errors"] == 1
    monkeypatch.setattr(governance, "is_suppressed", real)  # the error clears: Beta's follow-up goes out, once
    comm.process_due(db, now=later + timedelta(minutes=2))
    assert _sent(b) == 2 and len(mail) == sent_before + 1


def test_an_attachment_is_read_once_per_pass(db, monkeypatch):
    key = filestore.put(db, "comm_attachments/test_once.pdf", b"%PDF-1.4 test", "factsheet.pdf")
    step = CommStep(attachment_path=key, attachment_name="Factsheet.pdf")
    reads = []
    real_get = filestore.get
    monkeypatch.setattr(filestore, "get", lambda s, k: reads.append(k) or real_get(s, k))
    cache: dict = {}
    for _ in range(3):
        assert comm._attachment(db, step, cache) == ("Factsheet.pdf", b"%PDF-1.4 test")
    assert reads == [key]
    db.rollback()


# ------------------------------------------------------------------ [2] text longer than its column

def test_long_text_is_stored_whole_as_before(db, caplog):
    """Round 6 [18]: SQLite stored any length; PostgreSQL now does too (every text column is TEXT)."""
    from app.models import AuditLog
    from app.services import audit

    org = ingest_prospect(db, RawProspect(name="Long Model Wealth", source_key=SourceKey.MANUAL, source_url="https://lm.example")).organization
    long_model = "Distributes mutual funds, PMS and AIFs to HNIs across Pune and Mumbai. " * 10  # ~700 chars
    org.business_model = long_model
    name = "AMFI_Locate_Distributor_export_Mumbai_and_Pune_city_wise_December_2026_final_version.xlsx"
    audit.log(db, "import.amfi", None, "import", name, {})
    with caplog.at_level(logging.WARNING, logger="app.db"):
        db.commit()
    assert "cut" not in caplog.text
    with SessionLocal() as s:
        assert s.get(Organization, org.id).business_model == long_model
        assert s.scalar(select(AuditLog.entity_id).where(AuditLog.entity_id == name)) == name
    if PG:
        with engine.connect() as c:
            assert not c.execute(text("SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = "
                                      "current_schema() AND data_type = 'character varying' AND table_name <> 'alembic_version'")).all()


# ------------------------------------------------------------------ [1] imports

FUTURE = (date.today() + timedelta(days=400)).strftime("%d-%b-%Y")


def _amfi_xlsx(rows: list[dict]) -> bytes:
    buf = io.BytesIO()
    pd.DataFrame(rows).to_excel(buf, index=False)
    return buf.getvalue()


def _amfi_rows(tag: int, n: int) -> list[dict]:
    rows = []
    for i in range(n):
        individual = i % 3 == 0
        rows.append({"ARN": f"ARN-{tag}{i:03d}", "ARN Holder's Name": f"Person {tag} {i}" if individual else f"Chunk Firm {tag} {i} Pvt Ltd",
                     "Address": f"{i} FC Road, Pune 4110{i % 100:02d}", "Pin": f"4110{i % 100:02d}", "City": "Pune",
                     "Email": f"desk{i // 8}@chunk{tag}.in" if i % 4 == 1 else "",  # rows 1 and 5, 9 and 13 ... share one
                     "Telephone (O)": f"98{tag % 100:02d}{(i // 4):06d}" if i % 2 else "",  # rows 1 and 3, 5 and 7 ... share one
                     "ARN Valid Till": FUTURE, "KYD Compliant": "Yes"})
    return rows


def test_amfi_import_matches_within_and_across_chunks_like_one_row_at_a_time(db, monkeypatch):
    """The chunked import (cache) and plain one-row-at-a-time ingest agree on every match, including firms
    created earlier in the same chunk and in an earlier chunk."""
    monkeypatch.setattr(amfi_import, "CHUNK_ROWS", 7)
    rows = _amfi_rows(771, 40)
    s = amfi_import.import_amfi_file(db, _amfi_xlsx(rows), "chunks.xlsx", user_id=None)
    db.commit()
    assert s["registrations_created"] == 40 and not s["errors"]
    chunked = {r["ARN"]: db.scalar(select(DistributorRegistration.organization_id).where(DistributorRegistration.arn == r["ARN"]))
               for r in rows}
    # The same rows, as plain ingest without a cache (a new tag, so they don't match the rows above).
    plain = {}
    for r in _amfi_rows(772, 40):
        reg = DistributorRegistration(arn=r["ARN"], registered_name=r["ARN Holder's Name"], normalized_name=r["ARN Holder's Name"].lower())
        db.add(reg)
        db.flush()
        res = ingest_prospect(db, RawProspect(
            name=r["ARN Holder's Name"], source_key=SourceKey.AMFI_IMPORT, source_url="https://www.amfiindia.com/locate-distributor",
            address=r["Address"], city="Pune", pincode=r["Pin"], emails=[r["Email"]] if r["Email"] else [],
            phones=[r["Telephone (O)"]] if r["Telephone (O)"] else [], claimed_arns=[r["ARN"]],
            data_subject="individual_professional" if r["ARN Holder's Name"].startswith("Person") else "business"))
        plain[r["ARN"]] = res.organization.id
    db.commit()

    def shape(links: dict) -> list[int]:  # which earlier row's firm each row landed on
        order = list(links.values())
        return [order.index(v) for v in order]

    assert shape(chunked) == shape(plain)
    assert len(set(chunked.values())) < 40  # some rows did match an earlier row's firm (shared phone or email)
    for arn, oid in chunked.items():
        org = db.get(Organization, oid)
        assert org.prospect_code == f"NIV-{org.id:06d}"
        assert db.scalar(select(func.count()).select_from(SourceEvidence).where(
            SourceEvidence.organization_id == oid, SourceEvidence.field_name == "claimed_arn", SourceEvidence.field_value == arn)) == 1


def test_amfi_import_needs_well_under_one_round_trip_per_row(db):
    rows = _amfi_rows(773, 300)
    with _count_statements() as n:
        s = amfi_import.import_amfi_file(db, _amfi_xlsx(rows), "speed.xlsx", user_id=None)
    db.commit()
    assert s["registrations_created"] == 300 and s["prospects_created"] + s["prospects_matched"] == 300
    # Before: ~15 statements per row (31 for new firms). PostgreSQL batches inserts and takes ids from the
    # sequences; SQLite (local, no round trips) still flushes each new row, so only Postgres is counted.
    if PG:
        assert n[0] / len(rows) < 1, n[0]


def test_csv_prospect_import_uses_the_cache(client, admin_headers):
    lines = ["name,website,phone,email,city,source_url"]
    for i in range(30):
        lines.append(f"Csv Import Firm {i},csvimport{i // 2}.in,98{77:02d}{i // 3:06d},,Pune,https://csvimport{i}.in/about")
    r = client.post("/api/imports/prospects", headers=admin_headers, data={"source": "csv_import"},
                    files={"file": ("firms.csv", "\n".join(lines).encode(), "text/csv")})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["created"] + body["matched_existing"] == 30 and body["matched_existing"] >= 15  # same domain / phone


# ------------------------------------------------------------------ [12] startup without a database

def test_startup_waits_for_an_unreachable_database(monkeypatch, caplog):
    attempts, slept = [], []

    def flaky(_s):
        attempts.append(1)
        if len(attempts) < 4:
            raise OperationalError("SELECT 1", {}, Exception("connection to server at \"db\" failed: Connection refused"))

    async def no_wait(seconds):
        slept.append(seconds)

    monkeypatch.setattr(main, "_prepare_database", flaky)
    with caplog.at_level(logging.WARNING, logger="niveshaay"):
        assert asyncio.run(main.prepare_database(_pg_settings(), sleep=no_wait)) == 4
    assert slept == [2, 4, 8]  # backs off, up to STARTUP_RETRY_MAX_SECONDS
    assert "Database not reachable (attempt 1)" in caplog.text and "Connection refused" in caplog.text


def test_startup_backoff_is_capped_and_other_errors_still_stop_it(monkeypatch):
    calls, slept = [0], []

    def down(_s):
        calls[0] += 1
        if calls[0] <= 8:
            raise OperationalError("SELECT 1", {}, Exception("timeout"))

    async def no_wait(seconds):
        slept.append(seconds)

    monkeypatch.setattr(main, "_prepare_database", down)
    asyncio.run(main.prepare_database(_pg_settings(), sleep=no_wait))
    assert max(slept) == main.STARTUP_RETRY_MAX_SECONDS and slept[-1] == 60

    def broken_migration(_s):
        raise ProgrammingError("ALTER TABLE", {}, Exception("syntax error"))

    monkeypatch.setattr(main, "_prepare_database", broken_migration)
    with pytest.raises(ProgrammingError):
        asyncio.run(main.prepare_database(_pg_settings(), sleep=no_wait))


def _pg_settings():
    return get_settings().model_copy(update={"database_url": "postgresql://hub@db.example/hub"})


# Messages exactly as psycopg gives them (SQLSTATE None while connecting), checked against local PostgreSQL.
_FATAL_AT_CONNECT = [
    'connection failed: connection to server at "127.0.0.1", port 5432 failed: FATAL:  password authentication failed for user "hub"',
    'connection failed: connection to server at "127.0.0.1", port 5432 failed: FATAL:  database "hubx" does not exist',
    'connection failed: connection to server at "127.0.0.1", port 5432 failed: server does not support SSL, but SSL was required',
    'connection failed: connection to server at "10.0.0.5", port 5432 failed: root certificate file "C:/x.pem" does not exist',
    'connection failed: FATAL:  no pg_hba.conf entry for host "10.0.0.9", user "hub", database "hub", no encryption',
]
_TRANSIENT_AT_CONNECT = [
    "connection timeout expired",
    "[Errno 11001] getaddrinfo failed",
    'connection failed: connection to server at "127.0.0.1", port 5432 failed: Connection refused',
    'connection failed: connection to server at "127.0.0.1", port 5432 failed: FATAL:  the database system is starting up',
    "consuming input failed: server closed the connection unexpectedly",
]


class _PgErr(Exception):
    def __init__(self, msg, sqlstate=None):
        super().__init__(msg)
        self.sqlstate = sqlstate


def test_startup_gives_up_at_once_on_settings_that_waiting_cannot_fix(monkeypatch, caplog):
    for msg in _FATAL_AT_CONNECT:
        assert not main.database_unreachable(OperationalError("connect", {}, _PgErr(msg))), msg
    for msg in _TRANSIENT_AT_CONNECT:
        assert main.database_unreachable(OperationalError("connect", {}, _PgErr(msg))), msg
    assert main.database_unreachable(OperationalError("x", {}, _PgErr("terminating connection", "08006")))
    assert main.database_unreachable(OperationalError("x", {}, _PgErr("starting up", "57P03")))
    assert not main.database_unreachable(OperationalError("x", {}, _PgErr("deadlock detected", "40P01")))
    assert not main.database_unreachable(OperationalError("x", {}, _PgErr("disk I/O error")), sqlite=True)

    calls = []

    def wrong_password(_s):
        calls.append(1)
        raise OperationalError("connect", {}, _PgErr(_FATAL_AT_CONNECT[0]))

    async def no_wait(seconds):
        raise AssertionError("must not wait")

    monkeypatch.setattr(main, "_prepare_database", wrong_password)
    with caplog.at_level(logging.ERROR, logger="niveshaay"), pytest.raises(OperationalError):
        asyncio.run(main.prepare_database(_pg_settings(), sleep=no_wait))
    assert calls == [1] and "not retrying" in caplog.text


# ------------------------------------------------------------------ [15] CA path in a shallow install

def test_default_ca_file_does_not_fail_in_a_shallow_install(tmp_path):
    assert default_ca_file(Path("/app")).name == "aws-rds-global-bundle.pem"  # the standalone image: no IndexError
    (tmp_path / "certs").mkdir()
    (tmp_path / "certs" / "aws-rds-global-bundle.pem").write_text("x")
    assert default_ca_file(tmp_path / "backend") == tmp_path / "certs" / "aws-rds-global-bundle.pem"


def test_weak_secret_keys_are_recognised():
    from app.config import weak_secret_key

    for weak in (None, "", "short", "change-me-in-production", "x" * 31, "please-replace-this-value-with-a-real-one-now"):
        assert weak_secret_key(weak), weak
    assert not weak_secret_key("q7V0f2kz-9mWm3nC1uP8yX4tR6sB0aLdE5gHjK")


# ------------------------------------------------------------------ round 3

def _audits(action):
    from app.models import AuditLog
    with SessionLocal() as s:
        return [a.details for a in s.scalars(select(AuditLog).where(AuditLog.action == action).order_by(AuditLog.id))]


def test_a_failed_amfi_import_saves_nothing_as_before(client, monkeypatch):
    """[12] As before the move: the whole file is one transaction. A row failing in the second chunk leaves
    nothing from the file behind (no registrations, firms or audit row), and the upload reports the error."""
    from app.api import operations
    monkeypatch.setattr(amfi_import, "CHUNK_ROWS", 5)
    rows = _amfi_rows(774, 12)
    real, calls = amfi_import._import_row, [0]

    def failing_in_chunk_two(*a, **k):
        calls[0] += 1
        if calls[0] == 8:
            raise RuntimeError("disk full")
        return real(*a, **k)

    monkeypatch.setattr(amfi_import, "_import_row", failing_in_chunk_two)
    before = len(_audits("import.amfi"))
    with SessionLocal() as s, pytest.raises(RuntimeError):
        operations._run_amfi_import(s, _amfi_xlsx(rows), "partial.xlsx", None, "directory", True, None, False)
    with SessionLocal() as s:
        assert not any(s.scalar(select(DistributorRegistration).where(DistributorRegistration.arn == r["ARN"])) for r in rows)
        assert not s.scalar(select(func.count()).select_from(Organization).where(Organization.name.in_([r["ARN Holder's Name"] for r in rows])))
    assert len(_audits("import.amfi")) == before


def test_a_failed_csv_import_saves_nothing_as_before(client, admin_headers, monkeypatch):
    """[12] The CSV prospect import is all-or-nothing too (as before), while still working in chunks."""
    from app.api import operations
    from app.services import ingest

    monkeypatch.setattr(operations, "IMPORT_CHUNK", 5)
    calls = [0]

    def failing_in_chunk_two(*a, **k):
        calls[0] += 1
        if calls[0] == 8:
            raise RuntimeError("disk full")
        return ingest.ingest_prospect(*a, **k)

    monkeypatch.setattr(operations, "ingest_prospect", failing_in_chunk_two)
    before = len(_audits("import.prospects"))
    lines = ["name,website,city,source_url"] + [f"Partial Csv Firm {i},partialcsv{i}.in,Pune,https://partialcsv{i}.in/" for i in range(12)]
    with pytest.raises(RuntimeError):
        client.post("/api/imports/prospects", headers=admin_headers, data={"source": "csv_import"},
                    files={"file": ("partial.csv", chr(10).join(lines).encode(), "text/csv")})
    with SessionLocal() as s:
        assert not any(s.scalar(select(Organization).where(Organization.name == f"Partial Csv Firm {i}")) for i in range(12))
    assert len(_audits("import.prospects")) == before


def test_a_chunked_csv_import_scores_every_firm(client, admin_headers, monkeypatch):
    from app.api import operations
    monkeypatch.setattr(operations, "IMPORT_CHUNK", 5)
    lines = ["name,website,city,source_url"] + [f"Whole Csv Firm {i},wholecsv{i}.in,Pune,https://wholecsv{i}.in/" for i in range(12)]
    r = client.post("/api/imports/prospects", headers=admin_headers, data={"source": "csv_import"},
                    files={"file": ("whole.csv", chr(10).join(lines).encode(), "text/csv")})
    assert r.status_code == 200 and r.json()["created"] == 12, r.text
    with SessionLocal() as s:
        orgs = [s.scalar(select(Organization).where(Organization.name == f"Whole Csv Firm {i}")) for i in range(12)]
        assert all(orgs) and all(o.lead_score is not None for o in orgs)
    assert set(_audits("import.prospects")[-1]) == {"created", "matched", "source"}  # the old audit details


def _codes(db, names):
    return [db.scalar(select(Organization.prospect_code).where(Organization.name == n)) for n in names]


def _num(code):
    return int(code.split("-")[1])


def test_prospect_codes_have_no_gaps_across_imports_and_manual_adds(client, admin_headers, db, monkeypatch):
    """[17] As before the move (SQLite: max(id) + 1), prospect codes run on without gaps: a chunked import
    whose last rows match existing firms, then a firm added by hand, then a failed (rolled back) import, then
    another hand-added firm."""
    from app.api import operations
    monkeypatch.setattr(operations, "IMPORT_CHUNK", 4)
    db.commit()
    top = db.scalar(select(func.max(Organization.id))) or 0
    lines = ["name,website,city,source_url"] + [f"Gapless Firm {i},gapless{i}.in,Pune,https://gapless{i}.in/" for i in range(6)]
    lines += [f"Gapless Firm {i},gapless{i}.in,Pune,https://gapless{i}.in/" for i in range(2)]  # match, create nothing
    r = client.post("/api/imports/prospects", headers=admin_headers, data={"source": "csv_import"},
                    files={"file": ("gapless.csv", chr(10).join(lines).encode(), "text/csv")})
    assert r.status_code == 200 and r.json()["created"] == 6, r.text
    _firm(client, admin_headers, "Gapless Hand Firm", 701)

    calls = [0]
    from app.services import ingest

    def fail_late(*a, **k):
        calls[0] += 1
        if calls[0] == 3:
            raise RuntimeError("boom")
        return ingest.ingest_prospect(*a, **k)

    monkeypatch.setattr(operations, "ingest_prospect", fail_late)
    bad = ["name,website,city,source_url"] + [f"Rolled Back Firm {i},rolledback{i}.in,Pune,https://rb{i}.in/" for i in range(4)]
    with pytest.raises(RuntimeError):
        client.post("/api/imports/prospects", headers=admin_headers, data={"source": "csv_import"},
                    files={"file": ("bad.csv", chr(10).join(bad).encode(), "text/csv")})
    _firm(client, admin_headers, "Gapless Hand Firm Two", 702)

    db.expire_all()
    codes = _codes(db, [f"Gapless Firm {i}" for i in range(6)] + ["Gapless Hand Firm", "Gapless Hand Firm Two"])
    assert [_num(c) for c in codes] == list(range(top + 1, top + 9)), codes
    for c in codes:
        assert db.scalar(select(Organization.id).where(Organization.prospect_code == c)) == _num(c)


@pytest.mark.skipif(not PG, reason="SQLite has one writer; the lock is PostgreSQL's")
def test_prospect_codes_stay_gap_free_when_firms_are_added_at_the_same_time(db):
    """[17] Several connections adding firms at once (an import, a job, a hand-added firm) never collide and
    leave no gap."""
    import threading

    from app.services.ingest import RawProspect, ingest_prospect
    db.commit()
    top = db.scalar(select(func.max(Organization.id))) or 0
    errors = []

    def worker(w):
        try:
            for i in range(5):
                with SessionLocal() as s:
                    n = f"Concurrent Firm {w}-{i}"
                    ingest_prospect(s, RawProspect(name=n, source_key=SourceKey.CSV_IMPORT, website=f"conc{w}x{i}.in",
                                                   city="Pune", source_url=f"https://conc{w}x{i}.in/"))
                    s.commit()
        except Exception as e:  # noqa: BLE001
            errors.append(e)

    threads = [threading.Thread(target=worker, args=(w,)) for w in range(3)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(60)
    assert not errors, errors
    db.expire_all()
    ids = sorted(db.scalars(select(Organization.id).where(Organization.name.like("Concurrent Firm %"))))
    assert ids == list(range(top + 1, top + 16)), ids


@pytest.mark.skipif(not PG, reason="ids come from IdPool on PostgreSQL only")
def test_new_firm_ids_need_no_query_per_firm(db):
    """[4] An import still needs no round trip per new firm: the lock and the highest id are read once per
    transaction, then ids count up from there."""
    from app.services.ingest import IdPool

    db.commit()
    top = db.scalar(select(func.max(Organization.id))) or 0
    db.commit()
    pool = IdPool(db)
    with _count_statements() as n:
        ids = []
        for _ in range(120):
            o = Organization(name="Block")
            pool.assign(o)
            ids.append(o.id)
    db.rollback()
    assert n[0] <= 2, n[0]
    assert ids == list(range(top + 1, top + 121))


def test_enrolling_answers_at_once_and_sends_in_the_background(client, admin_headers, mail, monkeypatch):
    """[7] The request only starts the pass; the sending happens on the sender's own connection."""
    import time

    monkeypatch.setattr(comm, "REQUEST_WAIT", 0)
    real = comm.send_email

    def slow(*a, **k):
        time.sleep(1.0)
        return real(*a, **k)

    monkeypatch.setattr(comm, "send_email", slow)
    oid = _firm(client, admin_headers, "Background Sender Firm", 900)
    track = next(t for t in client.get("/api/comm/tracks", headers=admin_headers).json() if t["key"] == "new_distributor")
    t0 = time.monotonic()
    r = client.post("/api/comm/enroll", headers=admin_headers, json={"organization_ids": [oid], "track_id": track["id"], "approve": True})
    took = time.monotonic() - t0
    assert r.json()["enrolled"] == 1 and r.json()["sending"] is True and took < 0.9, (r.json(), took)
    r = client.post("/api/comm/process-now", headers=admin_headers)
    assert r.status_code == 200 and r.json() == {"sending": True}
    assert comm.wait_idle(30)
    assert _sent(oid) == 1 and len(mail) == 1


def test_enrolling_and_process_now_wait_for_the_pass_and_answer_with_its_counts_as_before(client, admin_headers, mail):
    """[3]+[4] As before the move: enrolling sends the first step within the request and answers
    {enrolled, errors}; "Process now" answers with the pass's counts."""
    oid = _firm(client, admin_headers, "Waiting Sender Firm", 903)
    track = next(t for t in client.get("/api/comm/tracks", headers=admin_headers).json() if t["key"] == "new_distributor")
    r = client.post("/api/comm/enroll", headers=admin_headers, json={"organization_ids": [oid], "track_id": track["id"], "approve": True})
    assert r.status_code == 200 and set(r.json()) == {"enrolled", "errors"} and r.json()["enrolled"] == 1, r.json()
    assert _sent(oid) == 1 and len(mail) == 1  # sent before the answer came back
    r = client.post("/api/comm/process-now", headers=admin_headers)
    body = r.json()
    assert r.status_code == 200 and {"processed", "sent", "failed", "skipped", "held", "stopped", "completed"} <= set(body), body
    assert "sending" not in body and "busy" not in body


def test_process_now_waits_for_a_running_pass_then_runs_its_own(client, admin_headers, mail, monkeypatch):
    """[4] A pass already running (the minute sender) is waited for, then this request runs its own pass and
    answers with its counts; it never comes back early with nothing, and nothing is sent twice."""
    import threading
    import time

    oid = _firm(client, admin_headers, "Busy Pass Firm", 904)
    track = next(t for t in client.get("/api/comm/tracks", headers=admin_headers).json() if t["key"] == "new_distributor")
    real, started = comm.send_email, threading.Event()

    def slow(*a, **k):
        started.set()
        time.sleep(1.5)
        return real(*a, **k)

    monkeypatch.setattr(comm, "send_email", slow)
    monkeypatch.setattr(comm, "REQUEST_WAIT", 0)
    client.post("/api/comm/enroll", headers=admin_headers, json={"organization_ids": [oid], "track_id": track["id"], "approve": True})
    assert started.wait(10)  # the enrolment's pass is now sending (slowly), in the background
    monkeypatch.setattr(comm, "REQUEST_WAIT", 60.0)
    t0 = time.monotonic()
    r = client.post("/api/comm/process-now", headers=admin_headers)
    body = r.json()
    assert r.status_code == 200 and "processed" in body and "sending" not in body, body
    assert time.monotonic() - t0 > 0.5  # it waited for the running pass
    assert comm.wait_idle(30)
    assert _sent(oid) == 1 and len(mail) == 1


def test_export_rows_come_in_id_order_as_before(client, admin_headers, db):
    """[16] SQLite returned firms in id order; the export keeps that order on PostgreSQL."""
    import io as _io

    ids = [_firm(client, admin_headers, f"Export Order Firm {i}", 910 + i) for i in range(5)]
    for oid in reversed(ids):  # updated newest first, so a heap's physical order would differ from id order
        o = db.get(Organization, oid)
        o.remarks = "touched"
        db.commit()
    r = client.post("/api/exports", headers=admin_headers, json={"export_type": "all", "file_format": "csv"})
    assert r.status_code == 200, r.text
    from app.models import ExportJob
    from app.services import filestore as fs
    job = db.get(ExportJob, r.json()["id"])
    df = pd.read_csv(_io.BytesIO(fs.get(db, job.file_path).content))
    codes = [c for c in df.iloc[:, 0] if isinstance(c, str)]
    nums = [int(c.split("-")[1]) for c in codes]
    assert nums == sorted(nums), nums[:20]


def test_dashboard_and_duplicates_keep_the_old_order(client, admin_headers, db):
    """[19] Ties in the dashboard's category counts come in category order (no category first), sources in
    key order, and duplicate pairs with the same score in id order, as SQLite gave them before the move."""
    from app.models import DuplicateCandidate
    ov = client.get("/api/dashboard/overview", headers=admin_headers).json()
    cats = [(-c["count"], c["category"] != "Unclassified", c["category"]) for c in ov["by_category"]]
    assert cats == sorted(cats), cats
    srcs = [s["source"] for s in ov["by_source"]]
    assert srcs == sorted(srcs), srcs
    a, b, c = (_firm(client, admin_headers, f"Dup Order Firm {i}", 920 + i) for i in range(3))
    for x, y in ((b, c), (a, b), (a, c)):
        db.add(DuplicateCandidate(org_a_id=x, org_b_id=y, score=0.777, status="pending", reasons=[]))
        db.commit()
    rows = client.get("/api/duplicates?status=pending&limit=500", headers=admin_headers).json()
    same = [r["id"] for r in rows if r["score"] == 0.777]
    assert len(same) == 3 and same == sorted(same), same


def test_migrations_leave_the_app_logging_alone():
    """[6] Running the migrations at start must not reset the root logger (alembic.ini's logging config)."""
    root = logging.getLogger()
    before = (list(root.handlers), root.level, logging.getLogger("niveshaay").disabled)
    main.migrate()
    assert (list(root.handlers), root.level, logging.getLogger("niveshaay").disabled) == before
