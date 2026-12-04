# Deploying the Niveshaay app on Easypanel

One app, five sections (Communication, Email tracker, Distributor, CRM, Expo) plus **Jobs** (private to
jay.chaudhari@niveshaay.com only), one login. On the server it is
**three Easypanel services**: a database, the app server, and the app's screens.

| Service | Built from | Listens on | Needs |
|---|---|---|---|
| `db` | Easypanel **Postgres** template | 5432 (internal only) | its own volume (Easypanel does this) |
| `api` | GitHub repo, `apps/api/Dockerfile` | **4000** (API) and **4001** (email content for Zoho) | a volume at **`/data`** |
| `web` | GitHub repo, `apps/web/Dockerfile` | **3000** | nothing else |

The `api` container also runs the Email tracker, Distributor, CRM and Jobs engines. They listen on 127.0.0.1
**inside the container only** and are reached through the API, which checks login and section access
first (for Jobs: that the person is jay.chaudhari@niveshaay.com — nobody else, admins included). Do not expose any port other than 4000 and 4001.

Repository: `github.com/niveshaaylearning-EB/Zoho-Dashboard`, branch `one-roof-sections` (or `main`
once it's merged). Build context for both Dockerfiles: the repository root.

Server size: the `api` container runs Chromium (PDF screenshots), two Python engines and Node. Give
it at least **2 GB RAM**, ideally 4 GB.

---

## 1. Choose three addresses

All under niveshaay.com, all HTTPS (Easypanel issues the certificates):

| Placeholder used below | Points to | Example |
|---|---|---|
| `WEB` | `web` service, port 3000 | `https://hub.niveshaay.com` |
| `API` | `api` service, port 4000 | `https://api.hub.niveshaay.com` |
| `CONTENT` | `api` service, port 4001 | `https://content.hub.niveshaay.com` |

`WEB` and `API` must share the same parent domain (both under niveshaay.com) so the login cookie works.

## 2. Create the `db` service

Easypanel → **+ Service → Postgres**, image **`postgres:18`** (Jay's database is PostgreSQL 18; an
older server version can refuse its export). Note its internal connection URL (looks like
`postgres://postgres:<password>@<project>_db:5432/<db>`) — it's `DATABASE_URL` below.

## 3. Create the `api` service

1. **+ Service → App**, source: the GitHub repo and branch above.
2. Build: **Dockerfile**, path `apps/api/Dockerfile`.
   Build argument: `MAIN_APP_URL=WEB` (the real `WEB` address).
3. **Mounts → Volume** at `/data`.
4. **Domains**: `API` → port 4000, and `CONTENT` → port 4001.
5. **Environment**: Jay generates the full settings list on his PC (it contains every key and
   password, so it is never committed or emailed):
   ```
   node scripts/make-server-env.mjs --web WEB --content CONTENT --database-url "<db URL from step 2>"
   ```
   This writes `deploy/server.env`. Paste its contents into the `api` service's Environment, then
   delete the file. It already sets the production values (`AUTO_TUNNEL=false`, `WEB_ORIGIN`,
   `PUBLIC_BASE_URL`, …) and passes each engine only its own settings (`EMAIL_TRACKER_ENV_*`,
   `DISTRIBUTOR_ENV_*`).
6. Also add `DATA_IMPORT_ENABLED=true` — it switches on the one-time **Import data** page used in
   step 5. Remove it again after go-live (step 7).

## 4. Create the `web` service

1. **+ Service → App**, same repo and branch.
2. Build: **Dockerfile**, path `apps/web/Dockerfile`.
   Build argument: `NEXT_PUBLIC_API_URL=API` (the real `API` address). The build stops with a clear
   message if it's missing, rather than producing screens that point at the wrong place.
3. **Domains**: `WEB` → port 3000. No environment or volume needed.

Both images have health checks (`/health` on the API, the login page on the web), so Easypanel
restarts a service that stops answering. The web image runs only Next's self-contained server, as a
non-root user; the `.dockerignore` keeps `migration/`, `deploy/`, every `.env` and engine data out of
both images.

**Alternative to Easypanel:** `docker-compose.yml` at the repository root runs the database, API and
web together on any server with Docker (instructions at the top of that file). It's also the easiest
way to do a full test of the images before go-live.

## 5. Move the data from Jay's PC

Done by Jay from the browser — no server commands. At go-live, in one sitting (the data keeps
changing until then):

1. **Deploy `api` and `web`** (steps 3–4). On a fresh server the Email tracker and Distributor engines
   wait for their data instead of starting empty — the logs say `waiting for its data`.
2. **Jay: stop the app on his PC** (close the `npm run dev` terminal) and pack the data, in `D:\Zoho`:
   ```
   node scripts/export-data-for-server.mjs
   ```
   It refuses to run while the app is running, and creates `D:\Zoho\migration\` with 4 files (~80 MB):
   the main database, the Email tracker data (incl. mailbox sign-in), the Distributor data, and
   checksums.
3. **Jay: open `WEB`, sign in** (the server creates the admin account on first sign-in; add the
   WhatsApp number when asked), click **Import data** in the top bar, choose the 4 files, **Import**.
   It checks the files against their checksums and for unsafe contents, loads the database and the
   engines' data, and starts both engines — a few minutes. Then everyone signs in again.
4. **Delete `D:\Zoho\migration\`** on Jay's PC.

The Import data page only exists for the admin, only while `DATA_IMPORT_ENABLED=true`, and only while
the server is still empty (no clients, communications, other users or engine data) — once an import
has run it refuses, so it can never overwrite live data.

<details><summary>Fallback: moving the data by hand (if the page can't be used)</summary>

Upload the 4 files to the server (WinSCP/`scp`, never email or chat), e.g. `/root/migration/`, then:
```
cd /root/migration && sha256sum -c SHA256SUMS.txt
gunzip -c niveshaay-db.sql.gz | docker exec -i <db container> psql -U postgres -d <database name> -v ON_ERROR_STOP=1
API=<api container>
docker cp email-tracker-data.tar.gz $API:/tmp/ && docker cp distributor-data.tar.gz $API:/tmp/
docker exec $API sh -c "mkdir -p /data/email-tracker /data/distributor   && tar -xzf /tmp/email-tracker-data.tar.gz -C /data/email-tracker   && tar -xzf /tmp/distributor-data.tar.gz -C /data/distributor && rm /tmp/*-data.tar.gz"
```
Then restart the `api` service so the engines start on their data.
</details>

## 6. Check it

1. Open `WEB` → sign in with Jay's email; the code arrives by email and WhatsApp.
2. Home page shows **Communication**, **Email tracker**, **Distributor**, **CRM**, **Expo** and **Jobs**; open each.
   `api` logs show `[jobs] ✓ Ready`.
3. `api` service logs show `[email-tracker] … Inbox sorter started` and
   `[distributor-api] … Uvicorn running on http://127.0.0.1:8100`.
4. Sign in from a second account that only has one section: the others must not appear and their
   addresses must return "no access". It must not see the **Jobs** card, and `API/jobs-app` must
   say "Not found".

## 7. After go-live — important

- **Remove `DATA_IMPORT_ENABLED`** from the `api` service's Environment and redeploy.
- **Sign-in rate limits:** they're set up for Easypanel's proxy out of the box (one proxy in front).
  If the domain is also behind Cloudflare's proxy (orange cloud), add `TRUST_PROXY=2` to the `api`
  service's Environment and redeploy, so limits count each visitor rather than Cloudflare.
- **Stop the copy on Jay's PC for good** (don't run `npm run dev` there against live data). Two copies
  would sort every email twice and double the Claude cost.
