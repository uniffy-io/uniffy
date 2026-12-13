"""One version of a plan's editable terms; the highest version of a plan is its current terms."""

from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import CheckConstraint, Column, DateTime, String, Text, UniqueConstraint
from sqlmodel import Field, SQLModel

from uniffy.core.models.billing.account import BillingPlan
from uniffy.core.types import generate_id


class BillingPlanTerms(SQLModel, table=True):
    """Immutable once stored: a change is a new version, so an organization pinned to an older
    one keeps reading the terms it bought. Only a missing Stripe price id is filled in later.
    """

    __tablename__ = "billing_plan_terms"
    __table_args__ = (
        UniqueConstraint("plan", "version", name="uq_billing_plan_terms_version"),
        CheckConstraint("version >= 1", name="ck_billing_plan_terms_version"),
        CheckConstraint("storage_gib >= 0", name="ck_billing_plan_terms_storage"),
        CheckConstraint(
            "(min_seats IS NULL) = (max_seats IS NULL)"
            " AND (min_seats IS NULL OR (min_seats >= 1 AND min_seats <= max_seats))",
            name="ck_billing_plan_terms_seats",
        ),
        # Sold per seat with a price and a seat range, or a fixed member cap; never both.
        CheckConstraint(
            "(member_cap IS NULL) = (min_seats IS NOT NULL)"
            " AND (member_cap IS NULL) = (unit_amount IS NOT NULL)"
            " AND (member_cap IS NULL OR NOT storage_per_seat)",
            name="ck_billing_plan_terms_shape",
        ),
        CheckConstraint(
            "(member_cap IS NULL OR member_cap >= 1) AND (unit_amount IS NULL OR unit_amount > 0)",
            name="ck_billing_plan_terms_amounts",
        ),
    )

    id: UUID = Field(default_factory=generate_id, primary_key=True, nullable=False)
    plan: BillingPlan = Field(nullable=False)
    version: int = Field(nullable=False)
    # Per seat per month in minor units; paid plans only.
    unit_amount: int | None = Field(default=None, nullable=True)
    min_seats: int | None = Field(default=None, nullable=True)
    max_seats: int | None = Field(default=None, nullable=True)
    # Free only: the fixed member cap of a plan not sold per seat.
    member_cap: int | None = Field(default=None, nullable=True)
    storage_gib: int = Field(nullable=False)
    storage_per_seat: bool = Field(default=False, nullable=False)
    stripe_price_id: str | None = Field(
        default=None, sa_column=Column(String(255), nullable=True, unique=True)
    )
    note: str = Field(default="", sa_column=Column(Text, nullable=False, server_default=""))
    created_by_user_id: UUID | None = Field(
        default=None, foreign_key="login_users.id", ondelete="SET NULL", nullable=True
    )
    created_at: datetime = Field(
        default_factory=lambda: datetime.now(UTC),
        sa_column=Column(DateTime(timezone=True), nullable=False),
    )
    # Set once the caps sweep walked every organization on the plan after this version
    # became current, or at once for a version that raises no cap; the reconcile schedule
    # queues the sweep again while it is NULL.
    caps_reapplied_at: datetime | None = Field(
        default=None, sa_column=Column(DateTime(timezone=True), nullable=True)
    )
    # Organizations up to this id are in line, with no failure before them; a restarted
    # sweep resumes after it.
    caps_sweep_cursor: UUID | None = Field(default=None, nullable=True)
    # A running sweep beats after every batch; reconcile restarts one only once it goes stale.
    caps_sweep_heartbeat_at: datetime | None = Field(
        default=None, sa_column=Column(DateTime(timezone=True), nullable=True)
    )
