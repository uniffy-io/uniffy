"""Add legal holds, the sealed completion address and the ended plan marker to account deletions."""

import sqlalchemy as sa
from alembic import op

revision: str = "145"
down_revision: str | None = "144"
branch_labels: str | None = None
depends_on: str | None = None

_TABLE = "login_account_deletions"
_HELD_AT = "held_at"
_HELD_BY = "held_by_user_id"
_HOLD_REASON = "hold_reason"
_COMPLETION_ADDRESS = "completion_address_encrypted"
_ENDED_PAID_PLAN = "ended_paid_plan"


def upgrade() -> None:
    op.add_column(_TABLE, sa.Column(_HELD_AT, sa.DateTime(timezone=True), nullable=True))
    op.add_column(
        _TABLE, sa.Column(_HELD_BY, sa.Uuid(), sa.ForeignKey("login_users.id"), nullable=True)
    )
    op.add_column(_TABLE, sa.Column(_HOLD_REASON, sa.Text(), nullable=True))
    op.add_column(_TABLE, sa.Column(_COMPLETION_ADDRESS, sa.Text(), nullable=True))
    op.add_column(
        _TABLE, sa.Column(_ENDED_PAID_PLAN, sa.Boolean(), nullable=False, server_default=sa.false())
    )


def downgrade() -> None:
    for column in (_ENDED_PAID_PLAN, _COMPLETION_ADDRESS, _HOLD_REASON, _HELD_BY, _HELD_AT):
        op.drop_column(_TABLE, column)
