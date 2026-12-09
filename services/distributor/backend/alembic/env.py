from logging.config import fileConfig

from alembic import context
from sqlalchemy import pool

from app import models  # noqa: F401 — registers tables on Base.metadata
from app.config import get_settings
from app.db import Base, ensure_schema, make_engine

config = context.config
if config.config_file_name and not config.attributes.get("skip_logging"):
    fileConfig(config.config_file_name, disable_existing_loggers=False)
if not config.get_main_option("sqlalchemy.url"):
    # ConfigParser interpolation: a literal % in the URL (e.g. an encoded password) must be doubled.
    config.set_main_option("sqlalchemy.url", get_settings().sqlalchemy_url.replace("%", "%%"))
target_metadata = Base.metadata


def run_migrations_offline() -> None:
    context.configure(url=config.get_main_option("sqlalchemy.url"), target_metadata=target_metadata,
                      literal_binds=True, render_as_batch=True)
    with context.begin_transaction():
        context.run_migrations()


def run_migrations_online() -> None:
    # Same connection settings as the app (schema search path, UTC, verified TLS), without pooling.
    connectable = make_engine(url=config.get_main_option("sqlalchemy.url"), poolclass=pool.NullPool)
    with connectable.connect() as connection:
        schema = get_settings().database_schema if connection.dialect.name == "postgresql" else None
        ensure_schema(connection, schema)
        connection.commit()
        # alembic_version lives in the engine's own schema too.
        context.configure(connection=connection, target_metadata=target_metadata,
                          render_as_batch=connection.dialect.name == "sqlite", version_table_schema=schema)
        with context.begin_transaction():
            context.run_migrations()


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
