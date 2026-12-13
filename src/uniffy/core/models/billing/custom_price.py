"""A per seat price an operator set for one organization on one paid plan."""

from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import CheckConstraint, Column, DateTime, ForeignKey, String, UniqueConstraint
from sqlmodel import Field, SQLModel

from uniffy.core.models.billing.account import BillingPlan
from uniffy.core.types import generate_id


class BillingCustomPrice(SQLModel, table=True):
    """Replacing a price replaces the row; the audit log keeps the earlier ones."""

    __tablename__ = "billing_custom_prices"
    __table_args__ = (
        UniqueConstraint("organization_id", "plan", name="uq_billing_custom_prices_org_plan"),
        CheckConstraint("unit_amount > 0", name="ck_billing_custom_prices_amount"),
    )

    id: UUID = Field(default_factory=generate_id, primary_key=True, nullable=False)
    organization_id: UUID = Field(
        sa_column=Column(ForeignKey("login_organizations.id", ondelete="CASCADE"), nullable=False)
    )
    plan: BillingPlan = Field(nullable=False)
    # Per seat per month in minor units.
    unit_amount: int = Field(nullable=False)
    stripe_price_id: str = Field(sa_column=Column(String(255), nullable=False, unique=True))
    created_by_user_id: UUID | None = Field(
        default=None, foreign_key="login_users.id", ondelete="SET NULL", nullable=True
    )
    created_at: datetime = Field(
        default_factory=lambda: datetime.now(UTC),
        sa_column=Column(DateTime(timezone=True), nullable=False),
    )
