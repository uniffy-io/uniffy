"""Add account deletion requests, the erased marker on users and the organization purge marker."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "143"
down_revision: str | None = "142"
branch_labels: str | None = None
depends_on: str | None = None

_TABLE = "login_account_deletions"
_USERS = "login_users"
_ERASED_AT = "erased_at"
_ORGANIZATIONS = "login_organizations"
_PURGE_STARTED_AT = "purge_started_at"
_STATUS_VALUES = ("PENDING", "CANCELLED", "ERASING", "COMPLETED")
_ORIGIN_VALUES = ("SELF", "OPERATOR")
_OPEN_STATUSES = "status IN ('PENDING', 'ERASING')"
_USER_INDEX = "ix_login_account_deletions_user_id"
_OPEN_USER_INDEX = "uq_login_account_deletions_open_user"
_DUE_INDEX = "ix_login_account_deletions_due"

_status_enum = postgresql.ENUM(*_STATUS_VALUES, name="accountdeletionstatus", create_type=False)
_origin_enum = postgresql.ENUM(*_ORIGIN_VALUES, name="accountdeletionorigin", create_type=False)


def upgrade() -> None:
    bind = op.get_bind()
    postgresql.ENUM(*_STATUS_VALUES, name="accountdeletionstatus").create(bind, checkfirst=True)
    postgresql.ENUM(*_ORIGIN_VALUES, name="accountdeletionorigin").create(bind, checkfirst=True)

    op.add_column(_USERS, sa.Column(_ERASED_AT, sa.DateTime(timezone=True), nullable=True))
    op.add_column(
        _ORGANIZATIONS, sa.Column(_PURGE_STARTED_AT, sa.DateTime(timezone=True), nullable=True)
    )

    op.create_table(
        _TABLE,
        sa.Column("id", sa.Uuid(), primary_key=True, nullable=False),
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("login_users.id"), nullable=False),
        sa.Column("status", _status_enum, nullable=False, server_default="PENDING"),
        sa.Column("origin", _origin_enum, nullable=False, server_default="SELF"),
        sa.Column(
            "requested_by_user_id", sa.Uuid(), sa.ForeignKey("login_users.id"), nullable=False
        ),
        sa.Column("reason", sa.Text(), nullable=True),
        sa.Column("was_active", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column(
            "delete_authored_content", sa.Boolean(), nullable=False, server_default=sa.false()
        ),
        sa.Column(
            "deleted_organization_ids",
            postgresql.JSONB(),
            nullable=False,
            server_default=sa.text("'[]'::jsonb"),
        ),
        sa.Column("requested_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("scheduled_for", sa.DateTime(timezone=True), nullable=False),
        sa.Column("reminder_sent_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("cancelled_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("cancelled_by_user_id", sa.Uuid(), sa.ForeignKey("login_users.id"), nullable=True),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("completed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "progress", postgresql.JSONB(), nullable=False, server_default=sa.text("'{}'::jsonb")
        ),
        sa.Column("attempts", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("last_error", sa.Text(), nullable=True),
    )
    op.create_index(_USER_INDEX, _TABLE, ["user_id"])
    op.create_index(
        _OPEN_USER_INDEX,
        _TABLE,
        ["user_id"],
        unique=True,
        postgresql_where=sa.text(_OPEN_STATUSES),
    )
    op.create_index(_DUE_INDEX, _TABLE, ["scheduled_for"], postgresql_where=sa.text(_OPEN_STATUSES))


def downgrade() -> None:
    op.drop_index(_DUE_INDEX, table_name=_TABLE)
    op.drop_index(_OPEN_USER_INDEX, table_name=_TABLE)
    op.drop_index(_USER_INDEX, table_name=_TABLE)
    op.drop_table(_TABLE)
    op.drop_column(_ORGANIZATIONS, _PURGE_STARTED_AT)
    op.drop_column(_USERS, _ERASED_AT)
    postgresql.ENUM(name="accountdeletionorigin").drop(op.get_bind(), checkfirst=True)
    postgresql.ENUM(name="accountdeletionstatus").drop(op.get_bind(), checkfirst=True)
