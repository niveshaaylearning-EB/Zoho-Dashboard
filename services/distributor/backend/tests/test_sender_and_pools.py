"""Round-3 review: one sending pass at a time, each enrolment claimed and re-read before it is worked on, the
intent recorded before a message goes out (a lost commit never causes a re-send), and background work that
can't starve itself of database connections. Senders are mocked."""
import threading
import time
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import func, select
from sqlalchemy.exc import OperationalError

from app import db as dbmod
from app.config import get_settings
from app.db import SessionLocal, engine
from app.enums import JobStatus
from app.jobs import handlers, runner
from app.models import CommEnrollment, CommMessage, DiscoveryJob, JobEvent
from app.services import communications as comm

PG = engine.dialect.name == "postgresql"


def _firm(client, h, name, n):
    slug = name.lower().replace(" ", "")
    r = client.post("/api/prospects", headers=h, json={
        "name": name, "website": f"{slug}.in", "email": f"hello@{slug}.in", "phone": f"+91 98202 88{n:03d}",
        "city": "Pune", "source_url": f"https://{slug}.in/contact"})
    assert r.status_code == 200, r.text
    return r.json()["id"]


@pytest.fixture
def mail(monkeypatch):
    s = get_settings()
    monkeypatch.setattr(s, "smtp_host", "smtp.test.local")
    monkeypatch.setattr(s, "email_from", "partners@niveshaay.com")
    sent, hooks = [], []

    def fake(to, subject, body, attachment=None, reply_to=None):
        sent.append((to, subject))
        if hooks:
            hooks.pop(0)(to)
        return f"<id{len(sent)}>"

    monkeypatch.setattr(comm, "send_email", fake)
    return sent, hooks


def _wait_for_sender():
    """Enrolling starts a background pass; let it finish before the test drives passes itself."""
    for _ in range(200):
        if not getattr(comm, "pass_running", lambda: False)():
            return
        time.sleep(0.05)
    raise AssertionError("background sending pass did not finish")


def _enrol_two(client, h, tag):
    a, b = _firm(client, h, f"Pass Alpha {tag}", 10 + tag), _firm(client, h, f"Pass Beta {tag}", 60 + tag)
    track = next(t for t in client.get("/api/comm/tracks", headers=h).json() if t["key"] == "new_distributor")
    for oid in (a, b):
        r = client.post("/api/comm/enroll", headers=h, json={"organization_ids": [oid], "track_id": track["id"], "approve": True})
        assert r.json()["enrolled"] == 1, r.text
        _wait_for_sender()
    with SessionLocal() as s:
        ea, eb = (s.scalar(select(CommEnrollment).where(CommEnrollment.organization_id == o)) for o in (a, b))
        eb.next_due_at = ea.next_due_at + timedelta(minutes=1)  # Alpha is worked on first
        s.commit()
        return a, b, ea.id, eb.id


def _sent(org_id, status="sent"):
    with SessionLocal() as s:
        return s.scalar(select(func.count()).select_from(CommMessage).where(CommMessage.organization_id == org_id,
                                                                             CommMessage.status == status))


def _enr(eid):
    with SessionLocal() as s:
        e = s.get(CommEnrollment, eid)
        return e.status, e.step_index, e.stopped_reason


def _pass(now):
    with SessionLocal() as s:
        return comm.process_due(s, now=now)


# ------------------------------------------------------------------ [0] overlapping passes

def test_overlapping_passes_send_each_message_once(client, admin_headers, mail):
    sent, hooks = mail
    a, b, ea, eb = _enrol_two(client, admin_headers, 1)
    assert _sent(a) == 1 and _sent(b) == 1  # day-0 emails
    later = datetime.now(timezone.utc) + timedelta(days=4)
    second = {}
    # While the first pass is sending Alpha's day-3 email, another pass starts (scheduler tick, Celery, a request).
    hooks.append(lambda to: second.update(result=_pass(later)))
    first = _pass(later)
    assert _sent(a) == 2 and _sent(b) == 2, (first, second, _enr(ea), _enr(eb))  # each day-3 email exactly once
    assert second["result"].get("busy") is True  # the overlapping pass stood aside


# ------------------------------------------------------------------ [1] stale state within a pass

def test_stop_pressed_during_a_pass_is_honoured(client, admin_headers, mail):
    sent, hooks = mail
    a, b, ea, eb = _enrol_two(client, admin_headers, 2)
    later = datetime.now(timezone.utc) + timedelta(days=4)
    # While Alpha's day-3 email goes out, someone presses Stop on Beta (another request, another session).
    hooks.append(lambda to: client.post(f"/api/comm/enrollments/{eb}/stop", headers=admin_headers).raise_for_status())
    counts = _pass(later)
    assert _sent(b) == 1, (counts, _enr(eb))  # Beta got nothing more
    assert _enr(eb)[0] == "stopped" and "Stopped by" in _enr(eb)[2]
    assert _enr(ea)[0] == "completed"


