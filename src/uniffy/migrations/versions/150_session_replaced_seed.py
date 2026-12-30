"""Remember which storage seed a session replaced when it signed the other sessions out.

Revision ID: 150
Revises: 149
Create Date: 2026-12-29

"Sign out all others" replaces the storage seed, and the device that asked keeps its own data. With
the replaced seed on its session it recognizes that change even when the answer got lost.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "150"
down_revision: str | None = "149"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_TABLE = "login_user_sessions"
_COLUMN = "replaced_cache_key_seed"


def upgrade() -> None:
    op.add_column(_TABLE, sa.Column(_COLUMN, sa.LargeBinary(length=32), nullable=True))


def downgrade() -> None:
    op.drop_column(_TABLE, _COLUMN)
