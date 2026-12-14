"""Index each member's trash by deletion time, for files and folders.

Revision ID: 137
Revises: 136
Create Date: 2026-12-14

The trash pages by ``deleted_at`` with ``id`` as the tie-break, so a trashed row without a deletion
time takes its last update time first. The indexes are partial on trashed rows and built
``CONCURRENTLY`` so populated tables keep taking writes.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "137"
down_revision: str | None = "136"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_TRASHED = "WHERE is_deleted = true"
_INDEXES = {
    "ix_files_files_trash": (
        "files_files",
        f"(organization_id, owner_id, deleted_at, id) {_TRASHED}",
    ),
    "ix_files_folders_trash": (
        "files_folders",
        f"(organization_id, owner_id, deleted_at, id) {_TRASHED}",
    ),
}
_INVALID = sa.text("SELECT NOT indisvalid FROM pg_index WHERE indexrelid = to_regclass(:name)")


def upgrade() -> None:
    for table in ("files_files", "files_folders"):
        op.execute(
            f"UPDATE {table} SET deleted_at = updated_at "
            "WHERE is_deleted = true AND deleted_at IS NULL"
        )
    with op.get_context().autocommit_block():
        bind = op.get_bind()
        for name, (table, definition) in _INDEXES.items():
            # An interrupted concurrent build leaves an INVALID index that IF NOT EXISTS keeps.
            if bind.scalar(_INVALID, {"name": name}):
                op.execute(f"DROP INDEX CONCURRENTLY IF EXISTS {name}")
            op.execute(f"CREATE INDEX CONCURRENTLY IF NOT EXISTS {name} ON {table} {definition}")


def downgrade() -> None:
    with op.get_context().autocommit_block():
        for name in reversed(_INDEXES):
            op.execute(f"DROP INDEX CONCURRENTLY IF EXISTS {name}")
