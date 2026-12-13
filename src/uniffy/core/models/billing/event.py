"""A received Stripe webhook event, kept until a job has applied it."""

from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import Column, DateTime, Index, Integer, String, text
from sqlmodel import Field, SQLModel

from uniffy.core.types import generate_id


class BillingEvent(SQLModel, table=True):
    """No payload is stored: it may hold billing names and addresses, and the job re-reads Stripe."""

    __tablename__ = "billing_events"
    __table_args__ = (
        # The sweep walks unapplied rows oldest first and skips those still backing off.
        Index(
            "ix_billing_events_unprocessed",
            "received_at",
            "next_attempt_at",
            postgresql_where=text("processed_at IS NULL"),
        ),
    )

    id: UUID = Field(default_factory=generate_id, primary_key=True, nullable=False)
    stripe_event_id: str = Field(sa_column=Column(String(255), nullable=False, unique=True))
    type: str = Field(sa_column=Column(String(100), nullable=False))
    stripe_object_id: str = Field(sa_column=Column(String(255), nullable=False))
    organization_id: UUID | None = Field(
        default=None,
        foreign_key="login_organizations.id",
        ondelete="SET NULL",
        nullable=True,
        index=True,
    )
    received_at: datetime = Field(
        default_factory=lambda: datetime.now(UTC),
        sa_column=Column(DateTime(timezone=True), nullable=False),
    )
    # NULL until applied; the reconcile sweep retries every row still NULL.
    processed_at: datetime | None = Field(
        default=None, sa_column=Column(DateTime(timezone=True), nullable=True)
    )
    attempts: int = Field(default=0, sa_column=Column(Integer, nullable=False, server_default="0"))
    # A short code only, never a provider message or payload.
    last_error_code: str | None = Field(default=None, sa_column=Column(String(40), nullable=True))
    # Set by each failure with a growing backoff; NULL until the first one.
    next_attempt_at: datetime | None = Field(
        default=None, sa_column=Column(DateTime(timezone=True), nullable=True)
    )
