"""Give every membership its own seed for the data devices store of that organization.

Revision ID: 151
Revises: 150
Create Date: 2026-12-29

An organization admin replaces this seed to clear a member's devices for that organization only.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "151"
down_revision: str | None = "150"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_TABLE = "login_organization_members"
# Two random UUIDs carry 244 random bits and need no extension.
_RANDOM_SEED = sa.text("uuid_send(gen_random_uuid()) || uuid_send(gen_random_uuid())")


def upgrade() -> None:
    op.add_column(
        _TABLE,
        sa.Column(
            "cache_key_seed",
            sa.LargeBinary(length=32),
            server_default=_RANDOM_SEED,
            nullable=False,
        ),
    )
    op.add_column(
        _TABLE,
        sa.Column("cache_key_version", sa.Integer(), server_default="0", nullable=False),
    )


def downgrade() -> None:
    op.drop_column(_TABLE, "cache_key_version")
    op.drop_column(_TABLE, "cache_key_seed")
