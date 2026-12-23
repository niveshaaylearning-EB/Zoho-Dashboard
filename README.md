# CRM ↔ Zoho Marketing Automation — Communication Control Center

Phase 1 scaffold implementing `Zoho_Marketing_Internal_CRM_Integration_Specification.pdf`:
CRM-driven email and WhatsApp campaigns through Zoho Marketing Automation, with deterministic
validation, an approval gate, and a Claude-based supplementary content check. WhatsApp sends via
a Zoho Journey per template (no direct WhatsApp-send API exists — see "Known gaps" below) through
a BullMQ/Redis batch queue built for real-account scale (~50,000 clients).

## Structure

```
packages/shared   Enums, zod schemas, shared TS types (job status machine, permissions, API contracts)
packages/db       Drizzle ORM schema, migrations, seed script
apps/api          Node.js + TypeScript Express REST API
apps/web          Next.js + TypeScript + Tailwind frontend (Communication Control Center)
services/*        Section engines run by apps/api on 127.0.0.1: email-tracker, distributor, crm, business, jobs
```

## Where the data lives

**All data of every section is in one shared PostgreSQL database** — the company's Amazon Lightsail
database `smallcase` — set once, as `DATABASE_URL` in `apps/api/.env`. The API passes it to each
engine together with that engine's own schema, so every section stays separate inside it:

| Schema | Section |
|---|---|
| `hub` (`DATABASE_SCHEMA`, default) | the main app (`packages/db`): logins, clients, communications, Expo |
| `hub_distributor` | Distributor, including its uploaded and exported files |
| `hub_email_tracker` | Email tracker, including its mailbox sign-in (encrypted) |
| `hub_jobs` | Jobs |
| `dash_data` | CRM |
| `nia_analyser` | Business analysis (shared with the standalone Equity Business Dashboard app) |

