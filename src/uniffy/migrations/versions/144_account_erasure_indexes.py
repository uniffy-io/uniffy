"""Index the columns an account erasure looks a person up by.

Revision ID: 144
Revises: 143
Create Date: 2026-12-20

Erasure deletes notifications the person caused, clears their calendar settings and address
rows, and redacts audit events filed on their behalf. Without these indexes each of those reads
the whole table once per erased account. The person columns are mostly empty, so the indexes are
partial and stay small. Plain tables build ``CONCURRENTLY``. The audit log is partitioned, which
refuses a concurrent build on the parent, so each partition builds concurrently and is attached.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "144"
down_revision: str | None = "143"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_INDEXES = {
    "ix_notifications_actor_id": "notifications (actor_id) WHERE actor_id IS NOT NULL",
    "ix_notification_email_deliveries_actor_id": (
        "notification_email_deliveries (actor_id) WHERE actor_id IS NOT NULL"
    ),
    "ix_calendar_event_participants_email_lower": "calendar_event_participants (lower(email))",
    "ix_calendar_member_settings_user_id": "calendar_member_settings (user_id)",
}
_AUDIT_TABLE = "audit_events"
_AUDIT_INDEX = "ix_audit_on_behalf_created"
_AUDIT_COLUMNS = "(on_behalf_of_user_id, created_at DESC) WHERE on_behalf_of_user_id IS NOT NULL"
_INVALID = sa.text("SELECT NOT indisvalid FROM pg_index WHERE indexrelid = to_regclass(:name)")
_PARTITIONS = sa.text(
    "SELECT child.relname FROM pg_inherits "
    "JOIN pg_class child ON child.oid = pg_inherits.inhrelid "
    "JOIN pg_class parent ON parent.oid = pg_inherits.inhparent "
    "WHERE parent.relname = :table ORDER BY child.relname"
)
_ATTACHED = sa.text(
    "SELECT 1 FROM pg_inherits WHERE inhrelid = to_regclass(:child) "
    "AND inhparent = to_regclass(:parent)"
)


def _partition_index(partition: str) -> str:
    # Index names are capped at 63 bytes; partitions are named audit_events_<yyyy>_<mm>.
    return f"{partition}_on_behalf_idx"[:63]


def _build_concurrently(bind: sa.Connection, name: str, definition: str) -> None:
    # An interrupted concurrent build leaves an INVALID index that IF NOT EXISTS keeps.
    if bind.scalar(_INVALID, {"name": name}):
        op.execute(f"DROP INDEX CONCURRENTLY IF EXISTS {name}")
    op.execute(f"CREATE INDEX CONCURRENTLY IF NOT EXISTS {name} ON {definition}")


def upgrade() -> None:
    with op.get_context().autocommit_block():
        bind = op.get_bind()
        for name, definition in _INDEXES.items():
            _build_concurrently(bind, name, definition)

        op.execute(
            f"CREATE INDEX IF NOT EXISTS {_AUDIT_INDEX} ON ONLY {_AUDIT_TABLE} {_AUDIT_COLUMNS}"
        )
        for partition in bind.execute(_PARTITIONS, {"table": _AUDIT_TABLE}).scalars().all():
            child = _partition_index(partition)
            _build_concurrently(bind, child, f"{partition} {_AUDIT_COLUMNS}")
            if not bind.scalar(_ATTACHED, {"child": child, "parent": _AUDIT_INDEX}):
                op.execute(f"ALTER INDEX {_AUDIT_INDEX} ATTACH PARTITION {child}")


def downgrade() -> None:
    with op.get_context().autocommit_block():
        # Dropping the parent drops every attached partition index with it.
        op.execute(f"DROP INDEX IF EXISTS {_AUDIT_INDEX}")
        for name in _INDEXES:
            op.execute(f"DROP INDEX CONCURRENTLY IF EXISTS {name}")
