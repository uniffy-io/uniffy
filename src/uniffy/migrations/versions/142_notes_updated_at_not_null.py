"""Make ``notes_notes.updated_at`` NOT NULL.

Revision ID: 142
Revises: 141
Create Date: 2026-12-17

Recency lists page by ``(updated_at, id)`` and the trash falls back to ``updated_at``; a NULL there
would drop out of every keyset comparison. Every write path already sets it, so the backfill only
covers rows written before that held.
"""

from collections.abc import Sequence

from alembic import op

revision: str = "142"
down_revision: str | None = "141"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute("UPDATE notes_notes SET updated_at = created_at WHERE updated_at IS NULL")
    op.alter_column("notes_notes", "updated_at", nullable=False)


def downgrade() -> None:
    op.alter_column("notes_notes", "updated_at", nullable=True)