Other company apps use the same database (`caskwood_capital`, `public`): every connection is pinned
to its own schema, never falls back to `public`, and never touches those. `nia_analyser` belongs to the
standalone Equity Business Dashboard (Analyser) app; the Business analysis section reads and writes the
same tables, so both show the same data.
Connections to a database that isn't on this machine are encrypted and check the server's certificate
against `certs/aws-rds-global-bundle.pem` (Amazon's public list; override with `DATABASE_CA_FILE`).
The server allows 80 connections for all its apps, so pools are small (`DATABASE_POOL_SIZE`, default
5 for the API). Each section applies its own migrations to its own schema on start. The WhatsApp
Redis queue holds only batch numbers to pace sends; the batches themselves are in the database.

The **CRM** section (`services/crm`, prospective AIF clients): set `CRM_SECRET` in `apps/api/.env`;
its mail and WhatsApp settings are in `services/crm/backend/.env` (template: `.env.example` there).
One-time setup: `python -m venv .venv` + `pip install -r requirements.txt` in `services/crm/backend`,
and `npm ci && npm run build` in `services/crm/frontend` (rebuild after changing its screens). See
`services/crm/README.md`.

The **Business analysis** section (`services/business`, the equity subscription analytics of the
Equity Business Dashboard): no setting needed (`BUSINESS_SECRET` is made at each start when empty;
`BUSINESS_ENABLED=false` turns it off). One-time setup: `python -m venv .venv` + `pip install -r
requirements.txt` in `services/business/backend`, and `npm ci && npm run build` in
`services/business/frontend` (rebuild after changing its screens).

**Jobs** (`services/jobs`, a Next.js job-search app) is **private to jay.chaudhari@niveshaay.com
only** — not a section, not grantable on Access requests, refused (404) to everyone else including
other admins, both by the API (`apps/api/src/config/jobsOwner.ts`, `routes/jobs.ts`) and by the
engine itself (`services/jobs/src/lib/hub-auth.ts`). Set `JOBS_SECRET` (32+ random characters) in
`apps/api/.env`; its own keys are in `services/jobs/.env.local`. One-time setup: `npm ci && npm run
build` in `services/jobs` (rebuild after changing it, then restart the API).

**Only one copy of the app may run against the shared database** (this PC or the server, never both):
the email sorter, CRM reminders, Jobs scans and Distributor jobs run inside it.

## Template Library

`/templates` in the dashboard — a folder-organized library for the CRM's own template master
(`communication_templates`), mirroring the account's separate Email/WhatsApp folder structure in
Zoho itself. Folders are per-channel (`apps/api/src/routes/templates.ts`, `GET/POST/PATCH/DELETE
/api/templates/folders`); deleting a folder un-categorizes its templates rather than deleting them.
Template CRUD lives at `/api/templates` (`GET/POST/:id GET/PATCH`, `DELETE` = soft-delete via
`isActive = false` so historical jobs can still re-render a since-retired template). This replaced
the old read-only `GET /api/zoho/templates` — the "New communication" form's template dropdown now
points at `/api/templates`.

## Setup

1. Copy `.env.example` to `.env` in the repo root, and also symlink/copy it (or its values) into
   `apps/api/.env` and `packages/db/.env` — each package loads its own `.env` via `dotenv`.
   The important ones to start:
   - `DATABASE_URL` (the shared database — see "Where the data lives"), `JWT_SECRET`,
     `REAL_SEND_CONFIRMATION_PASSWORD` (required — pick your own strong values, see `.env.example`)
   - `ZOHO_MOCK=true` (keep this while developing — see below)

2. Only for development against a throwaway database instead of the shared one: point
   `DATABASE_URL` at a local Postgres (each section then creates its own schema in it).

3. Install dependencies and set up the database:
   ```
   npm install
   npm run db:generate   # generates SQL migrations from packages/db/src/schema.ts
   npm run db:migrate    # applies them to the hub schema
   npm run db:seed       # sample data — refuses anything but a database on this machine
   ```
   Sign-in is by one-time code to the user's email or WhatsApp; the first admin is
   jay.chaudhari@niveshaay.com (`ADMIN_EMAIL`).

4. WhatsApp sending needs Redis (BullMQ queue) — set `REDIS_URL` in `.env` to a free
   [Upstash](https://upstash.com) Redis database's `rediss://` connection string. Not needed
   for email-only usage; the API boots fine without it, WhatsApp send/test-send just errors
   until it's set.

5. Run everything:
   ```
   npm run dev
   ```
   API on http://localhost:4000, web app on http://localhost:3000, and a separate minimal
   content-only app on http://localhost:4001 (`CONTENT_PORT`) — this is the *only* one of the
   three the Cloudflare tunnel ever exposes publicly (see `apps/api/src/lib/tunnelManager.ts`
   and `apps/api/src/contentApp.ts`); the main API (auth, client PII, real-send actions) is
   never tunneled. The API log should show "WhatsApp batch-send worker started" once
   `REDIS_URL` is configured.

## Going live against real Zoho

With `ZOHO_MOCK=true`, the Zoho client returns realistic fake responses so the entire job
lifecycle (draft → recipients → preview → validate → approve → schedule → send → report) can be
exercised without touching any real account. To connect to the real account:

1. Fill in `ZOHO_CLIENT_ID`, `ZOHO_CLIENT_SECRET`, `ZOHO_REFRESH_TOKEN`, `ZOHO_ACCOUNTS_DOMAIN`
   (matches the account's data center: `.com` / `.in` / `.eu` / …), `ZOHO_API_DOMAIN`,
   `ZOHO_FROM_EMAIL`, `ZOHO_FROM_NAME`.
2. Create one Zoho mailing list containing only internal test addresses, and set its list key as
   `ZOHO_TEST_LIST_KEY` — `/test-email` and `/schedule` (email channel) send through this list.
   **STRICT RULE for this account:** the only list authorized for this is "Jay". Do not point
   `ZOHO_TEST_LIST_KEY` (or any campaign/list-targeting code) at any other list in the account
   without explicit sign-off — most other lists are real client lists with hundreds to thousands
   of contacts.
3. Set `PUBLIC_BASE_URL` to a URL Zoho's servers can actually reach — createCampaign hands Zoho a
   `content_url` pointing back at this API (`/api/communications/:id/content/email`) so Zoho can
   fetch the rendered HTML.
4. Set `ANTHROPIC_API_KEY` to enable Claude's supplementary content check (optional — validation
   still runs deterministically without it).
5. Set `ZOHO_DEFAULT_TOPIC_ID` if the account has more than one Marketing Automation topic —
   otherwise the account's first topic is auto-detected. **This field is genuinely mandatory on
   `createCampaign` even though it isn't surfaced in the campaign-creation UI** — confirmed live;
   omitting it silently fails with a generic "Mandatory Fields are not found" error that gives no
   indication topicId is the cause.
6. Also confirmed live: the OAuth scope string needs `campaign.READ`/`lead.READ` requested
   *explicitly* — `campaign.ALL`/`lead.ALL` alone were not sufficient for some read endpoints
   (`getleads`, `recentcampaigns`) despite docs implying ALL is a superset. WhatsApp sending needs
   two more scopes on top: `journey.READ` and `journey.CREATE`.
7. For WhatsApp: build one Journey per approved template in Zoho's UI (**Journeys → Create Journey**
   → an **Open Trigger** node — "when a contact enters the journey through API call" — connected to
   a **Send WhatsApp** action node with that template selected → publish/activate it). Then set that
   template's `whatsappJourneyKey`/`whatsappTriggerKey` columns (via `GET /api/v1/journeys` to find
   the values) so `/test-whatsapp` and `/send` can trigger it.
