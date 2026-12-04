# The Niveshaay app server: the API plus the Email tracker, Distributor, CRM and Jobs engines, which it starts
# and supervises (lib/engineSupervisor.ts). Only the API's ports are exposed: 4000 (the app's API)
# and 4001 (the public email-content links Zoho fetches). The engines listen on 127.0.0.1 inside
# the container and are never reachable from outside it.
#
# Build from the repository root:  docker build -f apps/api/Dockerfile --build-arg MAIN_APP_URL=https://<web address> .
#
# Playwright's image: Node 22 plus Chromium and its system libraries (the API screenshots
# rebalance PDFs). The Playwright version must match the one in package-lock.json.
FROM mcr.microsoft.com/playwright:v1.62.1-noble

# Python for the engines, and PostgreSQL 18's psql for the one-time data import (Ubuntu's own
# client is older and can't read a PostgreSQL 18 export), from PostgreSQL's official repository.
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 python3-venv python3-pip ca-certificates curl gnupg \
 && install -d /usr/share/postgresql-common/pgdg \
 && curl -fsSL -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc https://www.postgresql.org/media/keys/ACCC4CF8.asc \
 && echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt noble-pgdg main" > /etc/apt/sources.list.d/pgdg.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends postgresql-client-18 \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# ---- API and its workspace packages ----
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/db/package.json packages/db/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci --no-audit --no-fund
COPY packages packages
COPY apps/api apps/api
RUN npm run build --workspace packages/shared \
 && npm run build --workspace packages/db \
 && npm run build --workspace apps/api

# ---- Email tracker engine (Python) ----
COPY services/email-tracker services/email-tracker
RUN python3 -m venv /opt/email-tracker \
 && /opt/email-tracker/bin/pip install --no-cache-dir -r services/email-tracker/requirements.txt
ENV PYTHON_BIN=/opt/email-tracker/bin/python

# ---- Distributor engine: Python server + screens built for embedding ----
COPY services/distributor services/distributor
RUN python3 -m venv services/distributor/backend/.venv \
 && services/distributor/backend/.venv/bin/pip install --no-cache-dir -r services/distributor/backend/requirements.txt
# Where the Distributor's "please sign in" sends people: the app's web address. Required.
ARG MAIN_APP_URL
RUN test -n "$MAIN_APP_URL" || (echo "Set the build argument MAIN_APP_URL to the web app's https address" && exit 1)
RUN cd services/distributor/frontend \
 && npm ci --no-audit --no-fund \
 && MAIN_APP_URL=$MAIN_APP_URL npm run build:embedded

# ---- CRM engine: Python server + its screens (a static build the API serves at /crm-app) ----
# Its data is in its own PostgreSQL database (CRM_ENV_DATABASE_URL), not on the /data volume.
COPY services/crm services/crm
RUN python3 -m venv services/crm/backend/.venv \
 && services/crm/backend/.venv/bin/pip install --no-cache-dir -r services/crm/backend/requirements.txt \
 && cd services/crm/frontend \
 && npm ci --no-audit --no-fund \
 && npm run build \
 && rm -rf node_modules

# ---- Jobs engine (PRIVATE TO ONE PERSON — apps/api/src/config/jobsOwner.ts): a Next.js app built
# with basePath /jobs-app, run by the API on 127.0.0.1. Its database folder is on the /data volume.
COPY services/jobs services/jobs
RUN cd services/jobs \
 && npm ci --no-audit --no-fund \
 && NEXT_TELEMETRY_DISABLED=1 npm run build

ENV NODE_ENV=production \
    EMAIL_TRACKER_DATA_DIR=/data/email-tracker \
    DISTRIBUTOR_DATA_DIR=/data/distributor \
    JOBS_ENV_PGLITE_DIR=/data/jobs/pglite \
    AUTO_TUNNEL=false \
    TEMPLATE_SYNC_INTERVAL_MINUTES=0

# Easypanel (and Docker) restart the service if the API stops answering.
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3   CMD curl -fsS http://127.0.0.1:4000/health || exit 1

# /data must be a persistent volume: the Email tracker's mailbox sign-in and history, the
# Distributor's database and files, and Jobs' database (/data/jobs).
VOLUME ["/data"]
EXPOSE 4000 4001

# Apply any new database migrations, then start the API (which starts the engines).
CMD ["sh", "-c", "node packages/db/dist/migrate.js && node apps/api/dist/server.js"]
