"""Round 5 [3]: an enrolment's progress through a sequence must not move when steps are switched off or on (or
reordered). Before, it was an index into the list of ACTIVE steps: deactivating an earlier step skipped
someone's next step, and re-activating one sent a step already sent. Senders are mocked."""
import importlib.util
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
from sqlalchemy import select

from app.db import SessionLocal
from app.models import CommEnrollment, CommMessage, CommStep, CommTrack
from app.services import communications as comm
from tests.test_sender_and_pools import _firm, _pass, mail  # noqa: F401


def _track(tag, delays, active=None):
    """A sequence of email steps, one per delay (days after enrolment)."""
    with SessionLocal() as s:
        t = CommTrack(key=f"steps_{tag}", name=f"Steps {tag}", kind="sequence")
        for i, d in enumerate(delays):
            t.steps.append(CommStep(position=i, channel="email", delay_days=d, subject=f"S{tag} day {d}", body="Hello",
                                    is_active=True if active is None else active[i]))
        s.add(t)
        s.commit()
        return t.id, [st.id for st in sorted(t.steps, key=lambda x: x.position)]


def _enrol(client, h, track_id, name, n):
    oid = _firm(client, h, name, n)
    r = client.post("/api/comm/enroll", headers=h, json={"organization_ids": [oid], "track_id": track_id, "approve": True})
    assert r.json()["enrolled"] == 1, r.text
    with SessionLocal() as s:
        return oid, s.scalar(select(CommEnrollment.id).where(CommEnrollment.organization_id == oid,
                                                             CommEnrollment.track_id == track_id))


def _subjects(org_id):
    with SessionLocal() as s:
        return [m.subject for m in s.scalars(select(CommMessage).where(CommMessage.organization_id == org_id,
                                                                       CommMessage.status == "sent").order_by(CommMessage.id))]


def _status(eid):
    with SessionLocal() as s:
        return s.get(CommEnrollment, eid).status


def _shown(client, h, track_id, eid):
    """What the screen shows for this enrolment: (steps done, steps in the track)."""
    rows = client.get(f"/api/comm/tracks/{track_id}/enrollments", headers=h).json()["items"]
    tracks = client.get("/api/comm/tracks", headers=h).json()
    total = sum(1 for st in next(t for t in tracks if t["id"] == track_id)["steps"] if st["is_active"])
    return next(r["step_index"] for r in rows if r["id"] == eid), total


def test_switching_off_an_earlier_step_does_not_skip_the_next_one(client, admin_headers, mail):
    track_id, (d0, d3, d7) = _track("off", [0, 3, 7])
    now = datetime.now(timezone.utc)
    oid, eid = _enrol(client, admin_headers, track_id, "Steps Off Firm", 701)  # day 0 goes out at once
    _pass(now + timedelta(days=4))  # day 3
    assert _subjects(oid) == ["Soff day 0", "Soff day 3"]
    assert client.delete(f"/api/comm/steps/{d0}", headers=admin_headers).json() == {"ok": True}  # deactivated
    assert _shown(client, admin_headers, track_id, eid) == (1, 2)  # day 3 of (day 3, day 7) done
    _pass(now + timedelta(days=8))
    assert _subjects(oid) == ["Soff day 0", "Soff day 3", "Soff day 7"]  # day 7 was not skipped
    assert _status(eid) == "completed"
    assert _shown(client, admin_headers, track_id, eid) == (2, 2)


