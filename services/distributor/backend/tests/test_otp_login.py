from datetime import timedelta

import pytest

from app.config import get_settings
from app.models import LoginCode
from app.services import otp


@pytest.fixture
def channels(monkeypatch):
    s = get_settings()
    monkeypatch.setattr(s, "zoho_mail_api_key", "Zoho-enczapikey test")
    monkeypatch.setattr(s, "doubletick_api_key", "key_test")
    out = {"email": [], "wa": [], "mail": []}
    monkeypatch.setattr(otp, "send_mail", lambda to, name, subject, text, html_body: out["mail"].append((to, subject)))
    monkeypatch.setattr(otp, "send_email_code", lambda to, name, code: out["email"].append((to, code)))
    monkeypatch.setattr(otp, "send_whatsapp_code", lambda to, code: out["wa"].append((to, code)))
    return out


def _user(client, admin_headers, email):
    r = client.post("/api/users", headers=admin_headers, json={"email": email, "full_name": "Otp Person", "role": "rm"})
    assert r.status_code in (200, 409), r.text


def test_otp_login_then_whatsapp_verification(client, admin_headers, channels, db):
    _user(client, admin_headers, "otp.person@niveshaay.com")
    r = client.post("/api/auth/otp/request", json={"identifier": "OTP.Person@niveshaay.com"})
    assert r.status_code == 200, r.text
    assert len(r.json()["sent_to"]) == 1 and not channels["wa"]  # no WhatsApp yet
    to, code = channels["email"][-1]
    assert to == "otp.person@niveshaay.com" and len(code) == 6

    assert client.post("/api/auth/otp/verify", json={"identifier": to, "code": "000000" if code != "000000" else "111111"}).status_code == 401
    r = client.post("/api/auth/otp/verify", json={"identifier": to, "code": code})
    assert r.status_code == 200 and r.json()["user"]["whatsapp_phone"] is None
    h = {"Authorization": f"Bearer {r.json()['access_token']}"}
    # signed in, but nothing works until the WhatsApp number is verified
    assert client.get("/api/auth/me", headers=h).status_code == 200
    blocked = client.get("/api/cities", headers=h)
    assert blocked.status_code == 403 and "WhatsApp" in blocked.json()["detail"]
    # the same code cannot be reused
    assert client.post("/api/auth/otp/verify", json={"identifier": to, "code": code}).status_code == 401

    r = client.post("/api/auth/whatsapp/start", headers=h, json={"phone": "98200 12345"})
    assert r.status_code == 200 and r.json()["phone"] == "+919820012345"
    wa_to, wa_code = channels["wa"][-1]
    assert wa_to == "+919820012345"
    assert client.post("/api/auth/whatsapp/verify", headers=h, json={"phone": "+91 98200 99999", "code": wa_code}).status_code == 400
    # a fresh code is needed after a mismatch attempt? no: the code is still valid for the right number
    r = client.post("/api/auth/whatsapp/verify", headers=h, json={"phone": "+91 98200 12345", "code": wa_code})
    assert r.status_code == 200 and r.json()["whatsapp_phone"] == "+919820012345"
    assert client.get("/api/cities", headers=h).status_code == 200

    # next login sends to both email and WhatsApp; rate limit stops rapid resends
    for row in db.query(LoginCode).all():
        row.created_at = row.created_at - timedelta(minutes=2)
    db.commit()
    r = client.post("/api/auth/otp/request", json={"identifier": to})
    assert r.status_code == 200 and len(r.json()["sent_to"]) == 2
    assert channels["wa"][-1][1] == channels["email"][-1][1]
    assert client.post("/api/auth/otp/request", json={"identifier": to}).status_code == 429


def test_otp_unknown_email_and_brute_force(client, admin_headers, channels):
    assert client.post("/api/auth/otp/request", json={"identifier": "nobody@niveshaay.com"}).status_code == 404
    _user(client, admin_headers, "otp.brute@niveshaay.com")
    client.post("/api/auth/otp/request", json={"identifier": "otp.brute@niveshaay.com"})
    code = channels["email"][-1][1]
    wrong = "999999" if code != "999999" else "888888"
    for _ in range(5):
        client.post("/api/auth/otp/verify", json={"identifier": "otp.brute@niveshaay.com", "code": wrong})
    # after 5 wrong attempts even the right code is refused
    assert client.post("/api/auth/otp/verify", json={"identifier": "otp.brute@niveshaay.com", "code": code}).status_code == 401


