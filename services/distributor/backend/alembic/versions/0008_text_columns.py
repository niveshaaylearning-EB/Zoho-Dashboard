"""Text columns hold any length, as they did in SQLite

Revision ID: 0008
Revises: 0007

SQLite never enforced String(n), so every name, file name, reason and AI sentence was stored whole. On
PostgreSQL character varying(n) rejects (or, with the app's guard, cuts) longer values. Every character
varying column of this engine's tables becomes text.

Safe on a live database: varchar -> text is binary compatible, so PostgreSQL changes only the catalogue
(no table rewrite, no index rebuild); each table is locked only for that moment. SQLite: nothing to do.
"""
from alembic import op
import sqlalchemy as sa

revision = '0008'
down_revision = '0007'
branch_labels = None
depends_on = None


def upgrade() -> None:
    conn = op.get_bind()
    if conn.dialect.name != "postgresql":
        return
    cols: dict[str, list[str]] = {}
    for table, column in conn.execute(sa.text(
            "SELECT table_name, column_name FROM information_schema.columns "
            "WHERE table_schema = current_schema() AND data_type = 'character varying' AND table_name <> 'alembic_version' "
            "ORDER BY table_name, ordinal_position")):
        cols.setdefault(table, []).append(column)
    for table, columns in cols.items():
        q = conn.dialect.identifier_preparer.quote
        conn.execute(sa.text(f"ALTER TABLE {q(table)} " + ", ".join(f"ALTER COLUMN {q(c)} TYPE text" for c in columns)))


def downgrade() -> None:
    pass  # the old lengths would cut stored values; text stays