def test_stop_during_a_send_is_not_overwritten_by_completed(client, admin_headers, mail):
    sent, hooks = mail
    a, b, ea, eb = _enrol_two(client, admin_headers, 3)
    later = datetime.now(timezone.utc) + timedelta(days=4)
    # Stop pressed on Alpha while Alpha's own last email is going out.
    hooks.append(lambda to: client.post(f"/api/comm/enrollments/{ea}/stop", headers=admin_headers).raise_for_status())
    _pass(later)
    assert _enr(ea)[0] == "stopped"  # not turned into "completed"


# ------------------------------------------------------------------ [2] lost commit after a send

def test_a_failed_commit_after_sending_never_causes_a_resend(client, admin_headers, mail, monkeypatch):
    sent, hooks = mail
    a, b, ea, eb = _enrol_two(client, admin_headers, 4)
    later = datetime.now(timezone.utc) + timedelta(days=4)
    from sqlalchemy.orm import Session

    real_commit = Session.commit
    state = {"armed": False}

    def flaky_commit(self):
        if state["armed"]:
            state["armed"] = False
            raise OperationalError("COMMIT", {}, Exception("server closed the connection unexpectedly"))
        return real_commit(self)

    hooks.append(lambda to: state.update(armed=True))  # the first commit after Alpha's day-3 email fails
    monkeypatch.setattr(Session, "commit", flaky_commit)
    monkeypatch.setattr(comm, "SENDING_GRACE", timedelta(0))  # 5 minutes in production (a send may be in flight)
    _pass(later)
    _pass(later + timedelta(minutes=61))
    _pass(later + timedelta(days=1))
    alpha = [x for x in sent if x[0].startswith("hello@passalpha4")]
    assert len(alpha) == 2, alpha  # day-0 + day-3 once, never again
    # The message whose outcome was not recorded is shown as a failure to check by hand, not left "sending".
    with SessionLocal() as s:
        rows = s.scalars(select(CommMessage).where(CommMessage.organization_id == a).order_by(CommMessage.id)).all()
        assert [m.status for m in rows if m.channel == "email"] in (["sent", "sent"], ["sent", "failed"])
        unknown = [m for m in rows if m.status == "failed"]
        assert all("not re-sent" in (m.detail or "") for m in unknown)
        assert not [m for m in rows if m.status == "sending"]


# ------------------------------------------------------------------ [5] background connections

def _job_engine():
    return getattr(dbmod, "job_engine", dbmod.background_engine)


@pytest.mark.skipif(not PG, reason="connection pools are PostgreSQL-only (SQLite uses one engine)")
def test_a_job_that_cannot_get_a_connection_is_marked_failed(db, monkeypatch):
    job = runner.create_job(db, "score", {"organization_ids": [-1]}, user_id=None, start=False)
    pool = _job_engine().pool
    monkeypatch.setattr(pool, "_timeout", 0.5)
    held = [_job_engine().connect() for _ in range(pool.size())]
    try:
        runner.run_job(job.id)  # must not raise, must not leave the job queued
    finally:
        for c in held:
            c.close()
    db.expire_all()
    j = db.get(DiscoveryJob, job.id)
    assert j.status == JobStatus.FAILED and "connection" in (j.message or "").lower()
    assert db.scalar(select(func.count()).select_from(JobEvent).where(JobEvent.job_id == job.id, JobEvent.level == "error")) == 1


@pytest.mark.skipif(not PG, reason="connection pools are PostgreSQL-only (SQLite uses one engine)")
def test_the_sender_has_a_connection_of_its_own_while_jobs_hold_theirs(monkeypatch):
    pool = _job_engine().pool
    monkeypatch.setattr(pool, "_timeout", 0.5)
    held = [_job_engine().connect() for _ in range(pool.size())]
    try:
        t = time.monotonic()
        with dbmod.BackgroundSessionLocal() as s:  # what the comm-sender thread and the scheduler use
            comm.process_due(s, now=datetime.now(timezone.utc))
        assert time.monotonic() - t < 5
    finally:
        for c in held:
            c.close()


def test_local_jobs_run_at_once_as_before(db, monkeypatch):
    """[2] As before the move, every job starts straight away in its own thread (no queue of slots)."""
    running, peak, lock = [0], [0], threading.Lock()

    def slow(ctx):
        with lock:
            running[0] += 1
            peak[0] = max(peak[0], running[0])
        time.sleep(0.3)
        with lock:
            running[0] -= 1
        return "ok"

    monkeypatch.setitem(handlers.HANDLERS, handlers.JobType.SCORE, slow)
    monkeypatch.setattr(get_settings(), "use_celery", False)
    jobs = [runner.create_job(db, "score", {"organization_ids": [-1]}, user_id=None, start=False) for _ in range(4)]
    threads = [threading.Thread(target=runner.run_job, args=(j.id,)) for j in jobs]
    for t in threads:
        t.start()
    for t in threads:
        t.join(30)
    db.expire_all()
    assert [db.get(DiscoveryJob, j.id).status for j in jobs] == [JobStatus.COMPLETED] * 4
    assert peak[0] == 4, peak[0]
