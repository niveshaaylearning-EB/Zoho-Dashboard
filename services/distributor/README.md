# Niveshaay Distributor Intelligence

Discovers, verifies, de-duplicates, scores and manages mutual fund / PMS / AIF distributor prospects across
India's metros, toward a pipeline of 5,000 unique prospects. Every stored fact carries source evidence;
nothing is generated or simulated.

| Layer | Stack |
|---|---|
| Frontend | Next.js 15, React 19, TypeScript, Tailwind CSS 4, shadcn/ui, Recharts |
| API | Python 3.12, FastAPI, SQLAlchemy 2, Alembic, Pydantic |
| Jobs | Celery + Redis (production) or an in-process worker thread (local dev) |
| Data | PostgreSQL 16 (production), SQLite (local dev/tests only) |
| Processing | pandas, OpenPyXL, RapidFuzz, phonenumbers, BeautifulSoup |
| AI | Claude via the Anthropic SDK: classification, evidence extraction, and matching/ranking LinkedIn people |

## What it does

- **Discovery**: Google Places API (New) text search and a licensed search API (Brave or Google CSE) across city × keyword units. Each job has checkpoints, so pause, resume and stop work; it also has daily quota and budget limits.
- **AMFI ARN data**: assisted import. A person downloads the AMFI "Locate Distributor" export in a browser and uploads it. The import handles AMFI and suspended-list files, flexible column mapping, duplicate ARNs and periodic expiry rechecks. A licensed ARN feed connector is optional. See [docs/SOURCES_AND_COMPLIANCE.md](docs/SOURCES_AND_COMPLIANCE.md) for why the AMFI website is not automated.
- **Website enrichment**: a polite crawler. It uses an honest User-Agent, obeys robots.txt and crawl-delay, waits ≥5 s per host and reads at most 6 pages per site. It extracts published emails and phones, named contacts, ARN claims, product evidence and an activity signal.
- **People on LinkedIn**: for a firm (or a batch of top firms within a spend limit), finds its LinkedIn company page and the people whose current title there makes them worth approaching: owners and decision makers, sales and partnership heads, investment and product heads, wealth and relationship managers. It uses Apify (no LinkedIn login). Claude checks the page match and ranks whom to approach first, seeing titles but never names. Every run is capped, with a monthly budget. See [docs/SOURCES_AND_COMPLIANCE.md](docs/SOURCES_AND_COMPLIANCE.md#linkedin-people-via-apify).
- **Classification**: Claude returns categories, products, business model, activity and relevance. Every product claim must quote text that exists on the source page, or it is dropped. A deterministic rules classifier is used when no API key is set.
- **Verification**: tracked as four separate dimensions: ARN registration, business identity, contact (Publicly Listed / Format Validated / Deliverability Checked / Manually Confirmed / Unverified / Invalid) and outreach basis. A valid format alone never counts as verified.
- **Deduplication**: at ingest, records with the same ARN, Google place ID, domain, phone, email, or normalized name in the same city are matched to the existing prospect. A batch job finds fuzzy name/address matches for review. Merges keep a tombstone and all source history.
- **Scoring**: a 100-point explainable score (products 30, identity 25, contacts 20, activity 15, fit 10). The rationale is stored per prospect. Overrides need a reason and survive recomputation.
- **Dashboard pages**: Overview, Prospect Database (all 25 columns, filters, sorting, pagination, bulk edit), Discovery Control Center, Verification Queue, Duplicates, Sales Pipeline, Imports, Exports & Reports, and Settings & Compliance (cities and targets, users and roles, data-source terms, outreach approval, retention, do-not-contact list, audit log).
- **Exports**: Excel or CSV. Excel exports include a Source Evidence sheet and timestamps. Suppressed records are excluded by default. A data-quality report is also available.

## Quick start (local development, Windows/macOS/Linux)

```bash
# Backend
cd backend
python -m venv .venv
.venv/Scripts/pip install -r requirements.txt        # macOS/Linux: .venv/bin/pip
cp ../.env.example .env                               # set BOOTSTRAP_ADMIN_EMAIL; add API keys when available
.venv/Scripts/python -m uvicorn app.main:app --port 8000
#   -> migrations run automatically; default metros/targets and the admin user are seeded

# Frontend (second terminal)
cd frontend
npm install
npm run dev          # http://localhost:3000  (proxies /api to http://localhost:8000; override with BACKEND_URL)
```

Sign in with `BOOTSTRAP_ADMIN_EMAIL` using a one-time code (email via Zoho, or WhatsApp via DoubleTick once a number is verified). There is no password sign-in. New colleagues request access from the login page and the admin approves them.

Production deployment uses Docker Compose with PostgreSQL, Redis, a Celery worker and Celery beat. See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

## Tests

```bash
cd backend && .venv/Scripts/python -m pytest -q          # 33 tests, SQLite
PG_TEST_URL=postgresql+psycopg://user:pass@host/db pytest -q   # same suite on PostgreSQL (also run in CI)
cd frontend && npm run build                             # type-check + lint + production build
```

The tests cover:
- normalization
- the crawler: extraction, robots.txt compliance, unreachable sites
- ingest matching, fuzzy dedup and merge
- AMFI import: title rows, duplicate ARNs, ignored residence phones, expiry, suspended list, linking website ARN claims
- contact verification rules
- scoring, priority bands and overrides
- the AI evidence-quote guard
- the API flow: review gate, suppression, DNC, export contents, role permissions, CSV provenance, compliance-only outreach approval
- jobs: discovery with a fake Places client, checkpoint pause/resume without refetching, missing credentials reported rather than faked

## Repository layout

```
backend/
  app/
    api/           admin.py (auth, users, cities, sources, settings, suppression, audit)
                   prospects.py (table, detail, edits, contacts, verification, pipeline, Zoho push)
                   operations.py (dashboard, jobs, imports, duplicates, exports, reports)
    connectors/    google_places.py, search_api.py, website.py
    services/      ingest, dedup, scoring, classifier, contact_verification, arn_verification,
                   amfi_import, enrichment, review, governance, exporter, prospect_query, zoho, usage, audit
    jobs/          runner.py (lifecycle/checkpoints), handlers.py, celery_app.py (worker + beat schedule)
    models.py      21 normalized tables;  enums.py  controlled vocabularies
  alembic/         migrations (0001 initial schema)
  scripts/run_pilot.py
  tests/
frontend/src/app/(app)/   overview, prospects, prospects/[id], discovery, verification, duplicates,
                          pipeline, imports, exports, settings
docs/              API_CONFIGURATION, DEPLOYMENT, SOURCES_AND_COMPLIANCE, PILOT, schema_postgresql.sql
```

## Roles

| Role | Can |
|---|---|
| admin | everything, including users, data sources and retention |
| compliance | Verification Queue decisions, ARN/contact verification, suppression list (add/remove), approve bulk outreach, audit log, export suppressed records |
| manager | run jobs, assign RMs, bulk edit, score overrides, exports, review decisions, Zoho push |
| rm | edit remarks/status/follow-ups and log activity on **assigned** prospects; export own records |
| viewer | read-only |

## Status and next steps

The application is complete and tested. **The Phase 4 pilot has not been run.** It needs API credentials that are not in this environment, plus an AMFI export downloaded by a person. [docs/PILOT.md](docs/PILOT.md) has the exact steps, and `scripts/run_pilot.py` produces the pilot report once those inputs exist.
