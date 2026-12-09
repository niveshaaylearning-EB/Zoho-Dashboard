from sqlmodel import create_engine, SQLModel, Session
from sqlalchemy.engine import make_url
from pydantic_settings import BaseSettings
from typing import Generator, Optional
from pathlib import Path
import os

class Settings(BaseSettings):
    DB_NAME: str = ""
    DB_USER: str = ""
    DB_PASS: str = ""
    DB_HOST: str = ""
    DB_DIALECT: str = "postgresql"  # SQLAlchemy requires 'postgresql', not 'postgres'
    DB_SCHEMA: str = "dash_data"

    class Config:
        env_file = ".env"
        extra = "ignore"

settings = Settings()

# Every time the CRM stores is Indian wall-clock time (follow-up slots are typed in IST), so the database
# session runs in IST as well: NOW(), CURRENT_DATE and the DEFAULT NOW() columns then match what the team sees.
CONNECT_ARGS = {"connect_timeout": 10, "options": "-c timezone=Asia/Kolkata"}

# The database server is shared with the hub's other sections and other company apps (80 connections
# in all), so the pool stays small.
POOL_ARGS = {"pool_pre_ping": True, "pool_recycle": 1800,
             "pool_size": int(os.getenv("DATABASE_POOL_SIZE", "4")), "max_overflow": 4}
DEFAULT_CA_FILE = Path(__file__).resolve().parents[3] / "certs" / "aws-rds-global-bundle.pem"


def _connect_args(url: str) -> dict:
    """A database on another machine is reached over TLS, with its certificate checked against
    DATABASE_CA_FILE (default: the repo's certs/aws-rds-global-bundle.pem) so nobody can pose as it."""
    if (make_url(url).host or "localhost") in ("localhost", "127.0.0.1", "::1"):
        return CONNECT_ARGS
    ca = os.getenv("DATABASE_CA_FILE") or str(DEFAULT_CA_FILE)
    if not os.path.exists(ca):
        raise RuntimeError(f"Database certificate list not found at {ca}: set DATABASE_CA_FILE")
    return {**CONNECT_ARGS, "sslmode": "verify-full", "sslrootcert": ca}


# Construct Database URL
# Prioritize explicit DATABASE_URL (common in PaaS like Easypanel)
if os.getenv("DATABASE_URL"):
    DATABASE_URL = os.getenv("DATABASE_URL")
    # Fix for SQLAlchemy if connection string uses 'postgres://' instead of 'postgresql://'
    if DATABASE_URL.startswith("postgres://"):
        DATABASE_URL = DATABASE_URL.replace("postgres://", "postgresql://", 1)

    engine = create_engine(DATABASE_URL, connect_args=_connect_args(DATABASE_URL), **POOL_ARGS)

# Fallback to individual components
elif settings.DB_NAME and settings.DB_USER and settings.DB_PASS and settings.DB_HOST:
    DATABASE_URL = f"{settings.DB_DIALECT}://{settings.DB_USER}:{settings.DB_PASS}@{settings.DB_HOST}/{settings.DB_NAME}"
    engine = create_engine(DATABASE_URL, connect_args=_connect_args(DATABASE_URL), **POOL_ARGS)
else:
    # Create a dummy engine for when env vars are not set (will fail on actual use, but won't crash on import)
    print("WARNING: Database credentials not set. Application will not function properly.")
    engine = None

def get_session() -> Generator[Session, None, None]:
    if engine is None:
        raise RuntimeError("Database not configured. Please set DB_NAME, DB_USER, DB_PASS, and DB_HOST environment variables.")
    with Session(engine) as session:
        yield session
