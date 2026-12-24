"""Business analysis engine — the Equity Business Dashboard's data, as a section of the Niveshaay dashboard.

Run by the dashboard's API (apps/api/src/lib/businessEngine.ts) on 127.0.0.1 only, in trusted-proxy
mode: the API signs people in, checks they have the Business analysis section, and forwards their
requests here with TRUSTED_PROXY_SECRET and who they are (app/hub_auth.py). There is no login here.
The screens (services/business/frontend) are a static build the API serves itself.

Data: the shared PostgreSQL database (DATABASE_URL), schema ANALYSER_SCHEMA (default nia_analyser) —
the same tables the standalone Equity Business Dashboard uses, in the same format, so an upload in
either shows in both. The active dataset is kept in memory once, precompressed, and served to everyone
from there (app/dataset.py); it is loaded in the background as soon as this starts.

  GET  /api/health              no auth; {"ok", "dataset": ready|loading|empty|error}
  GET  /api/me                  who you are here (role, may upload, assistant available)
  GET  /api/data/meta           the active upload; logged as data_access
  GET  /api/data/rows           its rows (JSON array; brotli/gzip; ETag = upload id, 304 when unchanged)
  POST /api/data/upload         a new dataset (admin/operations/editor)
  GET  /api/audit/logs          audit trail (admin)
  GET  /api/assistant/status, POST /api/assistant/ask   the admin-only assistant (needs ANTHROPIC_API_KEY)
  GET  /api/hub-assistant/catalog, POST /api/hub-assistant/run   read-only lookups for the hub's assistant
"""
import logging
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, Request

from app import dataset, db
from app.config import settings
from app.hub_auth import HubUser, current_user
from app.routers.assistant import router as assistant_router
from app.routers.audit import router as audit_router
from app.routers.data import router as data_router
from app.routers.hub_assistant import router as hub_assistant_router

log = logging.getLogger("uvicorn.error")


@asynccontextmanager
async def lifespan(_app: FastAPI):
    if not settings.trusted_proxy_secret:
        log.warning("TRUSTED_PROXY_SECRET is not set: every request will be refused")
    try:
        db.ensure_schema()
    except Exception:
        log.exception("Creating the tables failed")
    # Load the dataset now, in the background, so the first visitor doesn't wait for the download.
    dataset.refresh_in_background()
    yield
    db.close()


app = FastAPI(title="Business analysis engine", docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)


@app.middleware("http")
async def security_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    # Client data: never kept by a browser or proxy unless the route says otherwise (/api/data/rows).
    response.headers.setdefault("Cache-Control", "no-store")
    return response


@app.get("/api/health")
def health():
    return {"ok": True, "dataset": dataset.cache.state}


@app.get("/api/me")
def me(user: HubUser = Depends(current_user)):
    return {
        "email": user.email,
        "username": user.email.split("@")[0],
        "full_name": user.name or user.nia_full_name or user.email.split("@")[0],
        "role": user.role,
        "can_upload": user.can_upload,
        "assistant": user.role == "admin" and bool(settings.anthropic_api_key),
    }


app.include_router(data_router, prefix="/api/data")
app.include_router(audit_router, prefix="/api/audit")
app.include_router(assistant_router, prefix="/api/assistant")
app.include_router(hub_assistant_router, prefix="/api/hub-assistant")
