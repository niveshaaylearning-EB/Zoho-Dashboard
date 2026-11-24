from datetime import datetime, timedelta, timezone

import pytest

from app.config import get_settings
from app.models import CommEnrollment, CommMessage, CommTrack
from app.services import communications as comm


def _create(client, h, name, email="hello@{}.in", phone="+91 98200 55{:03d}", n=0):
    slug = name.lower().replace(" ", "")
    r = client.post("/api/prospects", headers=h, json={
        "name": name, "website": f"{slug}.in", "email": email.format(slug) if email else None,
        "phone": phone.format(n) if phone else None, "city": "Pune", "source_url": f"https://{slug}.in/contact"})
    assert r.status_code == 200, r.text
    return r.json()["id"]


def _track(client, h, key):
    return next(t for t in client.get("/api/comm/tracks", headers=h).json() if t["key"] == key)


@pytest.fixture
def mail(monkeypatch):
    s = get_settings()
    monkeypatch.setattr(s, "smtp_host", "smtp.test.local")
    monkeypatch.setattr(s, "email_from", "partners@niveshaay.com")
    sent = []
    monkeypatch.setattr(comm, "send_email", lambda to, subject, body, attachment=None, reply_to=None: sent.append((to, subject, body)) or f"<id{len(sent)}>")
    return sent


def test_default_tracks_seeded(client, admin_headers):
    keys = {t["key"] for t in client.get("/api/comm/tracks", headers=admin_headers).json()}
    assert {"new_distributor", "onboarding", "follow_up", "reminder", "booking", "factsheet"} <= keys


def test_enroll_requires_review_approval_then_sends_intro(client, admin_headers, mail, db):
    oid = _create(client, admin_headers, "Comm Intro Wealth", n=1)
    t = _track(client, admin_headers, "new_distributor")
    r = client.post("/api/comm/enroll", headers=admin_headers, json={"organization_ids": [oid], "track_id": t["id"]})
    assert r.json()["enrolled"] == 0 and "Verification Queue" in r.json()["errors"][str(oid)]

    r = client.post("/api/comm/enroll", headers=admin_headers, json={"organization_ids": [oid], "track_id": t["id"], "approve": True})
    assert r.json()["enrolled"] == 1, r.text
    # Day-0 email goes out immediately, personalised; WhatsApp is skipped (not configured / no opt-in), day-3 email waits.
    assert len(mail) == 1 and mail[0][0] == "hello@commintrowealth.in" and "Comm Intro Wealth" in mail[0][2]
    msgs = client.get(f"/api/comm/messages?organization_id={oid}", headers=admin_headers).json()["items"]
    assert sorted(m["status"] for m in msgs) == ["sent", "skipped"]
    enr = db.query(CommEnrollment).filter_by(organization_id=oid).one()
    assert enr.status == "active" and enr.step_index == 2 and enr.next_due_at is not None
    detail = client.get(f"/api/prospects/{oid}", headers=admin_headers).json()["prospect"]
    assert detail["pipeline_status"] == "Contacted" and detail["last_contacted_at"]

    # Duplicate enrolment is refused; three days later the follow-up email completes the sequence.
    r = client.post("/api/comm/enroll", headers=admin_headers, json={"organization_ids": [oid], "track_id": t["id"], "approve": True})
    assert "Already active" in r.json()["errors"][str(oid)]
    comm.process_due(db, now=datetime.now(timezone.utc) + timedelta(days=4))
    db.commit()
    db.refresh(enr)
    assert enr.status == "completed" and len(mail) == 2


def test_email_waits_without_smtp_and_suppression_stops(client, admin_headers, db):
    oid = _create(client, admin_headers, "Comm Wait Capital", n=2)
    t = _track(client, admin_headers, "reminder")
    r = client.post("/api/comm/enroll", headers=admin_headers, json={"organization_ids": [oid], "track_id": t["id"], "approve": True})
    assert r.json()["enrolled"] == 1
    enr = db.query(CommEnrollment).filter_by(organization_id=oid).one()
    assert enr.step_index == 0 and "not set up" in enr.waiting_reason  # nothing sent, nothing faked
    assert db.query(CommMessage).filter_by(organization_id=oid, status="sent").count() == 0

    client.post("/api/suppression", headers=admin_headers, json={"kind": "email", "value": "hello@commwaitcapital.in", "reason": "Opt-out"})
    comm.process_due(db, now=datetime.now(timezone.utc) + timedelta(hours=1))
    db.commit()
    db.refresh(enr)
    assert enr.status == "stopped" and "Suppressed" in enr.stopped_reason


