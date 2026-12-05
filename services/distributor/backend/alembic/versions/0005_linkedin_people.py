"""LinkedIn people at a firm (via Apify): the firm's LinkedIn page, and a profile link per person

Revision ID: 0005
Revises: 0004
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = '0005'
down_revision = '0004'
branch_labels = None
depends_on = None

JSONType = sa.JSON().with_variant(postgresql.JSONB(), "postgresql")


def upgrade() -> None:
    with op.batch_alter_table('organizations') as b:
        b.add_column(sa.Column('linkedin_url', sa.String(length=500), nullable=True))
        b.add_column(sa.Column('linkedin_company_id', sa.String(length=40), nullable=True))
        b.add_column(sa.Column('linkedin_status', sa.String(length=20), nullable=True))
        b.add_column(sa.Column('linkedin_candidates', JSONType, nullable=True))
        b.add_column(sa.Column('linkedin_checked_at', sa.DateTime(timezone=True), nullable=True))
        b.add_column(sa.Column('linkedin_people_at', sa.DateTime(timezone=True), nullable=True))
    op.create_index(op.f('ix_organizations_linkedin_status'), 'organizations', ['linkedin_status'], unique=False)
    op.create_index(op.f('ix_organizations_linkedin_people_at'), 'organizations', ['linkedin_people_at'], unique=False)
    with op.batch_alter_table('business_contacts') as b:
        b.add_column(sa.Column('profile_url', sa.String(length=500), nullable=True))
        b.add_column(sa.Column('role_group', sa.String(length=20), nullable=True))
        b.add_column(sa.Column('role_priority', sa.Integer(), nullable=True))
        b.add_column(sa.Column('role_note', sa.String(length=300), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table('business_contacts') as b:
        for c in ('role_note', 'role_priority', 'role_group', 'profile_url'):
            b.drop_column(c)
    op.drop_index(op.f('ix_organizations_linkedin_people_at'), table_name='organizations')
    op.drop_index(op.f('ix_organizations_linkedin_status'), table_name='organizations')
    with op.batch_alter_table('organizations') as b:
        for c in ('linkedin_people_at', 'linkedin_checked_at', 'linkedin_candidates', 'linkedin_status',
                  'linkedin_company_id', 'linkedin_url'):
            b.drop_column(c)
