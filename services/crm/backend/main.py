"""Niveshaay CRM API (the Prospect Portal) — the CRM section of the Niveshaay dashboard.

Run by the dashboard's API (apps/api/src/lib/crmEngine.ts) on 127.0.0.1, behind its login and CRM
section check (hub_bridge.py). Its own database: CRM_DATABASE_URL, schema dash_data.

Shares the AIF dashboard's PostgreSQL database (schema dash_data): users come from
data_users, leads from prospective_clients / prospective_client_journey / prospective_access.
"""
import logging
import os
from pathlib import Path

from dotenv import load_dotenv

load_dotenv(Path(__file__).resolve().parent / ".env")

from fastapi import FastAPI  # noqa: E402
from fastapi.middleware.cors import CORSMiddleware  # noqa: E402
from sqlmodel import Session  # noqa: E402

from access import ensure_access_columns  # noqa: E402
from database import engine  # noqa: E402
from prospect_db import ensure_prospect_tables  # noqa: E402
import crm_settings  # noqa: E402
import handlers  # noqa: E402
import hub_bridge  # noqa: E402
import whatsapp_transfer  # noqa: E402
import lead_intake  # noqa: E402
import partner  # noqa: E402
import website_leads  # noqa: E402
import reminders  # noqa: E402
import subscriber_check  # noqa: E402
import lead_business  # noqa: E402
import hub_assistant  # noqa: E402
from routers import analytics, auth, journey, meetings, prospects, webhooks  # noqa: E402
from routers import partner as partner_router  # noqa: E402
from routers import website_leads as website_leads_router  # noqa: E402
from routers import crm_settings as crm_settings_router  # noqa: E402
from routers import reminders as reminders_router  # noqa: E402
from routers import subscriber_check as subscriber_check_router  # noqa: E402

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

app = FastAPI(title="Niveshaay CRM", version="2.0.0")

origins = [o.strip() for o in os.getenv("ALLOWED_ORIGINS", "http://localhost:5174").split(",") if o.strip()]
app.add_middleware(CORSMiddleware, allow_origins=origins, allow_credentials=True, allow_methods=["*"], allow_headers=["*"])


@app.on_event("startup")
def startup() -> None:
    if engine is None:
        logger.warning("Database not configured; set DB_* in backend/.env")
        return
    try:
        with Session(engine) as session:
            # The schema and team table first: on a fresh database nothing else exists yet.
            hub_bridge.ensure_users_table(session)
            ensure_prospect_tables(session)
            ensure_access_columns(session)
            reminders.ensure_reminder_tables(session)
            lead_intake.ensure_intake_table(session)
            partner.ensure_table(session)
            website_leads.ensure_table(session)
            crm_settings.ensure_table(session)
            subscriber_check.ensure_tables(session)
            fixed = handlers.normalize_existing(session)
            if fixed:
                logger.info("Handled By: %s lead(s) moved to the canonical handler name", fixed)
        logger.info("CRM tables ready")
    except Exception:
        logger.exception("Startup table check failed")
    reminders.start_scheduler(engine)
    lead_intake.start_poller(engine)
    partner.start_retry_loop(engine)          # transfers to the AIF CRM that did not get through yet
    subscriber_check.start(engine)            # confirmed leads vs the subscriber file: daily and after each upload


@app.get("/health")
def health():
    return {"status": "ok", "service": "Niveshaay CRM"}


app.include_router(auth.router)
app.include_router(prospects.router)
app.include_router(journey.router)
app.include_router(meetings.router)
app.include_router(analytics.router)
app.include_router(reminders_router.router)
app.include_router(webhooks.router)          # /api/intake/status (signed-in)
app.include_router(webhooks.webhook_router)  # /api/webhooks/evolution (token)
app.include_router(partner_router.router)   # /api/partner/* (From AIF page; /leads + /ping with X-Partner-Key)
app.include_router(website_leads_router.router)  # /api/website-leads/* (Website Leads page; /intake via the Zoho Forms webhook)
app.include_router(crm_settings_router.router)  # /api/settings/* (who the Transfer to AIF e-mail goes to)
app.include_router(subscriber_check_router.router)  # /api/subscriber-check/* (confirmed vs really subscribed)
app.include_router(lead_business.router)     # /api/lead-business (business from confirmed leads: Jay only, 404 for everyone else)
app.include_router(hub_assistant.router)      # /api/hub-assistant/* (the dashboard's AI assistant: read-only question tools)
app.include_router(hub_bridge.router)        # /api/internal/team (the Niveshaay dashboard only)
app.include_router(whatsapp_transfer.router)  # /api/internal/whatsapp-transfer (Transfer to Jay, the dashboard API only)
