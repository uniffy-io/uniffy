"""Bind each push subscription to the login session that registered it.

Revision ID: 149
Revises: 148
Create Date: 2026-12-29

Existing rows do not say which session they came from, so they are removed and the browser registers
again. An endpoint names one browser, which is signed in to one account at a time, so it is unique on
its own.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "149"
down_revision: str | None = "148"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_TABLE = "push_subscriptions"
_SESSION_KEY = "fk_push_subscriptions_session_id"
_SESSION_INDEX = "ix_push_subscriptions_session_id"
_ENDPOINT = "uq_push_subscriptions_endpoint"
_USER_ENDPOINT = "uq_push_subscriptions_user_endpoint"


def upgrade() -> None:
    op.execute(sa.delete(sa.table(_TABLE)))
    op.add_column(_TABLE, sa.Column("session_id", sa.Uuid(), nullable=False))
    op.create_foreign_key(
        _SESSION_KEY, _TABLE, "login_user_sessions", ["session_id"], ["id"], ondelete="CASCADE"
    )
    op.create_index(_SESSION_INDEX, _TABLE, ["session_id"])
    op.drop_constraint(_USER_ENDPOINT, _TABLE, type_="unique")
    op.create_unique_constraint(_ENDPOINT, _TABLE, ["endpoint"])


def downgrade() -> None:
    op.drop_constraint(_ENDPOINT, _TABLE, type_="unique")
    op.create_unique_constraint(_USER_ENDPOINT, _TABLE, ["user_id", "endpoint"])
    op.drop_index(_SESSION_INDEX, table_name=_TABLE)
    op.drop_constraint(_SESSION_KEY, _TABLE, type_="foreignkey")
    op.drop_column(_TABLE, "session_id")
