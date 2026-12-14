"""Index every file listing sort, across all folders and within one folder.

Revision ID: 136
Revises: 135
Create Date: 2026-12-13

Each leads with the organization (and the folder for one-folder pages), then the sort value, then
``id``, the tie-break a keyset page seeks past. Trashed files are left out, as listings skip them.
The indexes are built ``CONCURRENTLY`` so a populated ``files_files`` keeps taking writes.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "136"
down_revision: str | None = "135"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_LIVE = "WHERE is_deleted = false"
_INDEXES = {
    "ix_files_files_org_updated_at": f"(organization_id, updated_at, id) {_LIVE}",
    "ix_files_files_org_created_at": f"(organization_id, created_at, id) {_LIVE}",
    "ix_files_files_org_filename": f"(organization_id, lower(filename), id) {_LIVE}",
    "ix_files_files_org_size": f"(organization_id, size_bytes, id) {_LIVE}",
    "ix_files_files_org_folder_updated_at": f"(organization_id, folder_id, updated_at, id) {_LIVE}",
    "ix_files_files_org_folder_created_at": f"(organization_id, folder_id, created_at, id) {_LIVE}",
    "ix_files_files_org_folder_filename": (
        f"(organization_id, folder_id, lower(filename), id) {_LIVE}"
    ),
    "ix_files_files_org_folder_size": f"(organization_id, folder_id, size_bytes, id) {_LIVE}",
}
_INVALID = sa.text("SELECT NOT indisvalid FROM pg_index WHERE indexrelid = to_regclass(:name)")


def upgrade() -> None:
    with op.get_context().autocommit_block():
        bind = op.get_bind()
        for name, definition in _INDEXES.items():
            # An interrupted concurrent build leaves an INVALID index that IF NOT EXISTS keeps.
            if bind.scalar(_INVALID, {"name": name}):
                op.execute(f"DROP INDEX CONCURRENTLY IF EXISTS {name}")
            op.execute(f"CREATE INDEX CONCURRENTLY IF NOT EXISTS {name} ON files_files {definition}")


def downgrade() -> None:
    with op.get_context().autocommit_block():
        for name in reversed(_INDEXES):
            op.execute(f"DROP INDEX CONCURRENTLY IF EXISTS {name}")
