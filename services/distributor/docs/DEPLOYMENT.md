# Deployment

## Docker Compose (recommended)

Requires Docker 24+ on a Linux VM. 2 vCPU / 4 GB RAM is plenty for 5,000 prospects.

```bash
cp .env.example .env        # set SECRET_KEY, POSTGRES_PASSWORD, BOOTSTRAP_ADMIN_PASSWORD, API keys
docker compose up -d --build
docker compose logs -f api  # migrations run on start; default metros + admin user are seeded
```

| Service | Role |
|---|---|
| `db` | PostgreSQL 16, data in volume `pgdata` |
| `redis` | Celery broker / result backend (SQLite development setups only: Celery is refused with PostgreSQL, see below) |
| `api` | FastAPI on :8000. Runs `alembic upgrade head` on startup |
| `worker` | Celery worker that executes discovery/enrichment/verification jobs |
| `beat` | Celery beat: daily ARN expiry recheck (02:00 IST), daily Places-cache purge (03:00), weekly retention (Sun 04:00) |
| `web` | Next.js on :3000. Proxies `/api/*` to `api` |

Put a TLS-terminating reverse proxy (Caddy, Nginx, or a cloud load balancer) in front of `web:3000`. The API only needs to be reachable from `web`; do not expose port 8000 publicly. Set `CORS_ORIGINS` to the public origin if you ever call the API directly from a browser.

### Secrets

- `SECRET_KEY` signs JWTs. Use 64+ random characters (`python -c "import secrets;print(secrets.token_urlsafe(48))"`).
- Never commit `.env`. On a cloud host, prefer the platform's secret manager and inject the values as environment variables.

### Backups

```bash
docker compose exec db pg_dump -U niveshaay niveshaay | gzip > backup_$(date +%F).sql.gz
```

Back up the `storage` volume too (uploaded AMFI files and generated exports). Exports contain personal data of business contacts, so restrict access and delete old files according to your retention policy.

### Upgrades

```bash
git pull && docker compose up -d --build   # api applies new Alembic migrations on start
```

To create a new migration after model changes, run `cd backend && alembic revision --autogenerate -m "describe change"` against a dev database, then review the generated file.

## Without Docker

- API: `uvicorn app.main:app --host 0.0.0.0 --port 8000 --workers 2`, with `DATABASE_URL=postgresql+psycopg://...`.
- Jobs: leave `USE_CELERY=false` to run jobs in threads inside the API process (all at once). An hourly local scheduler creates the maintenance jobs, a sender thread sends due communications every minute, and jobs interrupted by a restart become **paused** so they can be resumed from their checkpoint. Use a single API worker. With PostgreSQL, `USE_CELERY=true` is refused at start (by the API, a worker and beat): each Celery process would open its own job and sender connections, past this engine's 8-connection share of the database server (3 for requests, 3 shared by the jobs, 1 for the sender, 1 for the scheduler). Celery remains usable only with SQLite, for development.
- Frontend: `npm ci && npm run build && node .next/standalone/server.js`, with `BACKEND_URL` pointing at the API. Copy `.next/static` and `public` beside the standalone server as the Dockerfile does.

## Local development notes

- SQLite is the default database when `DATABASE_URL` is unset. Use it for development only.
- The PostgreSQL DDL produced by the migration is in `docs/schema_postgresql.sql` for review by a DBA.
- CI (`.github/workflows/ci.yml`) runs the backend suite on SQLite and then on PostgreSQL 16, and builds the frontend.
