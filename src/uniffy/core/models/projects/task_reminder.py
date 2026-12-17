"""The last day a task's due date reminder went out, so each task reminds once per day."""

from datetime import date
from uuid import UUID

from sqlalchemy import Column, Date, ForeignKey
from sqlmodel import Field, SQLModel


class TaskReminder(SQLModel, table=True):
    __tablename__ = "projects_task_reminders"

    task_id: UUID = Field(
        sa_column=Column(
            ForeignKey("projects_tasks.id", ondelete="CASCADE"),
            primary_key=True,
        ),
    )
    organization_id: UUID = Field(
        sa_column=Column(
            ForeignKey("login_organizations.id", ondelete="CASCADE"),
            nullable=False,
        ),
    )
    reminded_on: date = Field(sa_column=Column(Date, nullable=False))
