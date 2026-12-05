import os
import tempfile
from pathlib import Path

_tmp = Path(tempfile.mkdtemp(prefix="niveshaay_test_"))
os.environ["DATABASE_URL"] = os.environ.get("PG_TEST_URL") or f"sqlite:///{(_tmp / 'test.db').as_posix()}"
os.environ["BOOTSTRAP_ADMIN_EMAIL"] = "admin@niveshaay.com"
os.environ["STORAGE_DIR"] = str(_tmp / "storage")
os.environ["USE_CELERY"] = "false"
for key in ("GOOGLE_PLACES_API_KEY", "BRAVE_SEARCH_API_KEY", "ANTHROPIC_API_KEY", "ARN_FEED_URL", "EMAIL_VERIFIER_API_KEY",
            "DOUBLETICK_API_KEY", "SMTP_HOST", "SMTP_PASSWORD", "ZOHO_MAIL_API_KEY", "APIFY_API_TOKEN"):
    os.environ[key] = ""

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.db import SessionLocal  # noqa: E402
from app.main import app  # noqa: E402


@pytest.fixture(scope="session")
def client():
    with TestClient(app) as c:
        yield c


@pytest.fixture(scope="session")
def admin_headers(client):
    return _headers_for("admin@niveshaay.com")[0]


@pytest.fixture
def db(client):
    s = SessionLocal()
    try:
        yield s
    finally:
        s.rollback()
        s.close()


def make_user(client, admin_headers, email: str, role: str) -> dict:
    r = client.post("/api/users", headers=admin_headers, json={"email": email, "full_name": email.split("@")[0], "role": role})
    assert r.status_code in (200, 409), r.text
    headers, uid = _headers_for(email)
    return {"headers": headers, "id": uid}


def _headers_for(email: str) -> tuple[dict, int]:
    """Sign-in is by one-time code only; tests mint the session token directly."""
    from sqlalchemy import select

    from app.models import User
    from app.security import create_token
    from datetime import datetime, timezone
    with SessionLocal() as s:
        user = s.scalar(select(User).where(User.email == email))
        if user.whatsapp_verified_at is None:  # every signed-in user must have a verified WhatsApp number
            user.whatsapp_phone, user.whatsapp_verified_at = f"+9190000{user.id:05d}", datetime.now(timezone.utc)
            s.commit()
        return {"Authorization": f"Bearer {create_token(user)}"}, user.id
