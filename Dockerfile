# The whole Niveshaay app as ONE service on ONE address (Easypanel builds this file by default):
#   - the API (127.0.0.1:4000, plus 4001 for the public email-content links Zoho fetches), which starts
#     and supervises the Email tracker, Distributor, CRM, Business analysis and Jobs engines on 127.0.0.1
#     inside the container;
#   - the website (Next.js, 127.0.0.1:3001);
#   - a small router on port 80 that sends each request to the right one (docker/start-all.mjs).
# docker/start-all.mjs runs them all and stops the container if any stops, so it restarts cleanly.
#
# Easypanel: one App service from this repository (Dockerfile at the root), its Environment = the
# contents of deploy/server.env (scripts/make-server-env.mjs), and ONE domain on this service -> port 80.
#
# Needed at build time (Easypanel passes the Environment to the build, so having it there is enough):
# WEB_ORIGIN (the app's https address). NEXT_PUBLIC_API_URL defaults to it.

# ---- Website build (discarded after the build; only its standalone server is kept) ----
FROM node:22-slim AS web
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/db/package.json packages/db/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci --no-audit --no-fund
COPY packages/shared packages/shared
COPY apps/web apps/web
# The API's public address is baked into the screens at build time: the app's own address (WEB_ORIGIN),
# since the router serves the API there too, unless NEXT_PUBLIC_API_URL says otherwise.
ARG NEXT_PUBLIC_API_URL
ARG WEB_ORIGIN
ENV NEXT_TELEMETRY_DISABLED=1
RUN URL="${NEXT_PUBLIC_API_URL:-$WEB_ORIGIN}"; \
    if [ -z "$URL" ]; then echo "Set WEB_ORIGIN (the app's https address, e.g. https://hub.niveshaay.com) in the service's Environment"; exit 1; fi; \
    npm run build --workspace packages/shared \
 && NEXT_PUBLIC_API_URL="$URL" npm run build --workspace apps/web

# ---- The app: API + engines + the website's server ----
# Playwright's image: Node 22 plus Chromium and its system libraries (the API screenshots rebalance
# PDFs). The Playwright version must match the one in package-lock.json.
FROM mcr.microsoft.com/playwright:v1.62.1-noble

# Python for the engines.
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 python3-venv python3-pip ca-certificates curl \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Amazon's public certificate list: every section checks the shared database's certificate with it.
COPY certs certs

# ---- API and its workspace packages ----
COPY package.json package-lock.json tsconfig.base.json ./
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
# Where the Distributor's "please sign in" sends people: the app's web address (MAIN_APP_URL, or else
# WEB_ORIGIN, which the server settings always have).
ARG MAIN_APP_URL
ARG WEB_ORIGIN
RUN URL="${MAIN_APP_URL:-$WEB_ORIGIN}"; \
    if [ -z "$URL" ]; then echo "Set WEB_ORIGIN (the web app's https address) in the service's Environment"; exit 1; fi; \
    cd services/distributor/frontend \
 && npm ci --no-audit --no-fund \
 && MAIN_APP_URL="$URL" npm run build:embedded

# ---- CRM engine: Python server + its screens (a static build the API serves at /crm-app) ----
COPY services/crm services/crm
RUN python3 -m venv services/crm/backend/.venv \
 && services/crm/backend/.venv/bin/pip install --no-cache-dir -r services/crm/backend/requirements.txt \
 && cd services/crm/frontend \
 && npm ci --no-audit --no-fund \
 && npm run build \
 && rm -rf node_modules

# ---- Business analysis engine: Python server + its screens (a static build the API serves at
# /business-app). Its data is the shared database's nia_analyser schema (the Analyser's tables).
COPY services/business services/business
RUN python3 -m venv services/business/backend/.venv \
 && services/business/backend/.venv/bin/pip install --no-cache-dir -r services/business/backend/requirements.txt \
 && cd services/business/frontend \
 && npm ci --no-audit --no-fund \
 && npm run build \
 && rm -rf node_modules

# ---- Jobs engine (PRIVATE TO ONE PERSON — apps/api/src/config/jobsOwner.ts): a Next.js app built
# with basePath /jobs-app, run by the API on 127.0.0.1.
COPY services/jobs services/jobs
RUN cd services/jobs \
 && npm ci --no-audit --no-fund \
 && NEXT_TELEMETRY_DISABLED=1 npm run build

# ---- The website's self-contained server (from the first stage) ----
COPY --from=web /app/apps/web/.next/standalone /web/
COPY --from=web /app/apps/web/.next/static /web/apps/web/.next/static
COPY --from=web /app/apps/web/public /web/apps/web/public

COPY docker/start-all.mjs docker/start-all.mjs

# No volume: every section keeps all its data in the shared PostgreSQL database (DATABASE_URL), each
# in its own schema, so the container holds nothing that must survive a redeploy.
ENV NODE_ENV=production \
    DATABASE_CA_FILE=/app/certs/aws-rds-global-bundle.pem \
    AUTO_TUNNEL=false \
    TEMPLATE_SYNC_INTERVAL_MINUTES=0

# Easypanel (Docker) restarts the service if the API, the website or the router stops answering.
HEALTHCHECK --interval=30s --timeout=5s --start-period=90s --retries=3 \
  CMD curl -fsS http://127.0.0.1:4000/health >/dev/null && curl -fsS -o /dev/null http://127.0.0.1:80/login || exit 1

EXPOSE 80

CMD ["node", "docker/start-all.mjs"]
