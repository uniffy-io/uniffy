"""Track when a file's processing state last changed, apart from its update time.

Revision ID: 139
Revises: 138
Create Date: 2026-12-14

Thumbnail, extraction, transcode and playback status writes move ``processing_changed_at``
instead of ``updated_at``, so a file's modified time and its place in update-time listings stay
put while it is processed. The recovery sweep finds stalled processing by this column. A constant
default adds it without rewriting the table; rows still waiting on processing take their last
update time so the sweep's staleness windows hold across the upgrade.

Status writes only become heap-only updates when no index reads a column they change, so the new
column stays unindexed and the thumbnail, transcode and playback status indexes go. No query
uses them: the sweep combines all four statuses and scans the table, and other readers reach a
file by its id. The drops run ``CONCURRENTLY`` so populated tables keep taking writes.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "139"
down_revision: str | None = "138"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_UNFINISHED = "IN ('PENDING', 'PROCESSING')"
_STATUS_INDEXES = {
    "ix_files_files_thumbnail_status": f"(thumbnail_status) WHERE thumbnail_status {_UNFINISHED}",
    "ix_files_files_transcode_status": f"(transcode_status) WHERE transcode_status {_UNFINISHED}",
    "ix_files_files_playback_status": "(playback_status)",
}
_INVALID = sa.text("SELECT NOT indisvalid FROM pg_index WHERE indexrelid = to_regclass(:name)")


def upgrade() -> None:
    op.add_column(
        "files_files",
        sa.Column(
            "processing_changed_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("now()"),
        ),
    )
    op.execute(
        "UPDATE files_files SET processing_changed_at = updated_at "
        f"WHERE thumbnail_status {_UNFINISHED} OR extraction_status {_UNFINISHED} "
        f"OR transcode_status {_UNFINISHED} OR playback_status {_UNFINISHED}"
    )
    with op.get_context().autocommit_block():
        for name in _STATUS_INDEXES:
            op.execute(f"DROP INDEX CONCURRENTLY IF EXISTS {name}")


def downgrade() -> None:
    with op.get_context().autocommit_block():
        bind = op.get_bind()
        for name, definition in _STATUS_INDEXES.items():
            # An interrupted concurrent build leaves an INVALID index that IF NOT EXISTS keeps.
            if bind.scalar(_INVALID, {"name": name}):
                op.execute(f"DROP INDEX CONCURRENTLY IF EXISTS {name}")
            op.execute(f"CREATE INDEX CONCURRENTLY IF NOT EXISTS {name} ON files_files {definition}")
    op.drop_column("files_files", "processing_changed_at")
