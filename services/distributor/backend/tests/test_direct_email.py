"""Email distributor: one predefined email, edited per send, from the sender's own Microsoft 365 mailbox."""

import time

import pytest

from app.config import get_settings
from app.models import AppSetting, CommMessage, SalesActivity
from app.services import direct_email, ms_mailbox

from .conftest import make_user
from .test_communications import _create

SENDER = "jay.sender@niveshaay.com"


class FakeMailbox:
    sent: list = []
    fail_for: set = set()

    def __init__(self, db, expected):
        if not ms_mailbox._load(db).get("account"):
            raise ms_mailbox.MailboxError(f"Connect the {expected} mailbox first")

    def send(self, to, subject, html, attachment, inline=None):
        if to in self.fail_for:
            raise ms_mailbox.MailboxError("Microsoft returned 400 ErrorInvalidRecipients: bad address")
        FakeMailbox.sent.append({"to": to, "subject": subject, "html": html, "attachment": attachment, "inline": inline or []})
        return f"msg-{len(FakeMailbox.sent)}"


@pytest.fixture
def mailbox(monkeypatch, db):
    s = get_settings()
    monkeypatch.setattr(s, "direct_email_from", SENDER)
    monkeypatch.setattr(s, "direct_email_from_name", "Jay Chaudhari")
    monkeypatch.setattr(s, "ms_tenant_id", "tenant")
    monkeypatch.setattr(s, "ms_client_id", "client")
    monkeypatch.setattr(s, "direct_email_per_minute", 60000)
    monkeypatch.setattr(ms_mailbox, "Mailbox", FakeMailbox)
    FakeMailbox.sent, FakeMailbox.fail_for = [], set()
    ms_mailbox._store(db, {"account": SENDER, "cache": "x"})  # connected
    db.commit()
    yield FakeMailbox.sent
    ms_mailbox._store(db, {})
    db.commit()


def _send(client, h, ids, subject="Hello {{company}}", body="Dear {{contact_name}},\n\nHi from {{sender_name}}.", files=None, **form):
    form.setdefault("template_id", 1)
    data = {"organization_ids": ",".join(map(str, ids)), "subject": subject, "body": body,
            **{k: str(v).lower() if isinstance(v, bool) else v for k, v in form.items()}}
    return client.post("/api/comm/direct-email/send", headers=h, data=data, files=files)


def _wait(client, h, r):
    """Waits for a queued batch; returns its final status."""
    bid = r.json()["batch_id"]
    for _ in range(200):
        b = client.get(f"/api/comm/direct-email/batches/{bid}", headers=h).json()
        if b["done"]:
            return b
        time.sleep(0.05)
    raise AssertionError("batch did not finish")


def test_single_send_from_own_mailbox_personalised_and_logged(client, admin_headers, mailbox, db):
    oid = _create(client, admin_headers, "Direct Alpha Wealth", n=201)
    p = client.post("/api/comm/direct-email/preview", headers=admin_headers, json={"organization_ids": [oid]}).json()
    assert p["from_email"] == SENDER and p["from_name"] == "Jay Chaudhari" and p["mailbox"]["connected"]
    assert p["recipients"][0]["email"] == "hello@directalphawealth.in" and p["recipients"][0]["needs_approval"]
    assert p["templates"][0]["name"] == "Partnership introduction" and "{{first_name}}" in p["templates"][0]["body"]

    r = _send(client, admin_headers, [oid]).json()  # not approved for outreach yet
    assert r["queued"] == 0 and "Verification Queue" in r["results"][0]["detail"] and not mailbox

    r = _send(client, admin_headers, [oid], approve=True)
    assert r.json()["queued"] == 1, r.text
    b = _wait(client, admin_headers, r)
    assert (b["sent"], b["failed"]) == (1, 0)
    m = mailbox[0]
    assert m["to"] == "hello@directalphawealth.in" and m["subject"] == "Hello Direct Alpha Wealth"
    assert "Dear Direct Alpha Wealth" in m["html"] and "Hi from Jay Chaudhari." in m["html"]
    assert get_settings().comm_footer not in m["html"] and "nsubscribe" not in m["html"]  # a personal email: no footer
    db.expire_all()
    msg = db.query(CommMessage).filter_by(organization_id=oid).one()
    assert msg.status == "sent" and msg.track_id is None and msg.provider_message_id == "msg-1" and SENDER in msg.detail
    assert db.query(SalesActivity).filter(SalesActivity.organization_id == oid, SalesActivity.note.like("Email sent%")).count() == 1


