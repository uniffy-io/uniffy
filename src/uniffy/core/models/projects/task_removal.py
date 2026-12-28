"""A permanently deleted task, kept until every client copy of the project has dropped it."""

from datetime import datetime
from uuid import UUID

from sqlalchemy import Column, DateTime, ForeignKey, Index, func
from sqlmodel import Field, SQLModel

from uniffy.core.models.xid import Xid8


class TaskRemoval(SQLModel, table=True):
    """Written by a trigger on ``projects_tasks``, so a bulk or cascading delete is never missed."""

    __tablename__ = "projects_task_removals"
    __table_args__ = (Index("ix_projects_task_removals_removed_at", "removed_at"),)

    project_id: UUID = Field(
        sa_column=Column(ForeignKey("projects_projects.id", ondelete="CASCADE"), primary_key=True)
    )
    removed_xid: int = Field(sa_column=Column(Xid8, primary_key=True, autoincrement=False))
    task_id: UUID = Field(primary_key=True)
    organization_id: UUID = Field(
        sa_column=Column(ForeignKey("login_organizations.id", ondelete="CASCADE"), nullable=False)
    )
    removed_at: datetime = Field(
        sa_column=Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    )
