"""An organization's Stripe subscription state and any operator comp."""

from datetime import UTC, datetime
from enum import StrEnum
from uuid import UUID

from sqlalchemy import BigInteger, Column, DateTime, ForeignKey, Index, String, Text, text
from sqlmodel import Field, SQLModel

from uniffy.core.types import generate_id


class BillingPlan(StrEnum):
    FREE = "FREE"
    TEAM = "TEAM"
    BUSINESS = "BUSINESS"


class BillingStatus(StrEnum):
    """Stripe subscription status; NONE means the organization has no subscription."""

    NONE = "NONE"
    ACTIVE = "ACTIVE"
    TRIALING = "TRIALING"
    PAST_DUE = "PAST_DUE"
    UNPAID = "UNPAID"
    CANCELED = "CANCELED"
    INCOMPLETE = "INCOMPLETE"
    INCOMPLETE_EXPIRED = "INCOMPLETE_EXPIRED"
    PAUSED = "PAUSED"


def _ts(nullable: bool = True) -> Column:
    return Column(DateTime(timezone=True), nullable=nullable)


class BillingAccount(SQLModel, table=True):
    """One row per organization while billing is on, created with the organization."""

    __tablename__ = "billing_accounts"
    __table_args__ = (
        Index(
            "ix_billing_accounts_comp_until",
            "comp_until",
            postgresql_where=text("comp_plan IS NOT NULL AND comp_until IS NOT NULL"),
        ),
        Index(
            "ix_billing_accounts_special_until",
            "special_until",
            postgresql_where=text("special_until IS NOT NULL"),
        ),
        # The operator's plans summary counts pins on older versions and live subscriptions.
        Index(
            "ix_billing_accounts_terms_id",
            "terms_id",
            postgresql_where=text("terms_id IS NOT NULL"),
        ),
        Index(
            "ix_billing_accounts_comp_terms_id",
            "comp_terms_id",
            postgresql_where=text("comp_terms_id IS NOT NULL"),
        ),
        Index(
            "ix_billing_accounts_live_plan",
            "plan",
            postgresql_where=text("stripe_subscription_id IS NOT NULL"),
        ),
    )

    id: UUID = Field(default_factory=generate_id, primary_key=True, nullable=False)
    organization_id: UUID = Field(
        sa_column=Column(
            ForeignKey("login_organizations.id", ondelete="CASCADE"), nullable=False, unique=True
        )
    )
    stripe_customer_id: str | None = Field(
        default=None, sa_column=Column(String(255), nullable=True, unique=True)
    )
    stripe_subscription_id: str | None = Field(
        default=None, sa_column=Column(String(255), nullable=True, unique=True)
    )
    plan: BillingPlan = Field(default=BillingPlan.FREE, nullable=False)
    status: BillingStatus = Field(default=BillingStatus.NONE, nullable=False)
    seats: int | None = Field(default=None, nullable=True)
    current_period_end: datetime | None = Field(default=None, sa_column=_ts())
    cancel_at_period_end: bool = Field(default=False, nullable=False)
    pending_checkout_session_id: str | None = Field(
        default=None, sa_column=Column(String(255), nullable=True)
    )
    pending_checkout_expires_at: datetime | None = Field(default=None, sa_column=_ts())
    comp_plan: BillingPlan | None = Field(default=None, nullable=True)
    comp_seats: int | None = Field(default=None, nullable=True)
    # A comp plan without an end date lasts until an operator clears it.
    comp_until: datetime | None = Field(default=None, sa_column=_ts())
    # Operator note; never returned to the tenant.
    comp_reason: str | None = Field(default=None, sa_column=Column(Text, nullable=True))
    comp_set_by_user_id: UUID | None = Field(
        default=None, foreign_key="login_users.id", ondelete="SET NULL", nullable=True
    )
    # The terms version of the plan the subscription side holds, Free's while it holds none.
    # NULL, or a version of another plan, reads as that plan's current terms.
    terms_id: UUID | None = Field(default=None, foreign_key="billing_plan_terms.id", nullable=True)
    # The comp plan's terms version current when the comp was set.
    comp_terms_id: UUID | None = Field(
        default=None, foreign_key="billing_plan_terms.id", nullable=True
    )
    # The live subscription's price and its per seat amount in minor units, as last applied.
    stripe_price_id: str | None = Field(default=None, sa_column=Column(String(255), nullable=True))
    unit_amount: int | None = Field(default=None, nullable=True)
    # The caps billing last wrote; an enforced storage quota below the applied cap is the
    # admin's own. NULL until billing writes caps with this record.
    applied_max_members: int | None = Field(default=None, nullable=True)
    applied_storage_quota_bytes: int | None = Field(
        default=None, sa_column=Column(BigInteger, nullable=True)
    )
    # Operator terms on top of the plan; none of them reach the tenant with the reason.
    special_extra_members: int | None = Field(default=None, nullable=True)
    special_extra_storage_gib: int | None = Field(default=None, nullable=True)
    # Both bounds or neither; they replace every paid plan's seat range.
    special_min_seats: int | None = Field(default=None, nullable=True)
    special_max_seats: int | None = Field(default=None, nullable=True)
    # NULL with special terms set means no end date.
    special_until: datetime | None = Field(default=None, sa_column=_ts())
    special_reason: str | None = Field(default=None, sa_column=Column(Text, nullable=True))
    special_set_by_user_id: UUID | None = Field(
        default=None, foreign_key="login_users.id", ondelete="SET NULL", nullable=True
    )
    special_set_at: datetime | None = Field(default=None, sa_column=_ts())
    # A plan or seat increase Stripe holds until its open invoice is paid, as last read from the
    # subscription. Past its expiry Stripe voids the invoice and drops the change.
    pending_change_plan: BillingPlan | None = Field(default=None, nullable=True)
    pending_change_seats: int | None = Field(default=None, nullable=True)
    pending_change_expires_at: datetime | None = Field(default=None, sa_column=_ts())
    pending_change_invoice_id: str | None = Field(
        default=None, sa_column=Column(String(255), nullable=True)
    )
    last_synced_at: datetime | None = Field(default=None, sa_column=_ts())
    created_at: datetime = Field(
        default_factory=lambda: datetime.now(UTC), sa_column=_ts(nullable=False)
    )
    updated_at: datetime = Field(
        default_factory=lambda: datetime.now(UTC),
        sa_column=Column(
            DateTime(timezone=True), nullable=False, onupdate=lambda: datetime.now(UTC)
        ),
    )
