"""Round-4 review: each test reproduces one finding (written to fail on the round-3 code). Senders, Apify and
Claude are fakes; nothing leaves the machine."""
import io
import logging
import os
import threading
import time
from datetime import date, datetime, timedelta, timezone

import pandas as pd
import pytest
from sqlalchemy import func, select, text
from sqlalchemy.exc import OperationalError

from app import main
from app.api import operations
from app.config import get_settings
from app.connectors import apify_linkedin
from app.connectors.apify_linkedin import ApifyLinkedIn, RunResult
from app.connectors.website import WebsiteResult
from app.db import SessionLocal, engine
from app.jobs import handlers, runner
from app.models import (ApiUsage, AuditLog, BusinessContact, CommMessage, DiscoveryJob, DistributorRegistration, LeadScore,
                        Organization)
from app.services import amfi_import, dedup, scoring, usage
from app.services import communications as comm
from tests.test_linkedin_people import FakeApify, _company, _org, _person
from tests.test_sender_and_pools import _enr, _enrol_two, _pass, _sent, mail  # noqa: F401

PG = engine.dialect.name == "postgresql"
FUTURE = (date.today() + timedelta(days=400)).strftime("%d-%b-%Y")


@pytest.fixture(autouse=True)
def _migrated(client):
    """Every test here needs the schema, which the app creates when it starts."""


# ------------------------------------------------------------------ [0] chunk boundaries and scores

def _xlsx(rows):
    buf = io.BytesIO()
    pd.DataFrame(rows).to_excel(buf, index=False)
    return buf.getvalue()


def _stale_rows(tag):
    base = {"Address": "FC Road, Pune 411004", "Pin": "411004", "City": "Pune", "ARN Valid Till": FUTURE, "KYD Compliant": "Yes"}
    return [
        {**base, "ARN": f"ARN-{tag}01", "ARN Holder's Name": f"Stale{tag} Wealth Pvt Ltd", "Telephone (O)": f"98{tag}00001", "Email": ""},
        {**base, "ARN": f"ARN-{tag}02", "ARN Holder's Name": f"Filler{tag} Capital Pvt Ltd", "Telephone (O)": f"98{tag}00002", "Email": ""},
        {**base, "ARN": f"ARN-{tag}03", "ARN Holder's Name": f"Stale{tag} Wealth Pvt Ltd", "Telephone (O)": f"98{tag}00001",
         "Email": f"desk@stale{tag}.in"},
    ]


def _import_and_read(monkeypatch, tag, chunk):
    monkeypatch.setattr(amfi_import, "CHUNK_ROWS", chunk)
    with SessionLocal() as s:
        operations._run_amfi_import(s, _xlsx(_stale_rows(tag)), f"t{tag}.xlsx", None, "directory", True, None, False)
    with SessionLocal() as s:
        reg = s.scalar(select(DistributorRegistration).where(DistributorRegistration.arn == f"ARN-{tag}01"))
        org = s.get(Organization, reg.organization_id)
        ls = s.scalar(select(LeadScore).where(LeadScore.organization_id == org.id, LeadScore.is_current.is_(True)))
        return org.lead_score, ls.total if ls else None, sorted(org.review_reasons or [])


def test_a_firm_seen_again_in_a_later_chunk_is_scored_on_all_its_rows(monkeypatch):
    one = _import_and_read(monkeypatch, 41, 1000)
    two = _import_and_read(monkeypatch, 42, 2)
    assert one == two, (one, two)


# ------------------------------------------------------------------ [1] TLS drops and server restarts are transient

@pytest.mark.parametrize("msg,state", [
    ("consuming input failed: SSL connection has been closed unexpectedly", None),
    ("SSL SYSCALL error: EOF detected", None),
    ('connection failed: connection to server at "10.0.0.5", port 5432 failed: SSL SYSCALL error: Connection reset by peer', None),
    ("SSL error: unexpected eof while reading", None),
    ("terminating connection due to administrator command", "57P01"),
    ("terminating connection due to crash of another server process", "57P02"),
    ("the database system is starting up", "57P03"),
])
def test_dropped_tls_connections_and_restarts_are_waited_out(msg, state):
    class E(Exception):
        sqlstate = state

    assert main.database_unreachable(OperationalError("x", {}, E(msg)))


@pytest.mark.parametrize("msg", [
    'connection failed: connection to server at "10.0.0.5", port 5432 failed: server does not support SSL, but SSL was required',
    'connection failed: root certificate file "C:/x/ca.pem" does not exist',
    'connection failed: certificate verify failed',
    'invalid sslmode value: "sometimes"',
    'connection failed: FATAL:  password authentication failed for user "hub"',
])
def test_tls_configuration_errors_still_stop_the_start(msg):
    class E(Exception):
        sqlstate = None

    assert not main.database_unreachable(OperationalError("x", {}, E(msg)))