- If the mailbox sign-in ever expires (logs say `Not signed in`), open the `api` service console and run:
  `cd /app/services/email-tracker && DATA_DIR=/data/email-tracker /opt/email-tracker/bin/python sorter.py --login`
  and sign in as research.smallcase@.

## Known limits on the server

- **CRM data is not on this server.** The CRM keeps its leads in its own PostgreSQL database
  (`CRM_ENV_DATABASE_URL`, today the Amazon Lightsail database `smallcase`, schema `dash_data`), so
  nothing of it is in the data export/import. That database must accept connections from the
  server: in Lightsail, allow the server's IP address under the database's networking settings.
- **CRM WhatsApp leads** (RMs texting leads in): its webhook isn't reachable behind the app's login;
  if the Evolution API is set up, use `CRM_ENV_EVOLUTION_INTAKE_POLL_SECONDS=15` (the CRM pulls new
  messages itself). With the Evolution settings empty, the CRM's WhatsApp features stay off.
- **Only one copy of the CRM may run** against its database: its reminder scheduler runs inside it,
  so running it on Jay's PC and on the server at once would remind people twice.
- **Jobs is private to jay.chaudhari@niveshaay.com.** That address is written in the code
  (`apps/api/src/config/jobsOwner.ts`), not a setting, and Jobs is not a section on Access requests,
  so no admin, setting or access change can open it for anyone else. Its keys (all optional) go in as
  `JOBS_ENV_<NAME>` (`ANTHROPIC_API_KEY`, `SERPAPI_API_KEY`, … — none are set today, so it uses only
  the free job sources and rule-based scores). `JOBS_SECRET` (32+ random characters) must be set.
- **Jobs data is on Jay's PC today** (`C:/Users/Admin/jobsearch-data/pglite`), not in the data
  export. To move it: on the PC, Jobs → Settings → Data → download the backup; on the server, the
  same page → restore it. The server keeps it in `/data/jobs`.
- **Only one copy of Jobs may run** on one database folder (and its scheduled scans at the times in
  Jobs → Settings → Schedule run inside it): once it's on the server, stop it on the PC.
- **Zoho template sync** drives a logged-in browser on Jay's PC; it's switched off on the server
  (`TEMPLATE_SYNC_INTERVAL_MINUTES=0`). The manual template button still works where a browser exists.
- **Distributor public links** (unsubscribe links in its campaign emails, attachment links for
  WhatsApp) aren't served yet; a signed public route will be added. No campaigns are enrolled today.
- The Distributor keeps its own SQLite database on the `/data` volume; moving it into Postgres is an
  optional later step.