def test_phone_normalisation():
    assert otp.normalize_phone("098200 12345") == "+919820012345"
    assert otp.normalize_phone("+1 415 555 0100") == "+14155550100"
    with pytest.raises(otp.OtpError):
        otp.normalize_phone("12345")


def test_login_with_verified_whatsapp_number(client, admin_headers, channels, db):
    _user(client, admin_headers, "otp.phone@niveshaay.com")
    from app.models import User
    u = db.query(User).filter_by(email="otp.phone@niveshaay.com").one()
    # an unverified number cannot be used to sign in
    u.whatsapp_phone = "+919820077777"
    db.commit()
    assert client.post("/api/auth/otp/request", json={"identifier": "98200 77777"}).status_code == 404
    from datetime import datetime, timezone
    u.whatsapp_verified_at = datetime.now(timezone.utc)
    db.commit()
    r = client.post("/api/auth/otp/request", json={"identifier": "+91 98200 77777"})
    assert r.status_code == 200 and len(r.json()["sent_to"]) == 2
    code = channels["wa"][-1][1]
    r = client.post("/api/auth/otp/verify", json={"identifier": "9820077777", "code": code})
    assert r.status_code == 200 and r.json()["user"]["email"] == "otp.phone@niveshaay.com"


def test_access_request_flow(client, admin_headers, channels):
    # only the company domain can ask
    assert client.post("/api/auth/access-request", json={"email": "someone@gmail.com", "full_name": "Some One"}).status_code == 403
    assert client.post("/api/auth/otp/request", json={"identifier": "someone@gmail.com"}).status_code == 403
    # unknown company email: told to request access
    r = client.post("/api/auth/otp/request", json={"identifier": "new.joiner@niveshaay.com"})
    assert r.status_code == 404 and "Request access" in r.json()["detail"]
    r = client.post("/api/auth/access-request", json={"email": "New.Joiner@niveshaay.com", "full_name": "New Joiner", "note": "RM Pune"})
    assert r.status_code == 200, r.text
    assert channels["mail"][-1] == ("jay.chaudhari@niveshaay.com", "Access request: New Joiner (new.joiner@niveshaay.com)")
    assert client.post("/api/auth/access-request", json={"email": "new.joiner@niveshaay.com", "full_name": "New Joiner"}).status_code == 409
    # pending: cannot sign in yet
    r = client.post("/api/auth/otp/request", json={"identifier": "new.joiner@niveshaay.com"})
    assert r.status_code == 409 and "waiting" in r.json()["detail"]
    reqs = client.get("/api/admin/access-requests", headers=admin_headers).json()
    req = next(x for x in reqs if x["email"] == "new.joiner@niveshaay.com")
    r = client.post(f"/api/admin/access-requests/{req['id']}/approve", headers=admin_headers, json={"role": "rm"})
    assert r.status_code == 200 and r.json()["status"] == "approved"
    assert channels["mail"][-1][0] == "new.joiner@niveshaay.com" and "approved" in channels["mail"][-1][1]
    # approved: email code works, then WhatsApp is still unverified (the app asks for it)
    assert client.post("/api/auth/otp/request", json={"identifier": "new.joiner@niveshaay.com"}).status_code == 200
    code = channels["email"][-1][1]
    r = client.post("/api/auth/otp/verify", json={"identifier": "new.joiner@niveshaay.com", "code": code})
    assert r.status_code == 200 and r.json()["user"]["role"] == "rm" and r.json()["user"]["whatsapp_verified_at"] is None
    assert client.post(f"/api/admin/access-requests/{req['id']}/reject", headers=admin_headers).status_code == 409


def test_access_requests_admin_only(client, admin_headers):
    from tests.conftest import make_user
    viewer = make_user(client, admin_headers, "otp.viewer@niveshaay.com", "viewer")
    assert client.get("/api/admin/access-requests", headers=viewer["headers"]).status_code == 403


def test_no_password_login(client):
    r = client.post("/api/auth/login", data={"username": "admin@niveshaay.com", "password": "anything-at-all"})
    assert r.status_code in (404, 405)