def test_needs_connected_mailbox_and_failures_are_reported(client, admin_headers, mailbox, db):
    oid = _create(client, admin_headers, "Direct Fail Capital", n=202)
    ms_mailbox._store(db, {})
    db.commit()
    r = _send(client, admin_headers, [oid], approve=True)
    assert r.status_code == 409 and "Connect the" in r.json()["detail"]
    ms_mailbox._store(db, {"account": SENDER, "cache": "x"})
    db.commit()
    FakeMailbox.fail_for = {"hello@directfailcapital.in"}
    b = _wait(client, admin_headers, _send(client, admin_headers, [oid], approve=True))
    assert b["failed"] == 1 and "ErrorInvalidRecipients" in b["results"][0]["detail"]
    db.expire_all()
    assert db.query(CommMessage).filter_by(organization_id=oid).one().status == "failed"


def test_attachment_template_replace_and_remove(client, admin_headers, mailbox):
    oid = _create(client, admin_headers, "Direct Attach Capital", n=203)
    r = client.post("/api/comm/email-templates/1/attachment", headers=admin_headers,
                    files={"file": ("Brochure.pdf", b"%PDF-1 brochure", "application/pdf")})
    assert r.json()["attachment_name"] == "Brochure.pdf"
    _wait(client, admin_headers, _send(client, admin_headers, [oid], approve=True))  # the saved attachment
    assert mailbox[-1]["attachment"] == ("Brochure.pdf", "application/pdf", b"%PDF-1 brochure")
    _wait(client, admin_headers, _send(client, admin_headers, [oid], attachment="upload", files={"file": ("Deck.pdf", b"%PDF-1 deck", "application/pdf")}))
    assert mailbox[-1]["attachment"][0] == "Deck.pdf"  # this send only
    _wait(client, admin_headers, _send(client, admin_headers, [oid], attachment="none"))
    assert mailbox[-1]["attachment"] is None
    t = client.get("/api/comm/email-templates", headers=admin_headers).json()[0]
    assert t["attachment_name"] == "Brochure.pdf"  # unchanged without "save to template"

    r = _send(client, admin_headers, [oid], attachment="upload", save_to_template=True, subject="New subject", body="New body {{company}}",
              files={"file": ("Deck.pdf", b"%PDF-1 deck", "application/pdf")})
    _wait(client, admin_headers, r)
    t = client.get("/api/comm/email-templates", headers=admin_headers).json()[0]
    assert (t["subject"], t["body"], t["attachment_name"]) == ("New subject", "New body {{company}}", "Deck.pdf")
    client.delete("/api/comm/email-templates/1/attachment", headers=admin_headers)
    _wait(client, admin_headers, _send(client, admin_headers, [oid]))
    assert mailbox[-1]["attachment"] is None
    assert _send(client, admin_headers, [oid], attachment="upload").status_code == 400  # upload chosen, no file


def test_test_send_goes_only_to_the_user(client, admin_headers, mailbox, db):
    oid = _create(client, admin_headers, "Direct Test Partners", n=204)
    r = _send(client, admin_headers, [oid], test=True)
    assert r.json() == {"test_sent_to": "admin@niveshaay.com"}
    assert mailbox[-1]["to"] == "admin@niveshaay.com" and mailbox[-1]["subject"] == "[Test] Hello Direct Test Partners"
    assert db.query(CommMessage).filter_by(organization_id=oid).count() == 0


