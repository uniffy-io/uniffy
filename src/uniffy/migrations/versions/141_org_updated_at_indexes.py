"""Index live tasks and notes by organization and update time.

Revision ID: 141
Revises: 140
Create Date: 2026-12-16

The dashboard reads the most recently updated tasks and counts notes updated per day. Both read
the newest rows of one organization, which without these indexes is a scan of every live row in
it. Both columns already sit in a partial index on each table, so updates that were not HOT stay
that way. The indexes build ``CONCURRENTLY`` so populated tables keep taking writes.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "141"
down_revision: str | None = "140"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_INDEXES = {
    "ix_projects_tasks_org_updated": "projects_tasks (organization_id, updated_at)",
    "ix_notes_notes_org_updated": "notes_notes (organization_id, updated_at)",
}
_INVALID = sa.text("SELECT NOT indisvalid FROM pg_index WHERE indexrelid = to_regclass(:name)")


def upgrade() -> None:
    with op.get_context().autocommit_block():
        bind = op.get_bind()
        for name, definition in _INDEXES.items():
            # An interrupted concurrent build leaves an INVALID index that IF NOT EXISTS keeps.
            if bind.scalar(_INVALID, {"name": name}):
                op.execute(f"DROP INDEX CONCURRENTLY IF EXISTS {name}")
            op.execute(
                f"CREATE INDEX CONCURRENTLY IF NOT EXISTS {name} ON {definition} "
                "WHERE is_deleted = false"
            )


def downgrade() -> None:
    with op.get_context().autocommit_block():
        for name in _INDEXES:
            op.execute(f"DROP INDEX CONCURRENTLY IF EXISTS {name}")
