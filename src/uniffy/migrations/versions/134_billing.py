"""Add billing accounts, versioned plan terms, custom prices, received Stripe events and
self-serve organization creations.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "134"
down_revision: str | None = "133"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_UUID = postgresql.UUID(as_uuid=True)

_plan_enum = postgresql.ENUM("FREE", "TEAM", "BUSINESS", name="billingplan", create_type=False)
_status_enum = postgresql.ENUM(
    "NONE",
    "ACTIVE",
    "TRIALING",
    "PAST_DUE",
    "UNPAID",
    "CANCELED",
    "INCOMPLETE",
    "INCOMPLETE_EXPIRED",
    "PAUSED",
    name="billingstatus",
    create_type=False,
)


def _ts(name: str, nullable: bool = True) -> sa.Column:
    return sa.Column(name, sa.DateTime(timezone=True), nullable=nullable)


def upgrade() -> None:
    bind = op.get_bind()
    _plan_enum.create(bind, checkfirst=True)
    _status_enum.create(bind, checkfirst=True)

    op.create_table(
        "billing_plan_terms",
        sa.Column("id", _UUID, primary_key=True, nullable=False),
        sa.Column("plan", _plan_enum, nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("unit_amount", sa.Integer(), nullable=True),
        sa.Column("min_seats", sa.Integer(), nullable=True),
        sa.Column("max_seats", sa.Integer(), nullable=True),
        sa.Column("member_cap", sa.Integer(), nullable=True),
        sa.Column("storage_gib", sa.Integer(), nullable=False),
        sa.Column("storage_per_seat", sa.Boolean(), nullable=False),
        sa.Column("stripe_price_id", sa.String(255), nullable=True, unique=True),
        sa.Column("note", sa.Text(), nullable=False, server_default=""),
        sa.Column(
            "created_by_user_id",
            _UUID,
            sa.ForeignKey("login_users.id", ondelete="SET NULL"),
            nullable=True,
        ),
        _ts("created_at", nullable=False),
        _ts("caps_reapplied_at"),
        sa.Column("caps_sweep_cursor", _UUID, nullable=True),
        _ts("caps_sweep_heartbeat_at"),
        sa.UniqueConstraint("plan", "version", name="uq_billing_plan_terms_version"),
        sa.CheckConstraint("version >= 1", name="ck_billing_plan_terms_version"),
        sa.CheckConstraint("storage_gib >= 0", name="ck_billing_plan_terms_storage"),
        sa.CheckConstraint(
            "(min_seats IS NULL) = (max_seats IS NULL)"
            " AND (min_seats IS NULL OR (min_seats >= 1 AND min_seats <= max_seats))",
            name="ck_billing_plan_terms_seats",
        ),
        sa.CheckConstraint(
            "(member_cap IS NULL) = (min_seats IS NOT NULL)"
            " AND (member_cap IS NULL) = (unit_amount IS NOT NULL)"
            " AND (member_cap IS NULL OR NOT storage_per_seat)",
            name="ck_billing_plan_terms_shape",
        ),
        sa.CheckConstraint(
            "(member_cap IS NULL OR member_cap >= 1) AND (unit_amount IS NULL OR unit_amount > 0)",
            name="ck_billing_plan_terms_amounts",
        ),
    )

    op.create_table(
        "billing_accounts",
        sa.Column("id", _UUID, primary_key=True, nullable=False),
        sa.Column(
            "organization_id",
            _UUID,
            sa.ForeignKey("login_organizations.id", ondelete="CASCADE"),
            nullable=False,
            unique=True,
        ),
        sa.Column("stripe_customer_id", sa.String(255), nullable=True, unique=True),
        sa.Column("stripe_subscription_id", sa.String(255), nullable=True, unique=True),
        sa.Column("plan", _plan_enum, nullable=False),
        sa.Column("status", _status_enum, nullable=False),
        sa.Column("seats", sa.Integer(), nullable=True),
        _ts("current_period_end"),
        sa.Column("cancel_at_period_end", sa.Boolean(), nullable=False),
        sa.Column("pending_checkout_session_id", sa.String(255), nullable=True),
        _ts("pending_checkout_expires_at"),
        sa.Column("comp_plan", _plan_enum, nullable=True),
        sa.Column("comp_seats", sa.Integer(), nullable=True),
        _ts("comp_until"),
        sa.Column("comp_reason", sa.Text(), nullable=True),
        sa.Column(
            "comp_set_by_user_id",
            _UUID,
            sa.ForeignKey("login_users.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("terms_id", _UUID, sa.ForeignKey("billing_plan_terms.id"), nullable=True),
        sa.Column("comp_terms_id", _UUID, sa.ForeignKey("billing_plan_terms.id"), nullable=True),
        sa.Column("stripe_price_id", sa.String(255), nullable=True),
        sa.Column("unit_amount", sa.Integer(), nullable=True),
        sa.Column("applied_max_members", sa.Integer(), nullable=True),
        sa.Column("applied_storage_quota_bytes", sa.BigInteger(), nullable=True),
        sa.Column("special_extra_members", sa.Integer(), nullable=True),
        sa.Column("special_extra_storage_gib", sa.Integer(), nullable=True),
        sa.Column("special_min_seats", sa.Integer(), nullable=True),
        sa.Column("special_max_seats", sa.Integer(), nullable=True),
        _ts("special_until"),
        sa.Column("special_reason", sa.Text(), nullable=True),
        sa.Column(
            "special_set_by_user_id",
            _UUID,
            sa.ForeignKey("login_users.id", ondelete="SET NULL"),
            nullable=True,
        ),
        _ts("special_set_at"),
        _ts("last_synced_at"),
        _ts("created_at", nullable=False),
        _ts("updated_at", nullable=False),
        sa.Column("pending_change_plan", _plan_enum, nullable=True),
        sa.Column("pending_change_seats", sa.Integer(), nullable=True),
        _ts("pending_change_expires_at"),
        sa.Column("pending_change_invoice_id", sa.String(255), nullable=True),
    )
    op.create_index(
        "ix_billing_accounts_comp_until",
        "billing_accounts",
        ["comp_until"],
        postgresql_where=sa.text("comp_plan IS NOT NULL AND comp_until IS NOT NULL"),
    )
    op.create_index(
        "ix_billing_accounts_special_until",
        "billing_accounts",
        ["special_until"],
        postgresql_where=sa.text("special_until IS NOT NULL"),
    )
    op.create_index(
        "ix_billing_accounts_terms_id",
        "billing_accounts",
        ["terms_id"],
        postgresql_where=sa.text("terms_id IS NOT NULL"),
    )
    op.create_index(
        "ix_billing_accounts_comp_terms_id",
        "billing_accounts",
        ["comp_terms_id"],
        postgresql_where=sa.text("comp_terms_id IS NOT NULL"),
    )
    op.create_index(
        "ix_billing_accounts_live_plan",
        "billing_accounts",
        ["plan"],
        postgresql_where=sa.text("stripe_subscription_id IS NOT NULL"),
    )

    op.create_table(
        "billing_custom_prices",
        sa.Column("id", _UUID, primary_key=True, nullable=False),
        sa.Column(
            "organization_id",
            _UUID,
            sa.ForeignKey("login_organizations.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("plan", _plan_enum, nullable=False),
        sa.Column("unit_amount", sa.Integer(), nullable=False),
        sa.Column("stripe_price_id", sa.String(255), nullable=False, unique=True),
        sa.Column(
            "created_by_user_id",
            _UUID,
            sa.ForeignKey("login_users.id", ondelete="SET NULL"),
            nullable=True,
        ),
        _ts("created_at", nullable=False),
        sa.UniqueConstraint("organization_id", "plan", name="uq_billing_custom_prices_org_plan"),
        sa.CheckConstraint("unit_amount > 0", name="ck_billing_custom_prices_amount"),
    )

    op.create_table(
        "billing_events",
        sa.Column("id", _UUID, primary_key=True, nullable=False),
        sa.Column("stripe_event_id", sa.String(255), nullable=False, unique=True),
        sa.Column("type", sa.String(100), nullable=False),
        sa.Column("stripe_object_id", sa.String(255), nullable=False),
        sa.Column(
            "organization_id",
            _UUID,
            sa.ForeignKey("login_organizations.id", ondelete="SET NULL"),
            nullable=True,
        ),
        _ts("received_at", nullable=False),
        _ts("processed_at"),
        sa.Column("attempts", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("last_error_code", sa.String(40), nullable=True),
        _ts("next_attempt_at"),
    )
    op.create_index("ix_billing_events_organization_id", "billing_events", ["organization_id"])
    op.create_index(
        "ix_billing_events_unprocessed",
        "billing_events",
        ["received_at", "next_attempt_at"],
        postgresql_where=sa.text("processed_at IS NULL"),
    )

    op.create_table(
        "billing_org_creations",
        sa.Column("id", _UUID, primary_key=True, nullable=False),
        # No foreign key: the row outlives the organization's purge.
        sa.Column("organization_id", _UUID, nullable=False, unique=True),
        sa.Column(
            "user_id",
            _UUID,
            sa.ForeignKey("login_users.id", ondelete="CASCADE"),
            nullable=False,
        ),
        _ts("created_at", nullable=False),
        _ts("upgraded_at"),
    )
    op.create_index(
        "ix_billing_org_creations_user_free",
        "billing_org_creations",
        ["user_id"],
        postgresql_where=sa.text("upgraded_at IS NULL"),
    )


def downgrade() -> None:
    op.drop_table("billing_org_creations")
    op.drop_table("billing_events")
    op.drop_table("billing_custom_prices")
    op.drop_table("billing_accounts")
    op.drop_table("billing_plan_terms")
    bind = op.get_bind()
    _status_enum.drop(bind, checkfirst=True)
    _plan_enum.drop(bind, checkfirst=True)
