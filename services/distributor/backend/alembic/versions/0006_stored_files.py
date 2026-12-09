"""Files kept in the database: communication attachments, archived AMFI uploads, exports and reports

Revision ID: 0006
Revises: 0005

Schema only. Files that older versions wrote to STORAGE_DIR are moved in by the app at startup
(services/filestore.import_storage_dir), or by scripts/copy_sqlite_to_postgres.py when moving databases.
"""
from alembic import op
import sqlalchemy as sa

revision = '0006'
down_revision = '0005'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        'stored_files',
        sa.Column('id', sa.Integer(), nullable=False),
        sa.Column('key', sa.String(length=500), nullable=False),
        sa.Column('name', sa.String(length=300), nullable=False),
        sa.Column('content_type', sa.String(length=150), nullable=False),
        sa.Column('size', sa.Integer(), nullable=False),
        sa.Column('content', sa.LargeBinary(), nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('key'),
    )


def downgrade() -> None:
    op.drop_table('stored_files')
