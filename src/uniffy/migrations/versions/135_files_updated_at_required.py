"""Require a file update time: backfill missing ones from the creation time, default to now().

Revision ID: 135
Revises: 134
Create Date: 2026-12-13

The model filled ``updated_at`` only on the Python side, so a bulk insert that left it out
stored NULL, which a listing ordered by update time can neither sort nor page past.
"""

from collections.abc import Sequence
from uuid import UUID

import sqlalchemy as sa
from alembic import op

revision: str = "135"
down_revision: str | None = "134"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


_CHECK = "ck_files_files_updated_at_not_null"
_BATCH = 10_000
# Every id sorts after the nil UUID, so the first window starts past it.
_BEFORE_FIRST_ID = UUID(int=0)
_WINDOW_END = sa.text(
    "SELECT id FROM ("
    "SELECT id FROM files_files WHERE id > :after ORDER BY id LIMIT :batch"
    ") AS window_ids ORDER BY id DESC LIMIT 1"
)
_BACKFILL = sa.text(
    "UPDATE files_files SET updated_at = created_at "
    "WHERE id > :after AND id <= :upto AND updated_at IS NULL"
)
_BACKFILL_REST = "UPDATE files_files SET updated_at = created_at WHERE updated_at IS NULL"


def _backfill(bind: sa.Connection) -> None:
    # One id window per statement: each commits at once, and the table is read in a single pass.
    after = _BEFORE_FIRST_ID
    while (upto := bind.scalar(_WINDOW_END, {"after": after, "batch": _BATCH})) is not None:
        bind.execute(_BACKFILL, {"after": after, "upto": upto})
        after = upto


def upgrade() -> None:
    # Every statement commits on its own. Adding and dropping the CHECK and SET NOT NULL take
    # ACCESS EXCLUSIVE only briefly; VALIDATE scans under SHARE UPDATE EXCLUSIVE, so reads
    # and writes continue, and SET NOT NULL then trusts the validated CHECK instead of scanning.
    with op.get_context().autocommit_block():
        bind = op.get_bind()
        # A CHECK left behind by an interrupted run would make ADD CONSTRAINT fail.
        op.execute(f"ALTER TABLE files_files DROP CONSTRAINT IF EXISTS {_CHECK}")
        _backfill(bind)
        op.execute(
            f"ALTER TABLE files_files ADD CONSTRAINT {_CHECK} "
            "CHECK (updated_at IS NOT NULL) NOT VALID"
        )
        # The CHECK refuses new NULLs, so only rows written since the first pass are left.
        op.execute(_BACKFILL_REST)
        op.execute(f"ALTER TABLE files_files VALIDATE CONSTRAINT {_CHECK}")
        op.execute(
            "ALTER TABLE files_files ALTER COLUMN updated_at SET NOT NULL, "
            "ALTER COLUMN updated_at SET DEFAULT now()"
        )
        op.execute(f"ALTER TABLE files_files DROP CONSTRAINT {_CHECK}")


def downgrade() -> None:
    op.alter_column(
        "files_files",
        "updated_at",
        existing_type=sa.DateTime(timezone=True),
        nullable=True,
        server_default=None,
    )
