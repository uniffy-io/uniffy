"""Record the day each task's due date reminder went out, and index open tasks by due date.

Revision ID: 140
Revises: 139
Create Date: 2026-12-16

The minute reminder job claims a task by moving ``reminded_on`` to today, in the transaction
that stages the notification, so a task reminds once per day whether or not any assignee ends
up with an inbox row. Tasks the earlier job already reminded today (UTC) are recorded as
reminded, so the upgrade does not send those reminders a second time. The partial index lets
the job read only open tasks that carry a due date. It builds ``CONCURRENTLY`` so populated
task tables keep taking writes.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "140"
down_revision: str | None = "139"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_INDEX = "ix_projects_tasks_open_due_date"
_INDEX_DEFINITION = (
    "(due_date, id) WHERE completed_at IS NULL AND is_deleted = false AND due_date IS NOT NULL"
)
# Reminder notifications carry the task URN as their source; the day boundary is UTC midnight.
_BACKFILL = """
INSERT INTO projects_task_reminders (task_id, organization_id, reminded_on)
SELECT DISTINCT t.id, t.organization_id, (now() AT TIME ZONE 'UTC')::date
FROM notifications n
JOIN projects_tasks t ON n.source_urn = 'urn:uniffy:content:TASK:' || t.id::text
WHERE n.notification_type IN ('TASK_OVERDUE', 'TASK_DUE_SOON')
  AND n.created_at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
"""
_INVALID = sa.text("SELECT NOT indisvalid FROM pg_index WHERE indexrelid = to_regclass(:name)")


def upgrade() -> None:
    op.create_table(
        "projects_task_reminders",
        sa.Column("task_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("organization_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("reminded_on", sa.Date(), nullable=False),
        sa.ForeignKeyConstraint(["task_id"], ["projects_tasks.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["organization_id"], ["login_organizations.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("task_id"),
    )
    op.execute(_BACKFILL)
    with op.get_context().autocommit_block():
        bind = op.get_bind()
        # An interrupted concurrent build leaves an INVALID index that IF NOT EXISTS keeps.
        if bind.scalar(_INVALID, {"name": _INDEX}):
            op.execute(f"DROP INDEX CONCURRENTLY IF EXISTS {_INDEX}")
        op.execute(
            f"CREATE INDEX CONCURRENTLY IF NOT EXISTS {_INDEX} ON projects_tasks {_INDEX_DEFINITION}"
        )


def downgrade() -> None:
    with op.get_context().autocommit_block():
        op.execute(f"DROP INDEX CONCURRENTLY IF EXISTS {_INDEX}")
    op.drop_table("projects_task_reminders")