def test_bulk_rules_suppression_and_missing_email(client, admin_headers, mailbox):
    a = _create(client, admin_headers, "Direct Bulk One", n=205)
    b = _create(client, admin_headers, "Direct Bulk Two", email=None, phone=None)
    c = _create(client, admin_headers, "Direct Bulk Three", n=206)
    client.post("/api/suppression", headers=admin_headers, json={"kind": "email", "value": "hello@directbulkthree.in", "reason": "Opt-out"})
    client.put("/api/settings/outreach", headers=admin_headers, json={"bulk_outreach_enabled": False})
    r = _send(client, admin_headers, [a, b, c], approve=True)
    assert r.status_code == 409 and "Bulk outreach" in r.json()["detail"] and not mailbox
    client.put("/api/settings/outreach", headers=admin_headers, json={"bulk_outreach_enabled": True})
    r = _send(client, admin_headers, [a, b, c, 999999], approve=True)
    assert (r.json()["queued"], r.json()["skipped"]) == (1, 3)
    why = {x["id"]: x["detail"] for x in r.json()["results"]}
    assert why[b] == "No email address" and why[c].startswith("Do not contact") and why[999999] == "Prospect not found"
    assert _wait(client, admin_headers, r)["sent"] == 1


def test_daily_limit_permissions_and_secrets(client, admin_headers, mailbox, monkeypatch, db):
    a = _create(client, admin_headers, "Direct Limit One", n=207)
    monkeypatch.setattr(get_settings(), "email_daily_limit", 0)
    r = _send(client, admin_headers, [a], approve=True).json()
    assert r["queued"] == 0 and "Daily email limit" in r["results"][0]["detail"]

    rm = make_user(client, admin_headers, "direct.rm@niveshaay.com", "rm")
    assert _send(client, rm["headers"], [a]).json()["results"][0]["detail"] == "Not assigned to you"
    assert _send(client, rm["headers"], [a], save_to_template=True).status_code == 403
    assert _send(client, rm["headers"], [a], approve=True).status_code == 403
    assert client.put("/api/comm/email-templates/1", headers=rm["headers"], json={"name": "x", "subject": "x", "body": "y"}).status_code == 403
    assert client.post("/api/comm/email-templates", headers=rm["headers"], json={"name": "x", "subject": "x", "body": "y"}).status_code == 403
    assert client.delete("/api/comm/email-templates/1", headers=rm["headers"]).status_code == 403
    assert client.get("/api/comm/email-templates", headers=rm["headers"]).status_code == 200  # RMs use them
    assert client.post("/api/comm/direct-email/mailbox/connect", headers=rm["headers"]).status_code == 403
    assert client.delete("/api/comm/direct-email/mailbox", headers=rm["headers"]).status_code == 403
    viewer = make_user(client, admin_headers, "direct.viewer@niveshaay.com", "viewer")
    assert client.post("/api/comm/direct-email/preview", headers=viewer["headers"], json={"organization_ids": [a]}).status_code == 403
    # Neither the predefined email nor the mailbox sign-in is reachable through the general settings endpoints.
    assert client.put("/api/comm/email-signature", headers=rm["headers"], json={"text": "x"}).status_code == 403
    assert client.post("/api/comm/email-signature/logo", headers=rm["headers"],
                       files={"file": ("l.png", b"\x89PNG", "image/png")}).status_code == 403
    for key in ("email_templates", "direct_email_mailbox", "email_signature"):
        assert client.get(f"/api/settings/{key}", headers=admin_headers).status_code == 404
        assert client.put(f"/api/settings/{key}", headers=admin_headers, json={"x": 1}).status_code == 404
    status = client.get("/api/comm/direct-email/mailbox", headers=admin_headers).json()
    assert status["connected"] and "cache" not in str(status)


def test_sign_in_is_encrypted_and_only_for_the_sender(db, monkeypatch):
    monkeypatch.setattr(get_settings(), "ms_tenant_id", "tenant")
    monkeypatch.setattr(get_settings(), "ms_client_id", "client")

    class Cache:
        def serialize(self):
            return '{"RefreshToken": {"secret-refresh-token": 1}}'
    ms_mailbox._save_cache(db, Cache(), SENDER)
    stored = db.get(AppSetting, ms_mailbox.SETTING_KEY).value
    assert stored["account"] == SENDER and "secret-refresh-token" not in str(stored)
    assert ms_mailbox.status(db, SENDER)["connected"] and not ms_mailbox.status(db, "someone.else@niveshaay.com")["connected"]
    ms_mailbox.disconnect(db)
    assert not ms_mailbox.status(db, SENDER)["connected"]


