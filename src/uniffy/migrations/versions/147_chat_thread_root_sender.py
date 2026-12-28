"""Record who started each chat thread and index threads by person.

Revision ID: 147
Revises: 146
Create Date: 2026-12-27

The threads inbox lists threads a person started, answered or follows. Who started one was only on
the root message, which has no index by sender, so every load read the whole message table. The
sender of a message never changes, so the copy on the thread cannot drift.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "147"
down_revision: str | None = "146"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_TABLE = "chat_threads"
_COLUMN = "root_sender_id"
_INDEXES = {
    "ix_chat_threads_root_sender_id": "chat_threads (root_sender_id)",
    "ix_chat_thread_participants_subject": "chat_thread_participants (subject_type, subject_id)",
}
_INVALID = sa.text("SELECT NOT indisvalid FROM pg_index WHERE indexrelid = to_regclass(:name)")


def upgrade() -> None:
    # The index build commits what comes before it, so a stopped upgrade runs all of this again.
    op.add_column(_TABLE, sa.Column(_COLUMN, sa.Uuid(), nullable=True), if_not_exists=True)
    op.execute(
        "UPDATE chat_threads SET root_sender_id = chat_messages.sender_id "
        "FROM chat_messages WHERE chat_messages.id = chat_threads.root_message_id"
    )
    op.alter_column(_TABLE, _COLUMN, nullable=False)
    with op.get_context().autocommit_block():
        bind = op.get_bind()
        for name, definition in _INDEXES.items():
            # An interrupted concurrent build leaves an INVALID index that IF NOT EXISTS keeps.
            if bind.scalar(_INVALID, {"name": name}):
                op.execute(f"DROP INDEX CONCURRENTLY IF EXISTS {name}")
            op.execute(f"CREATE INDEX CONCURRENTLY IF NOT EXISTS {name} ON {definition}")


def downgrade() -> None:
    with op.get_context().autocommit_block():
        for name in _INDEXES:
            op.execute(f"DROP INDEX CONCURRENTLY IF EXISTS {name}")
    op.drop_column(_TABLE, _COLUMN)
