"""Text sorts and JSON keys behave as they did in SQLite

Revision ID: 0009
Revises: 0008

Before the move to PostgreSQL this engine ran on SQLite, which compares text byte by byte ("BINARY":
'MUMBAI' before 'Mumbai' before 'mumbai') and keeps JSON exactly as written (keys in the order they were
set). PostgreSQL's default collation sorts text by language rules instead (and differently on each server's
operating system), and JSONB re-orders keys. So lists sorted by city, user name, ARN etc. and the JSON
shown in the audit log, export filters and job panels came out differently.

1. Every text column of this engine's tables uses the "C" collation: byte order, the same as SQLite, on
   any server. Equality and uniqueness don't change (both collations are deterministic). Indexes on those
   columns are rebuilt; the tables are not rewritten.
2. Every jsonb column becomes json, which stores the text as written, so new rows keep their key order.
   (Nothing here uses JSONB-only operators, compares, groups or indexes these columns.)

SQLite: nothing to do.
"""
from alembic import op
import sqlalchemy as sa

revision = '0009'
down_revision = '0008'
branch_labels = None
depends_on = None


def _columns(conn, data_type: str) -> dict[str, list[str]]:
    cols: dict[str, list[str]] = {}
    for table, column in conn.execute(sa.text(
            "SELECT table_name, column_name FROM information_schema.columns "
            "WHERE table_schema = current_schema() AND data_type = :t AND table_name <> 'alembic_version' "
            "AND table_name IN (SELECT table_name FROM information_schema.tables "
            "                   WHERE table_schema = current_schema() AND table_type = 'BASE TABLE') "
            "ORDER BY table_name, ordinal_position"), {"t": data_type}):
        cols.setdefault(table, []).append(column)
    return cols


def upgrade() -> None:
    conn = op.get_bind()
    if conn.dialect.name != "postgresql":
        return
    q = conn.dialect.identifier_preparer.quote
    for table, columns in _columns(conn, "text").items():
        conn.execute(sa.text(f"ALTER TABLE {q(table)} " + ", ".join(
            f'ALTER COLUMN {q(c)} TYPE text COLLATE "C"' for c in columns)))
    for table, columns in _columns(conn, "jsonb").items():
        conn.execute(sa.text(f"ALTER TABLE {q(table)} " + ", ".join(
            f"ALTER COLUMN {q(c)} TYPE json USING {q(c)}::text::json" for c in columns)))


def downgrade() -> None:
    conn = op.get_bind()
    if conn.dialect.name != "postgresql":
        return
    q = conn.dialect.identifier_preparer.quote
    for table, columns in _columns(conn, "json").items():
        conn.execute(sa.text(f"ALTER TABLE {q(table)} " + ", ".join(
            f"ALTER COLUMN {q(c)} TYPE jsonb USING {q(c)}::jsonb" for c in columns)))
    for table, columns in _columns(conn, "text").items():
        conn.execute(sa.text(f"ALTER TABLE {q(table)} " + ", ".join(
            f'ALTER COLUMN {q(c)} TYPE text COLLATE "default"' for c in columns)))
