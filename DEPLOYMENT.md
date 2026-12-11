# Deploying the Niveshaay app on Easypanel

One app, five sections (Communication, Email tracker, Distributor, CRM, Expo) plus **Jobs** (private to
jay.chaudhari@niveshaay.com only), one login. On the server it is **one Easypanel service**, built
from the `Dockerfile` at the repository root: it runs the app server and the app's screens together
(`docker/start-all.mjs`). There is no database service and no data volume: **all data of every
section lives in the shared PostgreSQL database** (below), so the server itself holds nothing that must
be kept, and nothing has to be moved onto it at go-live.

| Service | Built from | Listens on | Needs |
|---|---|---|---|
| one App service | GitHub repo, `Dockerfile` (repository root) | **3000** (screens), **4000** (API), **4001** (email content for Zoho) | network access to the database |

The container also runs the Email tracker, Distributor, CRM and Jobs engines. They listen on 127.0.0.1
**inside the container only** and are reached through the API, which checks login and section access
first (for Jobs: that the person is jay.chaudhari@niveshaay.com — nobody else, admins included). Do not expose any port other than 3000, 4000 and 4001.

Repository: `github.com/niveshaaylearning-EB/Zoho-Dashboard`, branch `main`. Build context: the
repository root. (`apps/api/Dockerfile` and `apps/web/Dockerfile` can still build the two parts as two
separate services, if that is ever wanted.)

Server size: the container runs Chromium (PDF screenshots), two Python engines and Node. Give
it at least **2 GB RAM**, ideally 4 GB.

## The database

The company's **Amazon Lightsail PostgreSQL** (Mumbai), database **`smallcase`** — the same database
the CRM already used. Each section has its own schema in it:

| Schema | Section |
|---|---|
| `hub` | the main app: logins, clients, communications, Expo |
| `hub_distributor` | Distributor, including its uploaded and exported files |
| `hub_email_tracker` | Email tracker, including its mailbox sign-in (encrypted) |
| `hub_jobs` | Jobs |
| `dash_data` | CRM |

Other company apps keep their own schemas in the same database (`caskwood_capital`, `nia_analyser`,
`public`): never change or remove those. Every connection is encrypted and checks the database
server's certificate against Amazon's public list in `certs/` (built into the image). The database
server allows 80 connections in all and other apps use about half, so each section keeps only a few.

- The server must reach the database on port **5432**. If the Lightsail database is restricted to
  known addresses, add the server's IP address in Lightsail (database → Networking).
- Backups: Lightsail takes automatic daily snapshots of the database. Check they are switched on
  (database → Snapshots & restore) — they are the backup of every section.

---

## 1. Choose three addresses

All under niveshaay.com, all HTTPS (Easypanel issues the certificates):

| Placeholder used below | Points to | Example |
|---|---|---|
| `WEB` | the service, port 3000 | `https://hub.niveshaay.com` |
| `API` | the service, port 4000 | `https://api.hub.niveshaay.com` |
| `CONTENT` | the service, port 4001 | `https://content.hub.niveshaay.com` |

`WEB` and `API` must share the same parent domain (both under niveshaay.com) so the login cookie works.

## 2. Settings for the service

