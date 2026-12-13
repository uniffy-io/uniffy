"""Who created an organization on the hosted service, kept for the lifetime Free limit."""

from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import Column, DateTime, ForeignKey, Index, text
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlmodel import Field, SQLModel

from uniffy.core.types import generate_id


class BillingOrgCreation(SQLModel, table=True):
    """One row per self-serve organization; it counts toward its creator's Free limit until the
    organization first holds a paid or comp plan.
    """

    __tablename__ = "billing_org_creations"
    __table_args__ = (
        Index(
            "ix_billing_org_creations_user_free",
            "user_id",
            postgresql_where=text("upgraded_at IS NULL"),
        ),
    )

    id: UUID = Field(default_factory=generate_id, primary_key=True, nullable=False)
    # No foreign key: the row outlives the organization's purge so a deleted one keeps counting.
    organization_id: UUID = Field(
        sa_column=Column(PG_UUID(as_uuid=True), nullable=False, unique=True)
    )
    user_id: UUID = Field(
        sa_column=Column(ForeignKey("login_users.id", ondelete="CASCADE"), nullable=False)
    )
    created_at: datetime = Field(
        default_factory=lambda: datetime.now(UTC),
        sa_column=Column(DateTime(timezone=True), nullable=False),
    )
    # Set once, the first time the organization holds a paid or comp plan; it never clears.
    upgraded_at: datetime | None = Field(
        default=None, sa_column=Column(DateTime(timezone=True), nullable=True)
    )
