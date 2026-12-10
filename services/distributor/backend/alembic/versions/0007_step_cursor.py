"""Communication progress by step identity, not by position among the active steps

Revision ID: 0007
Revises: 0006

comm_enrollments.step_cursor (JSON, nullable) records where an enrolment is in its track: the ordering key
[delay_days, position, id] of the last step it went past, and the ids of every step at or before that point
("done": sent, skipped, or switched off when it was passed). The next step is the first active step after the
key that is not done (services/communications.next_step), so switching steps off or on, adding one, or
moving one never moves anyone. NULL = at the start (nothing sent yet in this sequence or cycle).

Backfill: step_index (steps passed, counted among the active steps) is translated against the steps as they
are now, so every enrolment's next step is exactly the one the old code would have sent. step_index stays,
as the count of steps passed (kept up to date, no longer used to pick a step).

Safe on a live PostgreSQL database: a nullable column (no table rewrite, a brief lock), and the backfill
updates only comm_enrollments rows with step_index > 0 (a small table) in this same transaction.
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = '0007'
down_revision = '0006'
branch_labels = None
depends_on = None

JSONType = sa.JSON().with_variant(postgresql.JSONB(), "postgresql")


def _key(step) -> tuple:
    sid, delay, position, _active = step
    return (delay, position, sid)


def cursor_for(steps: list[tuple], step_index: int) -> dict | None:
    """The cursor equal to `step_index` steps passed. `steps`: (id, delay_days, position, is_active) of the
    track's steps. The old code sent active[step_index] next (active steps ordered by delay_days, position)."""
    if step_index <= 0 or not steps:
        return None
    ordered = sorted(steps, key=_key)
    active = [s for s in ordered if s[3]]
    # Past the last active step (or there is none): past every step, as the old code then had nothing to send.
    last = ordered[-1] if step_index >= len(active) else active[step_index - 1]
    k = _key(last)
    return {"key": list(k), "done": sorted(s[0] for s in ordered if _key(s) <= k)}


def upgrade() -> None:
    with op.batch_alter_table('comm_enrollments') as b:
        b.add_column(sa.Column('step_cursor', JSONType, nullable=True))

    conn = op.get_bind()
    steps: dict[int, list[tuple]] = {}
    for sid, track_id, delay, position, active in conn.execute(sa.text(
            "SELECT id, track_id, delay_days, position, is_active FROM comm_steps")):
        steps.setdefault(track_id, []).append((sid, delay, position, bool(active)))
    rows = conn.execute(sa.text("SELECT id, track_id, step_index FROM comm_enrollments WHERE step_index > 0")).all()
    table = sa.table('comm_enrollments', sa.column('id', sa.Integer), sa.column('step_cursor', JSONType))
    updates = [{"eid": eid, "cursor": c} for eid, track_id, idx in rows
               if (c := cursor_for(steps.get(track_id, []), idx)) is not None]
    if updates:
        conn.execute(table.update().where(table.c.id == sa.bindparam("eid")).values(step_cursor=sa.bindparam("cursor")),
                     updates)


def downgrade() -> None:
    with op.batch_alter_table('comm_enrollments') as b:
        b.drop_column('step_cursor')
