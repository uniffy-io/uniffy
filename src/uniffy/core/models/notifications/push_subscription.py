"""Push subscription model for Web Push notifications."""

from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import Column, DateTime, ForeignKey, UniqueConstraint
from sqlmodel import Field, SQLModel

from uniffy.core.types import generate_id


class PushSubscription(SQLModel, table=True):
    """Web Push subscription of the login session that registered it.

    An endpoint is one browser, which is signed in to one account at a time.
    """

    __tablename__ = "push_subscriptions"
    __table_args__ = (UniqueConstraint("endpoint", name="uq_push_subscriptions_endpoint"),)

    id: UUID = Field(default_factory=generate_id, primary_key=True, nullable=False)
    user_id: UUID = Field(foreign_key="login_users.id", nullable=False, index=True)
    session_id: UUID = Field(
        sa_column=Column(
            ForeignKey("login_user_sessions.id", ondelete="CASCADE"), nullable=False, index=True
        )
    )
    endpoint: str = Field(max_length=2000, nullable=False)
    p256dh_key: str = Field(max_length=500, nullable=False)
    auth_key: str = Field(max_length=500, nullable=False)
    user_agent: str | None = Field(default=None, max_length=500)
    created_at: datetime = Field(
        default_factory=lambda: datetime.now(UTC),
        sa_column=Column(DateTime(timezone=True), nullable=False),
    )
    last_used_at: datetime | None = Field(
        default=None,
        sa_column=Column(DateTime(timezone=True), nullable=True),
    )

    def __repr__(self) -> str:
        return (
            f"<PushSubscription(id={self.id}, user_id={self.user_id}, "
            f"endpoint={self.endpoint[:50]}...)>"
        )