def test_bulk_needs_compliance_approval_and_no_channel_is_refused(client, admin_headers, mail):
    a = _create(client, admin_headers, "Comm Bulk One", n=3)
    b = _create(client, admin_headers, "Comm Bulk Two", email=None, phone=None)
    t = _track(client, admin_headers, "booking")
    client.put("/api/settings/outreach", headers=admin_headers, json={"bulk_outreach_enabled": False})
    r = client.post("/api/comm/enroll", headers=admin_headers, json={"organization_ids": [a, b], "track_id": t["id"], "approve": True})
    assert r.json()["enrolled"] == 0 and all("Bulk outreach" in e for e in r.json()["errors"].values())
    client.put("/api/settings/outreach", headers=admin_headers, json={"bulk_outreach_enabled": True})
    r = client.post("/api/comm/enroll", headers=admin_headers, json={"organization_ids": [a, b], "track_id": t["id"], "approve": True})
    assert r.json()["enrolled"] == 1 and "No reachable channel" in r.json()["errors"][str(b)]
    r = client.post("/api/comm/enroll", headers=admin_headers, json={"organization_ids": [b], "track_id": t["id"], "approve": True})
    assert "No reachable channel" in r.json()["errors"][str(b)]


def test_recurring_factsheet_schedules_next_cycle(client, admin_headers, mail, db):
    oid = _create(client, admin_headers, "Comm Factsheet Partners", n=4)
    t = _track(client, admin_headers, "factsheet")
    r = client.post("/api/comm/enroll", headers=admin_headers, json={"organization_ids": [oid], "track_id": t["id"], "approve": True})
    assert r.json()["enrolled"] == 1 and len(mail) == 1 and "factsheet" in mail[0][1].lower()
    enr = db.query(CommEnrollment).filter_by(organization_id=oid).one()
    due = enr.next_due_at.replace(tzinfo=enr.next_due_at.tzinfo or timezone.utc).astimezone(comm.IST)
    assert enr.status == "active" and due.day == 5 and due.hour == 10


def test_next_occurrence_rules():
    track = CommTrack(key="x", name="x", kind="recurring", recurrence="weekly", recurrence_day=0, send_hour=9)
    start = datetime(2026, 11, 4, 12, 0, tzinfo=timezone.utc)  # Wednesday
    nxt = comm.next_occurrence(track, start).astimezone(comm.IST)
    assert nxt.weekday() == 0 and nxt.hour == 9 and nxt.date().isoformat() == "2026-11-09"
    track.recurrence = "daily"
    assert comm.next_occurrence(track, start).astimezone(comm.IST).date().isoformat() == "2026-11-05"


def test_unsubscribe_link_suppresses(client, db):
    email = "stop@communsub.in"
    assert client.get(f"/api/public/unsubscribe?e={email}&t=wrong").text.count("invalid")
    r = client.get(f"/api/public/unsubscribe?e={email}&t={comm.unsubscribe_token(email)}")
    assert "unsubscribed" in r.text


class _Resp:
    def __init__(self, data, code=201):
        self._data, self.status_code, self.text = data, code, str(data)

    def json(self):
        return self._data


@pytest.fixture
def doubletick(monkeypatch):
    s = get_settings()
    monkeypatch.setattr(s, "doubletick_api_key", "key_test")
    monkeypatch.setattr(s, "doubletick_from", "+917859870559")
    comm._TEMPLATE_CACHE.update(at=None, items=None)
    templates = [{"name": "partner_reminder", "language": "en", "category": "MARKETING", "status": "APPROVED",
                  "wabaPhoneNumber": "917859870559",
                  "components": [{"type": "BODY", "text": "Hi {{1}}", "variables": [{"name": "1"}]}]},
                 {"name": "draft_one", "status": "PENDING", "components": []}]
    posts = []
    monkeypatch.setattr(comm.httpx, "get", lambda url, **kw: _Resp(templates, 200))
    monkeypatch.setattr(comm.httpx, "post", lambda url, **kw: posts.append((url, kw["json"], kw["headers"]))
                        or _Resp({"messages": [{"status": "ENQUEUED", "messageId": f"dt-{len(posts)}"}]}))
    yield posts
    comm._TEMPLATE_CACHE.update(at=None, items=None)