# ------------------------------------------------------------------ [2] the import's audit row survives a later failure

def test_an_amfi_import_whose_scoring_pass_fails_saves_nothing_as_before(monkeypatch):
    """[12] One transaction, as before: the scoring pass after the rows failing rolls back the rows and the audit."""
    real, calls = scoring.compute, [0]

    def fails_after_import(db, org, batch=None):
        if getattr(fails_after_import, "armed", False):
            raise RuntimeError("scoring broke")
        return real(db, org, batch)

    monkeypatch.setattr(operations.scoring, "compute", fails_after_import)
    real_import = amfi_import.import_amfi_file

    def import_then_arm(*a, **k):
        out = real_import(*a, **k)
        fails_after_import.armed = True
        return out

    monkeypatch.setattr(operations.amfi_import, "import_amfi_file", import_then_arm)
    with SessionLocal() as s:
        s.add(Organization(name="Unscored Elsewhere Firm", normalized_name="unscored elsewhere firm"))  # needs the global pass
        s.commit()
        with pytest.raises(RuntimeError):
            operations._run_amfi_import(s, _xlsx(_stale_rows(43)), "audited.xlsx", None, "directory", True, None, False)
    with SessionLocal() as s:
        assert s.scalar(select(func.count()).select_from(AuditLog).where(
            AuditLog.action == "import.amfi", AuditLog.entity_id == "audited.xlsx")) == 0


# ------------------------------------------------------------------ [9] usage counts are atomic

def test_usage_counts_add_up_across_sessions_with_stale_copies():
    a, b = SessionLocal(), SessionLocal()
    try:
        usage.record(a, "test_stale", 1, 0.1)
        a.commit()
        usage.record(b, "test_stale", 1, 0.1)
        b.commit()
        assert usage.today(a, "test_stale")[0] == 2  # a sees b's spend, not its own old copy
        usage.record(a, "test_stale", 1, 0.1)
        a.commit()
    finally:
        a.close()
        b.close()
    with SessionLocal() as s:
        req, cost = usage.today(s, "test_stale")
    assert req == 3 and abs(cost - 0.3) < 1e-9


@pytest.mark.skipif(not PG, reason="concurrent writers: PostgreSQL")
def test_first_spend_of_the_day_from_several_sessions_at_once():
    errors, start = [], threading.Barrier(3)

    def spend():
        try:
            start.wait(5)
            for _ in range(10):
                with SessionLocal() as s:
                    usage.record(s, "test_race", 1, 0.01)
                    s.commit()
        except Exception as e:  # noqa: BLE001
            errors.append(repr(e)[:200])

    ts = [threading.Thread(target=spend) for _ in range(3)]
    for t in ts:
        t.start()
    for t in ts:
        t.join(60)
    with SessionLocal() as s:
        req, cost = usage.today(s, "test_race")
    assert not errors and req == 30 and abs(cost - 0.30) < 1e-9, (errors, req, cost)


# ------------------------------------------------------------------ [7] [8] LinkedIn: no connection or lock held over Apify

@pytest.mark.skipif(not PG, reason="the 3-connection API pool is PostgreSQL's")
def test_linkedin_searches_do_not_hold_api_connections(client, admin_headers, monkeypatch):
    oids = [client.post("/api/prospects", headers=admin_headers, json={
        "name": f"Poolfree Firm {i} Wealth", "website": f"poolfree{i}.in", "city": "Pune",
        "source_url": f"https://poolfree{i}.in"}).json()["id"] for i in range(3)]
    seen = []

    class Slow(FakeApify):
        def search_companies(self, query, max_items=5):
            seen.append(engine.pool.checkedout())
            time.sleep(3)
            n = query.split()[2] if len(query.split()) > 2 else "0"
            return RunResult(items=[_company(query.title(), f"poolfree{n}", 900 + int(n), city="Pune")], cost_usd=0.008)

        def company_employees(self, url, titles, max_items):
            seen.append(engine.pool.checkedout())
            time.sleep(1)
            return RunResult(items=[_person("Asha", "K", "Managing Partner", 900)], cost_usd=0.035)

    monkeypatch.setattr(apify_linkedin, "configured", lambda: True)
    monkeypatch.setattr(apify_linkedin, "get_client", lambda: Slow())
    monkeypatch.setattr(ApifyLinkedIn, "budget", lambda self: {})
    monkeypatch.setattr(engine.pool, "_timeout", 2)
    codes = {}

    def search(oid):
        codes[oid] = client.post(f"/api/prospects/{oid}/linkedin/people", headers=admin_headers, json={}).status_code

    ts = [threading.Thread(target=search, args=(o,)) for o in oids]
    for t in ts:
        t.start()
    time.sleep(1.5)
    other = client.get("/api/linkedin/status", headers=admin_headers).status_code
    for t in ts:
        t.join(60)
    assert other == 200 and set(codes.values()) == {200}, (other, codes, seen)
    assert max(seen) < 3, seen


