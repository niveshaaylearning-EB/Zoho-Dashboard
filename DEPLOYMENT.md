# Deploying the Niveshaay app on Easypanel

One app, three sections (Communication, Email tracker, Distributor), one login. On the server it is
**three Easypanel services**: a database, the app server, and the app's screens.

| Service | Built from | Listens on | Needs |
|---|---|---|---|
| `db` | Easypanel **Postgres** template | 5432 (internal only) | its own volume (Easypanel does this) |
| `api` | GitHub repo, `apps/api/Dockerfile` | **4000** (API) and **4001** (email content for Zoho) | a volume at **`/data`** |
| `web` | GitHub repo, `apps/web/Dockerfile` | **3000** | nothing else |

The `api` container also runs the Email tracker and Distributor engines. They listen on 127.0.0.1
**inside the container only** and are reached through the API, which checks login and section access
first. Do not expose any port other than 4000 and 4001.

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
6. For the first deploy, also add `EMAIL_TRACKER_ENABLED=false` and `DISTRIBUTOR_ENABLED=false`, so
   the engines don't start with empty data folders. Step 5 copies their data in, then turns them on.

## 4. Create the `web` service

1. **+ Service → App**, same repo and branch.
2. Build: **Dockerfile**, path `apps/web/Dockerfile`.
   Build argument: `NEXT_PUBLIC_API_URL=API` (the real `API` address).
3. **Domains**: `WEB` → port 3000. No environment or volume needed.

## 5. Move the data from Jay's PC

Do this at go-live, in one sitting (about 20 minutes) — the data keeps changing until then.

**a. Jay: stop the app and pack the data.** Close the terminal running `npm run dev` (or press
Ctrl+C in it), then in `D:\Zoho`:
```
node scripts/export-data-for-server.mjs
```
It refuses to run while the app is still running, and creates `D:\Zoho\migration\` (~80 MB):

| File | What it is |
|---|---|
| `niveshaay-db.sql.gz` | main database: users, communications, clients, AI budget |
| `email-tracker-data.tar.gz` | Email tracker: mailbox sign-in, sorter progress, email history |
| `distributor-data.tar.gz` | Distributor: its database (consistent copy) and uploaded/exported files |
| `SHA256SUMS.txt` | checksums, to confirm nothing changed in transit |

These contain client data — move them straight to the server (WinSCP or `scp`), never by email or chat.

**b. Arjun: upload to the server**, e.g. into `/root/migration/`, then check nothing was damaged:
```
cd /root/migration && sha256sum -c SHA256SUMS.txt
```

**c. Arjun: load the main database** into the `db` service (before the API's first start, or with it
stopped). Find the containers with `docker ps` — names start with `<project>_db` / `<project>_api`:
```
gunzip -c niveshaay-db.sql.gz | docker exec -i <db container> psql -U postgres -d <database name> -v ON_ERROR_STOP=1
```

**d. Arjun: deploy `api`** (with the two engines still disabled — step 3.6), then copy their data in:
```
API=<api container>
docker cp email-tracker-data.tar.gz $API:/tmp/ && docker cp distributor-data.tar.gz $API:/tmp/
docker exec $API sh -c "mkdir -p /data/email-tracker /data/distributor \
  && tar -xzf /tmp/email-tracker-data.tar.gz -C /data/email-tracker \
  && tar -xzf /tmp/distributor-data.tar.gz -C /data/distributor \
  && rm /tmp/*-data.tar.gz && ls /data/email-tracker /data/distributor"
```
You should see `signin_cache.bin` and `tracker` under email-tracker, and `distributor.db` and `storage`
under distributor.

**e. Arjun: turn the engines on.** In the `api` service's Environment, remove
`EMAIL_TRACKER_ENABLED=false` and `DISTRIBUTOR_ENABLED=false`, and redeploy. Then deploy `web`.

**f. Once step 6 checks out:** delete `/root/migration/` on the server and `D:\Zoho\migration\` on
Jay's PC.

## 6. Check it

1. Open `WEB` → sign in with Jay's email; the code arrives by email and WhatsApp.
2. Home page shows **Communication**, **Email tracker** and **Distributor**; open each.
3. `api` service logs show `[email-tracker] … Inbox sorter started` and
   `[distributor-api] … Uvicorn running on http://127.0.0.1:8100`.
4. Sign in from a second account that only has one section: the others must not appear and their
   addresses must return "no access".

## 7. After go-live — important

- **Stop the copy on Jay's PC for good** (don't run `npm run dev` there against live data). Two copies
  would sort every email twice and double the Claude cost.
- If the mailbox sign-in ever expires (logs say `Not signed in`), open the `api` service console and run:
  `cd /app/services/email-tracker && DATA_DIR=/data/email-tracker /opt/email-tracker/bin/python sorter.py --login`
  and sign in as research.smallcase@.

## Known limits on the server

- **Zoho template sync** drives a logged-in browser on Jay's PC; it's switched off on the server
  (`TEMPLATE_SYNC_INTERVAL_MINUTES=0`). The manual template button still works where a browser exists.
- **Distributor public links** (unsubscribe links in its campaign emails, attachment links for
  WhatsApp) aren't served yet; a signed public route will be added. No campaigns are enrolled today.
- The Distributor keeps its own SQLite database on the `/data` volume; moving it into Postgres is an
  optional later step.
