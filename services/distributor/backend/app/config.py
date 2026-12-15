import re
from functools import lru_cache
from pathlib import Path

from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

BASE_DIR = Path(__file__).resolve().parent.parent


def default_ca_file(base: Path = BASE_DIR) -> Path:
    """Amazon's public certificate list, used to verify a remote PostgreSQL server: certs/ at the repo root
    (<repo>/services/distributor/backend), else the nearest certs/ above the backend (e.g. the standalone image,
    where the backend is /app). Only a path; whether it exists is checked when a remote server is used."""
    name = Path("certs") / "aws-rds-global-bundle.pem"
    parents = [base, *base.parents]
    if len(parents) > 3 and (parents[3] / name).is_file():
        return parents[3] / name
    return next((p / name for p in parents if (p / name).is_file()), (parents[3] if len(parents) > 3 else base) / name)


DEFAULT_CA_FILE = default_ca_file()


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=BASE_DIR / ".env", env_file_encoding="utf-8", extra="ignore")

    app_name: str = "Niveshaay Distributor Intelligence"
    environment: str = "development"

    # Persistence. PostgreSQL is the production target; SQLite is only for local dev/tests. A plain
    # postgresql:// URL is used with the psycopg 3 driver. Every table and stored file lives there.
    database_url: str = f"sqlite:///{(BASE_DIR / 'niveshaay_dev.db').as_posix()}"
    # PostgreSQL only. DATABASE_SCHEMA: the schema holding all of this engine's tables (created if
    # missing, set as search_path on every connection), so it can share a database with other apps.
    # DATABASE_CA_FILE: certificates used to verify a remote server (verify-full; default: the repo's
    # Amazon RDS list). DATABASE_POOL_SIZE: connections for API requests. DATABASE_JOB_CONNECTIONS: connections
    # shared by the background jobs, which all run at once, as before (a job holds a connection only while it
    # talks to the database, never during a network call, so they need fewer connections than there are jobs).
    # The communication sender and the hourly scheduler have 1 each of their own (db.py): 3 + 3 + 1 + 1 = 8 in
    # all by default, this engine's share of the shared server.
    database_schema: str | None = None
    database_ca_file: Path | None = None
    database_pool_size: int = 3
    database_job_connections: int = 3

    # Background jobs. When USE_CELERY is false, jobs run in an in-process worker thread.
    use_celery: bool = False
    redis_url: str = "redis://localhost:6379/0"

    # Auth
    secret_key: str = "change-me-in-production"
    access_token_minutes: int = 60 * 12
    bootstrap_admin_email: str = "admin@niveshaay.com"
    bootstrap_admin_password: str | None = None
    cors_origins: str = "http://localhost:3000"

    # Google Places API (New)
    google_places_api_key: str | None = None
    places_daily_request_limit: int = 500
    places_cost_per_request_usd: float = 0.035
    places_cache_days: int = 30

    # Search API: "brave" or "google_cse"
    search_provider: str = "brave"
    brave_search_api_key: str | None = None
    google_cse_api_key: str | None = None
    google_cse_cx: str | None = None
    search_daily_request_limit: int = 500
    search_cost_per_request_usd: float = 0.005

    # Claude classification
    anthropic_api_key: str | None = None
    llm_model: str = "claude-opus-5-5"
    llm_effort: str = "low"
    llm_daily_budget_usd: float = 5.0
    llm_input_cost_per_mtok: float = 4.0
    llm_output_cost_per_mtok: float = 20.0

    # Optional email deliverability provider (ZeroBounce-compatible)
    email_verifier_api_key: str | None = None
    email_verifier_daily_limit: int = 200

    # LinkedIn people at a firm, through Apify (HarvestAPI actors, no LinkedIn login used). Paid per run
    # and per result: every run carries a hard per-run cap, and nothing runs once this month's Apify
    # spend (as Apify itself reports it) would pass APIFY_MONTHLY_BUDGET_USD.
    apify_api_token: str | None = None
    apify_monthly_budget_usd: float = 5.0
    apify_people_per_firm: int = 8
    apify_company_search_actor: str = "harvestapi~linkedin-company-search"
    apify_employees_actor: str = "harvestapi~linkedin-company-employees"
    # Claude judges which LinkedIn page is the firm and grades the people found (titles only, never
    # names). Within the shared AI budget; the title rules are used when Claude isn't available.
    linkedin_llm_effort: str = "medium"

    # Optional licensed ARN feed (e.g. a data vendor contract). Never the AMFI website's internal API.
    arn_feed_url: str | None = None
    arn_feed_token: str | None = None

    # Website enrichment crawler: identifies itself honestly and obeys robots.txt.
    crawler_user_agent: str = "NiveshaayDistributorResearchBot/1.0 (+mailto:compliance@niveshaay.com)"
    crawler_min_delay_seconds: float = 5.0
    crawler_max_pages_per_site: int = 6
    crawler_timeout_seconds: float = 15.0

    # Optional Zoho CRM push
    zoho_client_id: str | None = None
    zoho_client_secret: str | None = None
    zoho_refresh_token: str | None = None
    zoho_api_domain: str = "https://www.zohoapis.in"

    # Send Communication: email over SMTP (e.g. Microsoft 365: smtp.office365.com:587, STARTTLS)
    smtp_host: str | None = None
    smtp_port: int = 587
    smtp_user: str | None = None
    smtp_password: str | None = None
    smtp_use_tls: bool = True
    email_from: str | None = None
    email_from_name: str = "Niveshaay"
    email_reply_to: str | None = None
    email_daily_limit: int = 200  # keep low while the sending domain warms up
    # "Email distributor" (one predefined email, edited per send): who it comes from and whom replies reach.
    # Empty = the bootstrap admin's address (BOOTSTRAP_ADMIN_EMAIL) and that user's name.
    direct_email_from: str | None = None
    direct_email_from_name: str | None = None
    # It is sent from that person's own Microsoft 365 mailbox (so it is in their Sent Items), through the
    # company's Microsoft app (the Email tracker's: in the app these come from EMAIL_TRACKER_ENV_*).
    ms_tenant_id: str | None = None
    ms_client_id: str | None = None
    # Exchange Online accepts about 30 messages a minute from one mailbox; stay under it.
    direct_email_per_minute: int = 25
    # Public URL of this API, used for one-click unsubscribe links (leave empty when running locally).
    public_base_url: str | None = None
    # Mandatory regulatory footer appended to every message (SEBI advertisement code).
    comm_footer: str = ("Niveshaay Investment Advisors Pvt. Ltd. Investments in securities market are subject to market risks. "
                        "Read all the related documents carefully before investing.")

    # Send Communication: WhatsApp via DoubleTick (same account/number as the PF performance dashboard).
    # Only approved templates, only to opted-in numbers.
    doubletick_api_key: str | None = None
    doubletick_from: str = "+917859870559"
    doubletick_api_url: str = "https://public.doubletick.io"
    whatsapp_daily_limit: int = 250

    # Login codes (OTP): email via Zoho CPaaS / ZeptoMail send-mail API, WhatsApp via DoubleTick.
    zoho_mail_api_key: str | None = None  # "Zoho-enczapikey ..." (the agent's send-mail token)
    zoho_mail_agent_alias: str | None = None
    # Tried in order; the next is used only when one cannot be reached. cpaas.zoho.in refused connections
    # from this machine (2026-11-02) while api.zeptomail.in accepted the same key, so it goes first.
    zoho_mail_api_urls: str = "https://api.zeptomail.in/v1.1/email,https://cpaas.zoho.in/v1.1/email"
    otp_email_from: str = "noreply@niveshaay.com"
    otp_email_from_name: str = "Niveshaay"
    otp_whatsapp_template: str = "otp_login_pf_dashboard"
    otp_ttl_minutes: int = 5
    # Only this email domain can request an account; requests go to this admin for approval.
    allowed_signup_domain: str = "niveshaay.com"
    access_approver_email: str = "jay.chaudhari@niveshaay.com"
    app_url: str = "http://localhost:3001"
    # Set when this engine runs behind the Niveshaay app (the Distributor section). The app signs
    # users in, checks the section, then forwards each request with this secret and the user's
    # email (X-Internal-Secret / X-User-*). In that mode this engine's own login is switched off
    # entirely: its JWTs are refused, and its OTP / access-request endpoints aren't reachable.
    trusted_proxy_secret: str | None = None

    # Older versions kept uploads, exports and attachments in this folder. They are now stored in the
    # database (services/filestore.py). Files still found here are moved in at startup only when STORAGE_DIR
    # is set in the environment: the one-time move (scripts/copy_sqlite_to_postgres.py does it at cutover).
    storage_dir: Path = BASE_DIR / "storage"

    @field_validator("database_schema")
    @classmethod
    def _plain_schema_name(cls, v: str | None) -> str | None:
        if not v:
            return None
        if not re.fullmatch(r"[a-z_][a-z0-9_]{0,62}", v):
            raise ValueError("DATABASE_SCHEMA must be a plain lowercase name (letters, digits and _)")
        return v

    @property
    def is_sqlite(self) -> bool:
        return self.database_url.startswith("sqlite")

    @property
    def sqlalchemy_url(self) -> str:
        """DATABASE_URL with the driver SQLAlchemy uses: psycopg 3 for PostgreSQL."""
        for prefix in ("postgres://", "postgresql://"):
            if self.database_url.startswith(prefix):
                return "postgresql+psycopg://" + self.database_url[len(prefix):]
        return self.database_url

    @property
    def ca_file(self) -> Path:
        return self.database_ca_file or DEFAULT_CA_FILE


@lru_cache
def get_settings() -> Settings:
    return Settings()


def weak_secret_key(key: str | None) -> bool:
    """True for a SECRET_KEY nobody should run a real deployment with: unset, short, or a placeholder."""
    key = (key or "").strip()
    return len(key) < 32 or any(w in key.lower() for w in ("change-me", "changeme", "replace", "example", "secret-key"))