@pytest.mark.skipif(not PG, reason="row locks: PostgreSQL")
def test_linkedin_job_holds_no_row_locks_during_apify_runs(db, monkeypatch):
    a = _org(db, "Lockfree Alpha Wealth Pvt Ltd", website="https://lockfreealpha.in")
    a.lead_priority, a.lead_score = "High Priority", 95
    db.commit()
    org_id, seen = a.id, {}

    def probe(name, sql, params):
        with SessionLocal() as s:
            s.execute(text("SET LOCAL lock_timeout = '2s'"))
            try:
                s.execute(text(sql), params)
                s.commit()
                seen[name] = "ok"
            except Exception as e:  # noqa: BLE001
                s.rollback()
                seen[name] = f"BLOCKED: {type(getattr(e, 'orig', e)).__name__}"

    class SlowFake(FakeApify):
        def search_companies(self, query, max_items=5):
            return RunResult(items=[_company(query.title(), "lockfreealpha", 881)], cost_usd=0.008)

        def company_employees(self, url, titles, max_items):
            probe("org", "UPDATE organizations SET state = state WHERE id = :i", {"i": org_id})
            probe("usage", "UPDATE api_usage SET requests = requests WHERE provider = 'apify'", {})
            return RunResult(items=[_person("Dev", "Ownerx", "Director", 881)], cost_usd=0.035)

    monkeypatch.setattr(apify_linkedin, "configured", lambda: True)
    monkeypatch.setattr(apify_linkedin, "get_client", lambda: SlowFake())
    job = runner.create_job(db, "linkedin_people", {"organization_ids": [org_id], "budget_usd": 1.0}, user_id=None, start=False)
    runner.run_job(job.id)
    db.expire_all()
    assert db.get(DiscoveryJob, job.id).status == "completed", db.get(DiscoveryJob, job.id).message
    assert seen == {"org": "ok", "usage": "ok"}, seen


# ------------------------------------------------------------------ [10] Celery with PostgreSQL is refused

def test_celery_with_postgresql_is_refused_at_start():
    s = get_settings().model_copy(update={"database_url": "postgresql://hub@db.example/hub", "use_celery": True})
    with pytest.raises(SystemExit) as e:
        main.check_deployment(s)
    assert "USE_CELERY" in str(e.value)
    main.check_deployment(get_settings().model_copy(update={"database_url": "postgresql://hub@db.example/hub", "use_celery": False}))
    main.check_deployment(get_settings().model_copy(update={"database_url": "sqlite:///x.db", "use_celery": True}))


# ------------------------------------------------------------------ [11] one failing firm loses only its own work

def test_a_failing_firm_does_not_undo_the_firms_before_it(db, monkeypatch):
    orgs = [_org(db, f"Rollback Probe {n} Wealth", website=f"https://rollbackprobe{n}.in") for n in range(3)]
    for o in orgs:
        o.lead_score = None
    db.commit()
    ids = [o.id for o in orgs]
    real = scoring.compute

    def fail_on_second(s, org, batch=None):
        if org.id == ids[1]:
            raise RuntimeError("bad data")
        return real(s, org, batch)

    monkeypatch.setattr(handlers.scoring, "compute", fail_on_second)
    job = runner.create_job(db, "score", {"organization_ids": ids}, user_id=None, start=False)
    runner.run_job(job.id)
    db.expire_all()
    j = db.get(DiscoveryJob, job.id)
    scores = [db.get(Organization, i).lead_score for i in ids]
    assert scores[0] is not None and scores[1] is None and scores[2] is not None, scores
    assert j.completed_units == 3 and j.errors_count == 1, (j.completed_units, j.errors_count)


# ------------------------------------------------------------------ [12] a firm merged while a job runs is skipped