8. Flip `ZOHO_MOCK=false` and test deliberately, as an authorized user, starting with `/test-email`
   / `/test-whatsapp` against the test list before ever approving/scheduling a job against real
   clients.

## Known gaps (intentional — see the spec's own cautions)

- **WhatsApp sending — implemented via Zoho Journeys, confirmed live with a real delivered
  message.** There's no direct WhatsApp-send API (that part only exists behind Zoho's internal,
  browser-session-only SPA API — confirmed by capturing the real request via DevTools and
  replaying it with our OAuth token, which 500s every time). Instead, build one Journey per
  approved WhatsApp template in Zoho's UI (Open Trigger → Send WhatsApp action, published), record
  its `journey_key`/`trigger_key` on that template's `communication_templates` row
  (`whatsappJourneyKey`/`whatsappTriggerKey`), and `/test-whatsapp` / `/send` trigger it via
  `apps/api/src/integrations/zoho/journeysClient.ts`. Note: `/test-whatsapp` takes `toEmail`
  (must be an existing lead on the test list), not a phone number — this mechanism works by lead
  email + list membership. **For recurring use (e.g. the same client getting next month's rebalance
  notification through the same journey), enable that journey's Settings → Re-entry criteria →
  "Allow re-entry of contacts."** Without it, Zoho won't re-fire the same lead through the same
  journey a second time. Once enabled, note the API response still reports the lead under
  `already_triggered` even when a real message is sent again — check `status: "success"` /
  `ignored_leads`, not `already_triggered` vs `triggered_leads`, to judge success.
  The Library's email templates still have no API at all (see below) — that limitation is
  unrelated to WhatsApp and remains manual-export-only.
- **WhatsApp sending is batched through a BullMQ/Redis queue** (`apps/api/src/queue/`), not sent
  synchronously inside the request — needed for the account's real scale (~50,000 clients) since
  Zoho's Journey trigger API caps at 200 leads/call and is rate-limited to ~100 calls/5min.
  `/send` chunks leads into `WHATSAPP_BATCH_SIZE`-sized groups, writes one `whatsapp_send_batches`
  row per chunk, and enqueues them; the in-process worker (started in `server.ts`, needs
  `REDIS_URL`) processes them at a paced rate and flips the job to `SENT`/`PARTIALLY_FAILED` once
  all batches are terminal (WhatsApp-only jobs only — mixed email+WhatsApp jobs still track email
  completion via `/report` separately, unchanged). Progress is visible via `GET /report`'s
  `whatsappBatches` field. Email doesn't need this — Zoho's campaign API takes the whole list in
  one call regardless of size.
- **Zoho mailing list lookup, campaign creation/scheduling/deletion, and topic lookup**
  (`apps/api/src/integrations/zoho/`): all confirmed live end-to-end against the real account,
  including a real (deleted-after) test campaign created and scheduled.
- **No in-place rescheduling.** Calling `/schedule` again on a job whose campaign is already
  scheduled for a different time is rejected (409) rather than attempted — confirmed live that
  Zoho's `sendcampaign` silently ignores a new time on an already-scheduled campaign while
  returning a misleading success response. To change a schedule, `/cancel` the job (which deletes
  the real Zoho campaign) and create/schedule a new one.
- **Saved segments**: `clientSelection.mode: "SEGMENT"` is rejected with a clear error — the spec's
  own suggested schema (Section 11) has no segments table yet. Use `FILTER` or `MANUAL` for now.
- **Dashboard job list** doesn't yet show live recipient counts or per-channel delivery metrics
  inline (Section 15) — open a job's detail page for its full report. Extending the list endpoint
  with an aggregated join is a natural next step.
- **Rebalance communication journeys** (T-1/T+1/T+7/T+15, Section 16) are Phase 3 and not built.

## Verification

See the plan's verification steps: seed the DB, run `npm run dev` with `ZOHO_MOCK=true`, and walk
a Green Energy rebalance job through the UI end-to-end (create → resolve recipients → preview →
validate → approve → schedule → send → report).