Jay generates the full settings list on his PC (it contains every key and password, including the
database's, so it is never committed or emailed):
```
node scripts/make-server-env.mjs --web WEB --api API --content CONTENT
```
This writes `deploy/server.env`. It already holds the database address (the same shared database as
on Jay's PC), the production values (`AUTO_TUNNEL=false`, `WEB_ORIGIN`, `NEXT_PUBLIC_API_URL`, `PUBLIC_BASE_URL`, …) and each
engine's own settings (`EMAIL_TRACKER_ENV_*`, `DISTRIBUTOR_ENV_*`, `CRM_ENV_*`, `JOBS_ENV_*`). It
refuses to run if the database setting still points at Jay's PC or the sign-in key is a placeholder.

## 3. Go live — in this order

**Only one copy of the app may run at a time.** Both copies would work on the same data, so every
email would be sorted twice, CRM reminders sent twice and Jobs scans run twice.

1. **Jay: stop the app on his PC** (close the window started by `start-dashboard.bat`). Leave the
   Zoho window and the template-sync task running (see "Known limits").
2. **+ Service → App**, source: the GitHub repo, branch `main`.
   - Build: **Dockerfile**, path `Dockerfile` (the repository root; Easypanel's default).
   - **Environment**: paste the contents of `deploy/server.env` (step 2). Jay then deletes the file.
     Easypanel also hands these to the build, which needs `NEXT_PUBLIC_API_URL` and `WEB_ORIGIN` (both
     in the file); the build stops with a clear message if either is missing.
   - **Domains** (all on this one service): `WEB` → port 3000, `API` → port 4000, `CONTENT` → port 4001.
   - No mounts or volumes.
3. Deploy. On start the app applies any new database changes to its schemas; the data is already there.

The image has a health check (the API's `/health` and the login page), so Easypanel restarts it if
either stops answering; if either part stops, the container stops and restarts as a whole. The screens'
server gets none of the keys and passwords. The `.dockerignore` keeps `deploy/`, every `.env` and local
data out of the image. Easypanel shows every Environment value in the deployment log: keep access to the
logs limited.

**Alternative to Easypanel:** `docker-compose.yml` at the repository root runs the API and web
together on any server with Docker (instructions at the top of that file).

## 4. Check it

1. Open `WEB` → sign in with Jay's email; the code arrives by email and WhatsApp. Everyone else signs
   in as before (their accounts are in the database).
2. Home page shows **Communication**, **Email tracker**, **Distributor**, **CRM**, **Expo** and **Jobs**;
   open each — the same data as on Jay's PC.
3. The service logs show `[jobs] ✓ Ready`, `[email-tracker] … Inbox sorter started` and
   `[distributor-api] … Uvicorn running on http://127.0.0.1:8100`.
4. Sign in from a second account that only has one section: the others must not appear and their
   addresses must return "no access". It must not see the **Jobs** card, and `API/jobs-app` must
   say "Not found".

## 5. After go-live — important

- **Don't start the app on Jay's PC again** while the server runs (see step 3).
- **Sign-in rate limits:** they're set up for Easypanel's proxy out of the box (one proxy in front).
  If the domain is also behind Cloudflare's proxy (orange cloud), add `TRUST_PROXY=2` to the `api`
  service's Environment and redeploy, so limits count each visitor rather than Cloudflare.
- **Mailbox sign-in:** it is kept in the database, encrypted with `EMAIL_TRACKER_SECRET`, so the server
  uses the sign-in made on Jay's PC. Changing `EMAIL_TRACKER_SECRET` means signing in again. If the
  logs ever say `Not signed in` (or that the saved sign-in can't be decrypted), open the `api`
  service console and run
  `cd /app/services/email-tracker && /opt/email-tracker/bin/python sorter.py --login --hub`
  (`--hub` makes it use the app's own database settings and secret) and sign in as research.smallcase@.

## Known limits on the server

- **CRM WhatsApp leads** (RMs texting leads in): its webhook isn't reachable behind the app's login;
  if the Evolution API is set up, use `CRM_ENV_EVOLUTION_INTAKE_POLL_SECONDS=15` (the CRM pulls new
  messages itself). With the Evolution settings empty, the CRM's WhatsApp features stay off.
- **Jobs is private to jay.chaudhari@niveshaay.com.** That address is written in the code
  (`apps/api/src/config/jobsOwner.ts`), not a setting, and Jobs is not a section on Access requests,
  so no admin, setting or access change can open it for anyone else. Its keys (all optional) go in as
  `JOBS_ENV_<NAME>` (`ANTHROPIC_API_KEY`, `SERPAPI_API_KEY`, … — none are set today, so it uses only
  the free job sources and rule-based scores). `JOBS_SECRET` (32+ random characters) must be set.
- **Zoho template sync** (Zoho Marketing Automation has no API for templates) drives a logged-in
  browser on Jay's PC, so it's switched off on the server (`TEMPLATE_SYNC_INTERVAL_MINUTES=0`) and the
  "Sync from Zoho" button there reports that no Zoho browser is reachable. Instead, a hidden task on
  Jay's PC syncs every hour straight into the shared database: `scripts/template-sync-task.ps1` sets it
  up (it starts at sign-in; `-Remove` removes it), and it needs the Zoho window open
  (`start-zoho-browser.bat`). It only syncs templates, so it is safe alongside the server. Log:
  `logs/template-sync.log`.
- **Distributor public links** (unsubscribe links in its campaign emails, attachment links for
  WhatsApp) aren't served yet; a signed public route will be added. No campaigns are enrolled today.
- **WhatsApp batch sending** uses a Redis queue (`REDIS_URL`, Upstash) only to pace the sends: it holds
  batch numbers, no client data — the batches and their results are in the database.