def test_a_firm_merged_while_a_job_runs_is_skipped(db, monkeypatch):
    a = _org(db, "Mergeskip Alpha Wealth", website="https://mergeskipalpha.in")
    b = _org(db, "Mergeskip Beta Capital", website="https://mergeskipbeta.in")
    c = _org(db, "Mergeskip Beta Capital Pvt Ltd", website="https://mergeskipbetacap.in")
    db.commit()
    ids = {"a": a.id, "b": b.id, "c": c.id}
    merged = []

    def fake_enrich(url, fetcher):
        if "alpha" in url and not merged:
            with SessionLocal() as s:  # a reviewer merges B into C while the job crawls A
                dedup.merge_organizations(s, ids["c"], ids["b"], None)
                s.commit()
            merged.append(True)
            time.sleep(handlers.MERGE_RECHECK_SECONDS + 0.1)
        dom = url.split("://", 1)[-1].strip("/")
        return WebsiteResult(start_url=url, final_url=url, reachable=True, emails={f"info@{dom}": url})

    monkeypatch.setattr(handlers, "MERGE_RECHECK_SECONDS", 0.2, raising=False)
    monkeypatch.setattr(handlers, "enrich_website", fake_enrich)
    monkeypatch.setattr(handlers, "PoliteFetcher", lambda: None)
    job = runner.create_job(db, "enrich_websites", {"organization_ids": list(ids.values()), "use_ai": False,
                                                    "only_unenriched": False}, user_id=None, start=False)
    runner.run_job(job.id)
    db.expire_all()
    assert not db.scalars(select(BusinessContact).where(BusinessContact.organization_id == ids["b"])).all()
    assert not db.scalars(select(LeadScore).where(LeadScore.organization_id == ids["b"], LeadScore.is_current.is_(True))).all()


# ------------------------------------------------------------------ [4] [5] the pass lock

@pytest.mark.skipif(not PG, reason="advisory lock: PostgreSQL")
def test_a_pass_that_loses_its_lock_connection_stops(client, admin_headers, mail):
    import psycopg

    sent, hooks = mail
    a, b, ea, eb = _enrol_two(client, admin_headers, 95)
    later = datetime.now(timezone.utc) + timedelta(days=4)
    key = comm._PASS_LOCK_KEY

    def holders(c):
        return [r[0] for r in c.execute(
            "select pid from pg_locks where locktype='advisory' and granted and objid=%s and objsubid=1 "
            "and database=(select oid from pg_database where datname=current_database())", (key & 0xFFFFFFFF,)).fetchall()]

    def kill_the_lock_holder(to):  # the pass's connection drops while Alpha's email is out
        if "passalpha95" not in to:  # another test's enrolment, due too: wait for Alpha's
            hooks.insert(0, kill_the_lock_holder)
            return
        with psycopg.connect(os.environ["TEST_DATABASE_URL"], autocommit=True) as c:
            for p in holders(c):
                c.execute("select pg_terminate_backend(%s)", (p,))

    hooks.append(kill_the_lock_holder)
    counts = _pass(later)
    assert _sent(b) == 1, counts  # Beta was not worked on without the lock
    assert counts.get("aborted"), counts
    with SessionLocal() as s:  # Alpha's send is recorded as in flight; a pass now does not call it unknown yet
        assert s.scalar(select(func.count()).select_from(CommMessage).where(
            CommMessage.organization_id == a, CommMessage.status == "sending")) == 1
    counts = _pass(later)
    assert _sent(b) == 2 and not counts.get("busy"), counts
    with SessionLocal() as s:
        assert s.scalar(select(func.count()).select_from(CommMessage).where(
            CommMessage.organization_id == a, CommMessage.status == "sending")) == 1


def test_a_pass_skipped_as_busy_for_long_is_logged(monkeypatch, caplog):
    monkeypatch.setattr(comm, "_busy_since", time.monotonic() - comm.BUSY_WARN_SECONDS - 1, raising=False)
    assert comm._local_pass.acquire(timeout=5)
    try:
        with caplog.at_level(logging.WARNING):
            assert comm.process_due()["busy"]
    finally:
        comm._local_pass.release()
    assert "busy" in caplog.text.lower() and "minutes" in caplog.text


def test_only_old_sending_rows_are_settled(db):
    org = _org(db, "Settle Probe Wealth")
    now = datetime.now(timezone.utc)
    young = CommMessage(organization_id=org.id, channel="email", status="sending", created_at=now)
    old = CommMessage(organization_id=org.id, channel="email", status="sending", created_at=now - timedelta(hours=1))
    db.add_all([young, old])
    db.commit()
    comm._settle_unknown(db)
    db.expire_all()
    assert db.get(CommMessage, young.id).status == "sending" and db.get(CommMessage, old.id).status == "failed"