def test_queued_left_by_a_restart_are_marked(db, client, admin_headers):
    oid = _create(client, admin_headers, "Direct Restart Wealth", n=208)
    db.add(CommMessage(organization_id=oid, channel="email", recipient="x@y.in", subject="s", status="queued",
                       detail=f"{direct_email.DETAIL_PREFIX} [abc], from {SENDER}, by admin"))
    db.commit()
    assert direct_email.settle_leftovers(db) == 1
    assert "server restarted" in db.query(CommMessage).filter_by(organization_id=oid).one().detail


def test_template_create_rename_delete_and_pick(client, admin_headers, mailbox):
    h = admin_headers
    r = client.post("/api/comm/email-templates", headers=h, json={"name": "  Factsheet   December ", "subject": "Factsheet {{company}}", "body": "Hi {{contact_name}}"})
    assert r.status_code == 200 and r.json()["name"] == "Factsheet December"
    tid = r.json()["id"]
    dup = client.post("/api/comm/email-templates", headers=h, json={"name": "factsheet december", "subject": "s", "body": "b"})
    assert dup.status_code == 409 and "already exists" in dup.json()["detail"]
    r = client.put(f"/api/comm/email-templates/{tid}", headers=h, json={"name": "Factsheet Jan", "subject": "Jan {{company}}", "body": "Hi"})
    assert r.json()["name"] == "Factsheet Jan"
    names = [t["name"] for t in client.get("/api/comm/email-templates", headers=h).json()]
    assert "Factsheet Jan" in names and "Partnership introduction" in names

    client.post(f"/api/comm/email-templates/{tid}/attachment", headers=h, files={"file": ("Jan.pdf", b"%PDF jan", "application/pdf")})
    oid = _create(client, h, "Direct Pick Wealth", n=209)
    _wait(client, h, _send(client, h, [oid], template_id=tid, approve=True))
    assert mailbox[-1]["attachment"][0] == "Jan.pdf"

    assert client.delete(f"/api/comm/email-templates/{tid}", headers=h).json() == {"deleted": tid}
    assert tid not in [t["id"] for t in client.get("/api/comm/email-templates", headers=h).json()]
    r = _send(client, h, [oid], template_id=tid)
    assert r.status_code == 404 and "deleted" in r.json()["detail"]
    assert client.put(f"/api/comm/email-templates/{tid}", headers=h, json={"name": "x", "subject": "x", "body": "y"}).status_code == 404


def test_signature_logo_formatting_and_first_name(client, admin_headers, mailbox, db):
    oid = _create(client, admin_headers, "Direct Sign Capital", n=211)
    from app.models import BusinessContact as Contact, Organization
    org = db.get(Organization, oid)
    db.add(Contact(organization_id=oid, contact_type="person", value="MR. RAJESH KUMAR", normalized_value="mr. rajesh kumar",
                   person_name="MR. RAJESH KUMAR"))
    db.commit()
    sig = client.get("/api/comm/email-signature", headers=admin_headers).json()
    assert "{{logo}}" in sig["text"] and not sig["custom_logo"]
    assert client.get("/api/comm/email-signature/logo", headers=admin_headers).content[:4] == b"\x89PNG"  # built-in logo
    r = client.put("/api/comm/email-signature", headers=admin_headers,
                   json={"text": "Thanks & Regards,\n\n{{logo}}\n\n**{{sender_name}}** | www.niveshaay.com\n| {{mobile}} |",
                         "mobile": "+91-00000 00000"})
    assert r.status_code == 200 and r.json()["as_sent"].endswith("| +91-00000 00000 |")
    assert client.put("/api/comm/email-signature", headers=admin_headers,
                      json={"text": "x", "mobile": "<script>"}).status_code == 400

    body = "Dear {{first_name}},\n\n**Who We Are**\n\n- **One:** first <b>\n- Two"
    _wait(client, admin_headers, _send(client, admin_headers, [oid], body=body, approve=True))
    m = mailbox[-1]
    assert "Dear Rajesh," in m["html"] and "<b>Who We Are</b>" in m["html"]
    assert "<li style='margin:0 0 6px'><b>One:</b> first &lt;b&gt;</li>" in m["html"]  # typed HTML is shown, not run
    assert "<b>Jay Chaudhari</b>" in m["html"] and "href='https://www.niveshaay.com'" in m["html"] and "+91-00000 00000" in m["html"]
    assert "cid:niveshaay-signature-logo" in m["html"] and m["inline"][0][0] == "niveshaay-signature-logo"
    assert m["html"].rstrip().endswith("</div></div>")  # the signature ends the email

    _wait(client, admin_headers, _send(client, admin_headers, [oid], body=body, signature=False))
    assert "Jay Chaudhari" not in mailbox[-1]["html"] and not mailbox[-1]["inline"]

    assert client.post("/api/comm/email-signature/logo", headers=admin_headers,
                       files={"file": ("x.svg", b"<svg onload=alert(1)>", "image/svg+xml")}).status_code == 400
    r = client.post("/api/comm/email-signature/logo", headers=admin_headers, files={"file": ("mine.png", b"\x89PNGmine", "image/png")})
    assert r.json()["custom_logo"] and r.json()["logo_name"] == "mine.png"
    _wait(client, admin_headers, _send(client, admin_headers, [oid], body=body))
    assert mailbox[-1]["inline"][0][1:] == ("mine.png", "image/png", b"\x89PNGmine")
    assert not client.delete("/api/comm/email-signature/logo", headers=admin_headers).json()["custom_logo"]
    r = client.put("/api/comm/email-signature", headers=admin_headers, json={"text": direct_email.DEFAULT_SIGNATURE, "mobile": ""})
    assert "mobile" not in r.json()["as_sent"] and r.json()["as_sent"].endswith("www.niveshaay.com")  # no number, no empty line
    r = client.put("/api/comm/email-signature", headers=admin_headers, json={"text": "Regards,\n{{sender_name}}", "mobile": "+91 90000 00000"})
    assert r.json()["as_sent"] == "Regards,\nJay Chaudhari\n| +91 90000 00000 |"  # added even without {{mobile}}
    client.put("/api/comm/email-signature", headers=admin_headers, json={"text": direct_email.DEFAULT_SIGNATURE, "mobile": ""})
    assert direct_email.first_name(org) == "Rajesh"


