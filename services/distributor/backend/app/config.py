from functools import lru_cache
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

BASE_DIR = Path(__file__).resolve().parent.parent


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=BASE_DIR / ".env", env_file_encoding="utf-8", extra="ignore")

    app_name: str = "Niveshaay Distributor Intelligence"
    environment: str = "development"

    # Persistence. PostgreSQL is the production target; SQLite is only for local dev/tests.
    database_url: str = f"sqlite:///{(BASE_DIR / 'niveshaay_dev.db').as_posix()}"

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

    storage_dir: Path = BASE_DIR / "storage"

    @property
    def is_sqlite(self) -> bool:
        return self.database_url.startswith("sqlite")

    @property
    def export_dir(self) -> Path:
        p = self.storage_dir / "exports"
        p.mkdir(parents=True, exist_ok=True)
        return p

    @property
    def upload_dir(self) -> Path:
        p = self.storage_dir / "uploads"
        p.mkdir(parents=True, exist_ok=True)
        return p


@lru_cache
def get_settings() -> Settings:
    return Settings()
