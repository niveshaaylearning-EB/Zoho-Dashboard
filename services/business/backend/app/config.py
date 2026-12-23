"""Settings, from the environment (the hub API passes them; BUSINESS_ENV_<NAME> there arrives here as
<NAME>). Locally an optional backend/.env is read too; it never overrides what the environment says."""
import os
import re
from pathlib import Path

try:
    from dotenv import load_dotenv

    load_dotenv(Path(__file__).resolve().parents[1] / ".env", override=False)
except ImportError:  # python-dotenv is optional
    pass


def _int(name: str, default: int) -> int:
    try:
        return int(os.getenv(name, "") or default)
    except ValueError:
        return default


def _float(name: str, default: float) -> float:
    try:
        return float(os.getenv(name, "") or default)
    except ValueError:
        return default


class Settings:
    # The hub API's shared secret: every request it forwards carries it (X-Internal-Secret).
    trusted_proxy_secret = os.getenv("TRUSTED_PROXY_SECRET", "")
    database_url = os.getenv("DATABASE_URL", "")
    database_ca_file = os.getenv("DATABASE_CA_FILE", "")
    # The schema the Equity Business Dashboard (the standalone Analyser app) keeps its tables in.
    schema = os.getenv("ANALYSER_SCHEMA", "nia_analyser")
    # The database server is shared (80 connections in all), so the pool stays small.
    pool_size = max(1, _int("DATABASE_POOL_SIZE", 3))
    # Create the schema and tables if missing. Off in production: the tables already exist and belong
    # to the Analyser app; this is for a fresh local database.
    init_schema = os.getenv("ANALYSER_INIT_SCHEMA", "") == "1"

    # Uploads: the most rows a dataset may have, and the most bytes (sent and after decompression).
    max_rows = _int("ANALYSER_MAX_ROWS", 500_000)
    max_upload_bytes = _int("ANALYSER_MAX_UPLOAD_BYTES", 1_500_000_000)
    keep_uploads = 2  # uploads whose full dataset copy is kept (as in the Analyser app)

    # Dashboard assistant (admin-only). No key = off; nothing paid is ever called without one.
    anthropic_api_key = os.getenv("ANTHROPIC_API_KEY", "")
    assistant_model = os.getenv("ASSISTANT_MODEL", "claude-haiku-5-5")
    assistant_monthly_cap_usd = _float("ASSISTANT_MONTHLY_CAP_USD", 15.0)


settings = Settings()

if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]{0,62}", settings.schema):
    raise RuntimeError("ANALYSER_SCHEMA must be a plain schema name")

UPLOAD_ROLES = ("admin", "operations", "editor")