def test_bulk_picker_leaves_out_those_already_emailed(client, admin_headers, mailbox, db):
    a = _create(client, admin_headers, "Picker Alpha Finserv", n=221)
    b = _create(client, admin_headers, "Picker Beta Finserv", n=222)
    c = _create(client, admin_headers, "Picker Gamma Finserv", n=223)
    _create(client, admin_headers, "Picker Noemail Finserv", email=None, n=224)
    find = lambda **kw: client.post("/api/comm/direct-email/candidates", headers=admin_headers,  # noqa: E731
                                    json={"q": "picker", **kw}).json()
    r = find()
    assert {x["id"] for x in r["items"]} == {a, b, c} and r["available"] == 3 and r["already_emailed"] == 0
    assert r["daily_limit"] == get_settings().email_daily_limit and "sent_today" in r
    assert len(find(limit=2)["items"]) == 2

    _wait(client, admin_headers, _send(client, admin_headers, [a], approve=True))
    FakeMailbox.fail_for = {"hello@pickergammafinserv.in"}
    _wait(client, admin_headers, _send(client, admin_headers, [c], approve=True))  # failed: may be picked again
    r = find()
    assert {x["id"] for x in r["items"]} == {b, c} and r["already_emailed"] == 1
    # Still possible by hand from the Prospect Database.
    _wait(client, admin_headers, _send(client, admin_headers, [a]))
    assert mailbox[-1]["to"] == "hello@pickeralphafinserv.in"

    client.patch(f"/api/prospects/{b}", headers=admin_headers, json={"do_not_contact": True})
    assert {x["id"] for x in find()["items"]} == {c}
    assert find(city_id=999999)["items"] == []

    rm = make_user(client, admin_headers, "picker.rm@niveshaay.com", "rm")
    assert client.post("/api/comm/direct-email/candidates", headers=rm["headers"], json={"q": "picker"}).json()["items"] == []
    viewer = make_user(client, admin_headers, "picker.viewer@niveshaay.com", "viewer")
    assert client.post("/api/comm/direct-email/candidates", headers=viewer["headers"], json={}).status_code == 403
    assert client.post("/api/comm/direct-email/candidates", headers=admin_headers, json={"limit": 999}).status_code == 422


