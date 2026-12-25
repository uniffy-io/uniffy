"""Account deletion request model."""

from datetime import UTC, datetime
from enum import Enum
from typing import Any
from uuid import UUID

from sqlalchemy import Column, DateTime, Index, Text, text
from sqlalchemy.dialects.postgresql import JSONB
from sqlmodel import Field, SQLModel

from uniffy.core.types import generate_id


class AccountDeletionStatus(str, Enum):
    PENDING = "PENDING"
    CANCELLED = "CANCELLED"
    ERASING = "ERASING"
    COMPLETED = "COMPLETED"


class AccountDeletionOrigin(str, Enum):
    SELF = "SELF"
    OPERATOR = "OPERATOR"


_OPEN_STATUSES = "status IN ('PENDING', 'ERASING')"


class AccountDeletion(SQLModel, table=True):
    """One request to erase an account; the durable fact the erasure worker runs from.

    A completed row keeps only ids and timestamps, so it can outlive the person it erased.
    """

    __tablename__ = "login_account_deletions"
    __table_args__ = (
        Index(
            "uq_login_account_deletions_open_user",
            "user_id",
            unique=True,
            postgresql_where=text(_OPEN_STATUSES),
        ),
        Index(
            "ix_login_account_deletions_due",
            "scheduled_for",
            postgresql_where=text(_OPEN_STATUSES),
        ),
    )

    id: UUID = Field(default_factory=generate_id, primary_key=True, nullable=False)
    user_id: UUID = Field(foreign_key="login_users.id", nullable=False, index=True)
    status: AccountDeletionStatus = Field(default=AccountDeletionStatus.PENDING, nullable=False)
    origin: AccountDeletionOrigin = Field(default=AccountDeletionOrigin.SELF, nullable=False)
    requested_by_user_id: UUID = Field(foreign_key="login_users.id", nullable=False)
    reason: str | None = Field(default=None, sa_column=Column(Text, nullable=True))
    # An account an operator had already deactivated is not restored by signing in.
    was_active: bool = Field(default=True, nullable=False)
    delete_authored_content: bool = Field(default=False, nullable=False)
    # Organizations this request soft deleted: restored with the account, purged with it.
    deleted_organization_ids: list[str] = Field(
        default_factory=list,
        sa_column=Column(JSONB, nullable=False, server_default=text("'[]'::jsonb")),
    )
    # One of those organizations had a paid plan, which ended with the request for good.
    ended_paid_plan: bool = Field(default=False, nullable=False)
    requested_at: datetime = Field(
        default_factory=lambda: datetime.now(UTC),
        sa_column=Column(DateTime(timezone=True), nullable=False),
    )
    scheduled_for: datetime = Field(sa_column=Column(DateTime(timezone=True), nullable=False))
    reminder_sent_at: datetime | None = Field(
        default=None, sa_column=Column(DateTime(timezone=True), nullable=True)
    )
    cancelled_at: datetime | None = Field(
        default=None, sa_column=Column(DateTime(timezone=True), nullable=True)
    )
    cancelled_by_user_id: UUID | None = Field(
        default=None, foreign_key="login_users.id", nullable=True
    )
    started_at: datetime | None = Field(
        default=None, sa_column=Column(DateTime(timezone=True), nullable=True)
    )
    completed_at: datetime | None = Field(
        default=None, sa_column=Column(DateTime(timezone=True), nullable=True)
    )
    # Erasure steps already committed, so an interrupted run resumes instead of repeating.
    progress: dict[str, Any] = Field(
        default_factory=dict,
        sa_column=Column(JSONB, nullable=False, server_default=text("'{}'::jsonb")),
    )
    attempts: int = Field(default=0, nullable=False)
    # The failed step and the kind of error, never its text: operators read this.
    last_error: str | None = Field(default=None, sa_column=Column(Text, nullable=True))
    # A legal hold keeps a due erasure from starting until an operator releases it.
    held_at: datetime | None = Field(
        default=None, sa_column=Column(DateTime(timezone=True), nullable=True)
    )
    held_by_user_id: UUID | None = Field(default=None, foreign_key="login_users.id", nullable=True)
    hold_reason: str | None = Field(default=None, sa_column=Column(Text, nullable=True))
    # Where to confirm a finished erasure, sealed with the deployment cipher. It is staged with the
    # erasure itself and cleared once the mail is queued, so it outlives the account for minutes.
    completion_address_encrypted: str | None = Field(
        default=None, sa_column=Column(Text, nullable=True)
    )


# A request that can still end in an erasure; at most one exists per account.
OPEN_DELETION_STATUSES = (AccountDeletionStatus.PENDING, AccountDeletionStatus.ERASING)