def test_switching_a_step_back_on_never_sends_it_again(client, admin_headers, mail):
    track_id, (d0, d3, d7) = _track("on", [0, 3, 7], active=[False, True, True])
    now = datetime.now(timezone.utc)
    oid, eid = _enrol(client, admin_headers, track_id, "Steps On Firm", 702)
    _pass(now + timedelta(days=4))
    assert _subjects(oid) == ["Son day 3"]
    step = client.get("/api/comm/tracks", headers=admin_headers).json()
    st = next(x for t in step if t["id"] == track_id for x in t["steps"] if x["id"] == d0)
    r = client.put(f"/api/comm/steps/{d0}", headers=admin_headers,
                   json={**{k: st[k] for k in ("channel", "delay_days", "subject", "body", "wa_template_name", "wa_language",
                                               "wa_params")}, "is_active": True})
    assert r.status_code == 200, r.text
    _pass(now + timedelta(days=8))
    # Day 0 (switched on after this firm was past it) and day 3 (already sent) are not sent; day 7 is.
    assert _subjects(oid) == ["Son day 3", "Son day 7"]
    assert _status(eid) == "completed"


def test_moving_a_sent_step_later_does_not_send_it_again(client, admin_headers, mail):
    track_id, (d0, d3, d7) = _track("move", [0, 3, 7])
    now = datetime.now(timezone.utc)
    oid, eid = _enrol(client, admin_headers, track_id, "Steps Move Firm", 703)
    assert _subjects(oid) == ["Smove day 0"]
    with SessionLocal() as s:  # the day-0 step is edited to go out on day 10 instead
        s.get(CommStep, d0).delay_days = 10
        s.commit()
    _pass(now + timedelta(days=11))
    assert _subjects(oid) == ["Smove day 0", "Smove day 3", "Smove day 7"]
    assert _status(eid) == "completed"


def test_a_step_added_before_a_firms_progress_is_not_sent_late(client, admin_headers, mail):
    track_id, (d0, d3, d7) = _track("add", [0, 3, 7])
    now = datetime.now(timezone.utc)
    oid, eid = _enrol(client, admin_headers, track_id, "Steps Add Firm", 704)
    _pass(now + timedelta(days=4))
    with SessionLocal() as s:
        s.add(CommStep(track_id=track_id, position=3, channel="email", delay_days=1, subject="Sadd day 1", body="Hi"))
        s.commit()
    _pass(now + timedelta(days=8))
    assert _subjects(oid) == ["Sadd day 0", "Sadd day 3", "Sadd day 7"]


# ------------------------------------------------------------------ the migration's backfill

def _migration():
    path = Path(__file__).resolve().parents[1] / "alembic" / "versions" / "0007_step_cursor.py"
    spec = importlib.util.spec_from_file_location("m0007", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_backfill_keeps_everyones_progress(client):
    """Existing enrolments keep exactly the progress step_index gave them against the active steps then."""
    m = _migration()
    steps = [  # (id, delay_days, position, is_active): the day-2 step is switched off
        (11, 0, 0, True), (12, 2, 1, False), (13, 3, 2, True), (14, 7, 3, True)]
    assert m.cursor_for(steps, 0) is None
    assert m.cursor_for(steps, 1) == {"key": [0, 0, 11], "done": [11]}
    assert m.cursor_for(steps, 2) == {"key": [3, 2, 13], "done": [11, 12, 13]}  # past the switched-off one too
    assert m.cursor_for(steps, 3) == {"key": [7, 3, 14], "done": [11, 12, 13, 14]}
    assert m.cursor_for(steps, 9) == {"key": [7, 3, 14], "done": [11, 12, 13, 14]}
    assert m.cursor_for([(5, 0, 0, False)], 1) == {"key": [0, 0, 5], "done": [5]}  # no active steps: past all
    assert m.cursor_for([], 2) is None

    # What the sender does next with each backfilled cursor is what the old index pointed at.
    class S:
        def __init__(self, i, d, p, a):
            self.id, self.delay_days, self.position, self.is_active = i, d, p, a

    T = type("T", (), {"steps": [S(*x) for x in steps]})

    active = [x for x in sorted(steps, key=lambda x: (x[1], x[2], x[0])) if x[3]]
    for idx in range(0, 5):
        nxt = comm.next_step(T, m.cursor_for(steps, idx))
        assert (nxt.id if nxt else None) == (active[idx][0] if idx < len(active) else None), idx
        assert comm.steps_done(T, m.cursor_for(steps, idx)) == min(idx, len(active))