def test_sent_emails_record(client, admin_headers, mailbox, db):
    a = _create(client, admin_headers, "Record Alpha Wealth", n=231)
    b = _create(client, admin_headers, "Record Beta Wealth", n=232)
    client.post("/api/comm/email-templates/1/attachment", headers=admin_headers,
                files={"file": ("Profile; v2.pdf", b"%PDF-1 profile", "application/pdf")})
    FakeMailbox.fail_for = {"hello@recordbetawealth.in"}
    _wait(client, admin_headers, _send(client, admin_headers, [a], approve=True))
    _wait(client, admin_headers, _send(client, admin_headers, [b], approve=True, subject="=HYPERLINK(1)"))
    log = client.get("/api/comm/direct-email/log", headers=admin_headers, params={"q": "record"}).json()
    assert log["total"] == 2
    fail, ok = log["items"]  # newest first
    assert (ok["organization"], ok["recipient"], ok["status"]) == ("Record Alpha Wealth", "hello@recordalphawealth.in", "sent")
    assert ok["template"] == "Partnership introduction" and ok["attachment"] == "Profile_ v2.pdf" and ok["sent_by"] == "admin@niveshaay.com"
    assert ok["from"] == SENDER and ok["error"] is None and ok["created_at"].endswith("+00:00")
    assert fail["status"] == "failed" and "ErrorInvalidRecipients" in fail["error"]
    assert client.get("/api/comm/direct-email/log", headers=admin_headers, params={"q": "record", "status": "failed"}).json()["total"] == 1
    assert log["summary"]["sent_total"] >= 1 and log["summary"]["failed_total"] >= 1 and log["summary"]["sent_today"] >= 1
    from datetime import date, timedelta
    today = date.today().isoformat()
    assert client.get("/api/comm/direct-email/log", headers=admin_headers,
                      params={"q": "record", "date_from": (date.today() - timedelta(days=1)).isoformat(),
                              "date_to": (date.today() + timedelta(days=1)).isoformat()}).json()["total"] == 2
    assert client.get("/api/comm/direct-email/log", headers=admin_headers,
                      params={"q": "record", "date_from": (date.today() + timedelta(days=2)).isoformat()}).json()["total"] == 0
    assert client.get("/api/comm/direct-email/log", headers=admin_headers, params={"date_from": "15-12-2026"}).status_code == 400
    csv = client.get("/api/comm/direct-email/log.csv", headers=admin_headers, params={"q": "record"})
    assert csv.status_code == 200 and "Record Alpha Wealth" in csv.text and "'=HYPERLINK(1)" in csv.text  # no spreadsheet formulas
    assert today[:4] in csv.text
    rm = make_user(client, admin_headers, "record.rm@niveshaay.com", "rm")
    assert client.get("/api/comm/direct-email/log", headers=rm["headers"], params={"q": "record"}).json()["total"] == 0
    viewer = make_user(client, admin_headers, "record.viewer@niveshaay.com", "viewer")
    assert client.get("/api/comm/direct-email/log", headers=viewer["headers"]).status_code == 403
    assert client.get("/api/comm/direct-email/log.csv", headers=viewer["headers"]).status_code == 403


def test_greeting_uses_an_individuals_first_name():
    from types import SimpleNamespace as N
    cases = {"Sunil Tanted": "Sunil", "T R Govindakrishnan": "Govindakrishnan", "S. BALAKRISHNAN": "Balakrishnan",
             "V M Praveen Kumar": "Praveen", "Ullas Divakaran": "Ullas",
             "SNV Stock Broking Pvt Ltd.": "Sir/Madam", "Mtrust Investments": "Sir/Madam", "Tistaa Finserve": "Sir/Madam",
             "Grow Well": "Sir/Madam", "My Own Finvisor": "Sir/Madam", "Rajendra Shripad Satalkar HUF": "Sir/Madam",
             "Gupta & Sons": "Sir/Madam", "Kaveri": "Sir/Madam", "Intelli360 Asset Pvt Ltd": "Sir/Madam"}
    for name, want in cases.items():
        assert direct_email.first_name(N(name=name, contacts=[])) == want, name
    person = N(contact_type="person", person_name="Dr. Meera Iyer")
    assert direct_email.first_name(N(name="Iyer Wealth Pvt Ltd", contacts=[person])) == "Meera"  # the contact person first