def test_whatsapp_goes_through_doubletick(client, admin_headers, mail, doubletick, db):
    oid = _create(client, admin_headers, "Comm Dt Wealth", phone="+91 98200 66{:03d}", n=1)
    t = _track(client, admin_headers, "reminder")
    r = client.post("/api/comm/enroll", headers=admin_headers, json={"organization_ids": [oid], "track_id": t["id"],
                                                                      "approve": True, "whatsapp_opt_in_source": "Asked on call"})
    assert r.json()["enrolled"] == 1, r.text
    assert len(doubletick) == 1
    url, payload, headers = doubletick[0]
    msg = payload["messages"][0]
    assert url.endswith("/whatsapp/message/template") and headers["Authorization"] == "key_test"
    assert msg["from"] == "+917859870559" and msg["to"] == "+919820066001"
    assert msg["content"]["templateName"] == "partner_reminder" and msg["content"]["templateData"]["body"]["placeholders"] == ["Comm Dt Wealth"]
    sent = db.query(CommMessage).filter_by(organization_id=oid, channel="whatsapp").one()
    assert sent.status == "sent" and sent.provider_message_id == "dt-1"
    tpls = client.get("/api/comm/whatsapp/templates", headers=admin_headers).json()
    assert [x["name"] for x in tpls["items"]] == ["partner_reminder"]


def test_unapproved_template_is_skipped_with_reason(client, admin_headers, mail, doubletick, db):
    oid = _create(client, admin_headers, "Comm Dt Booking", phone="+91 98200 66{:03d}", n=2)
    t = _track(client, admin_headers, "booking")  # its template "meeting_booking" is not approved in the fake account
    client.post("/api/comm/enroll", headers=admin_headers, json={"organization_ids": [oid], "track_id": t["id"],
                                                                 "approve": True, "whatsapp_opt_in_source": "Form"})
    m = db.query(CommMessage).filter_by(organization_id=oid, channel="whatsapp").one()
    assert m.status == "skipped" and "not approved on DoubleTick" in m.detail and not doubletick


def test_last_received_flag(client, admin_headers, mail):
    oid = _create(client, admin_headers, "Comm Repeat Wealth", n=5)
    t = _track(client, admin_headers, "reminder")
    assert client.get(f"/api/comm/preview?track_id={t['id']}&organization_id={oid}", headers=admin_headers).json()["last_received"] is None
    client.post("/api/comm/enroll", headers=admin_headers, json={"organization_ids": [oid], "track_id": t["id"], "approve": True})
    last = client.get(f"/api/comm/preview?track_id={t['id']}&organization_id={oid}", headers=admin_headers).json()["last_received"]
    assert last["channel"] == "email" and last["recipient"] == "hello@commrepeatwealth.in" and last["at"]
    rows = client.post("/api/comm/last-received", headers=admin_headers, json={"track_id": t["id"], "organization_ids": [oid, 999999]}).json()
    assert [r["organization_id"] for r in rows] == [oid] and rows[0]["name"] == "Comm Repeat Wealth"


def test_email_goes_through_zoho_when_no_smtp(client, admin_headers, monkeypatch, db):
    from app.services import otp
    s = get_settings()
    monkeypatch.setattr(s, "smtp_host", None)
    monkeypatch.setattr(s, "zoho_mail_api_key", "Zoho-enczapikey test")
    sent = []
    monkeypatch.setattr(otp, "send_mail", lambda to, name, subject, text, html_body, **kw: sent.append((to, subject, text, kw)) or "zoho-req-1")
    assert client.get("/api/comm/status", headers=admin_headers).json()["email_via"] == "zoho"
    oid = _create(client, admin_headers, "Comm Zoho Wealth", n=7)
    t = _track(client, admin_headers, "reminder")
    r = client.post("/api/comm/enroll", headers=admin_headers, json={"organization_ids": [oid], "track_id": t["id"], "approve": True})
    assert r.json()["enrolled"] == 1, r.text
    to, subject, text, kw = sent[0]
    assert to == "hello@commzohowealth.in" and s.comm_footer in text and "List-Unsubscribe" in kw["headers"]
    assert kw["from_address"] == s.otp_email_from and kw["reply_to"]  # replies go to the RM / enrolling user
    m = db.query(CommMessage).filter_by(organization_id=oid, channel="email").one()
    assert m.status == "sent" and m.provider_message_id == "zoho-req-1"
