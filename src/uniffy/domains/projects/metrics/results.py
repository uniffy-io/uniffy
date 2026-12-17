"""Results the task metrics reader returns."""

from dataclasses import dataclass
from datetime import date, datetime
from uuid import UUID


@dataclass(frozen=True)
class MetricItem:
    task_id: UUID
    project_id: UUID
    number: int
    title: str
    due_date: str | None
    assignee_ids: list[str]
    status: str
    priority: str
    task_type: str
    updated_at: datetime
    completed_at: datetime | None


@dataclass(frozen=True)
class TaskList:
    total: int
    items: list[MetricItem]


@dataclass(frozen=True)
class DueGroupCounts:
    overdue: int
    due_today: int
    upcoming: int


@dataclass(frozen=True)
class DueGroupList:
    counts: DueGroupCounts
    items: list[MetricItem]


@dataclass(frozen=True)
class ActivityDay:
    day: date
    updated: int
    completed: int


@dataclass(frozen=True)
class WorkloadEntry:
    user_id: str | None
    open: int
    overdue: int


@dataclass(frozen=True)
class ProjectStatusCounts:
    project_id: UUID
    todo: int
    in_progress: int
    review: int
    completed: int
    top_level_total: int
    top_level_completed: int
    overdue: int
    estimated_minutes: int
    time_spent_minutes: int


@dataclass
class HealthSums:
    top_level_total: int = 0
    top_level_completed: int = 0
    overdue: int = 0
    estimated_minutes: int = 0
    time_spent_minutes: int = 0


@dataclass(frozen=True)
class ProjectRef:
    project_id: UUID
    name: str
    slug: str


@dataclass(frozen=True)
class BugDay:
    day: date
    opened: int
    closed: int


@dataclass(frozen=True)
class SprintSummary:
    sprint_id: UUID
    project_id: UUID
    name: str
    start_date: str | None
    end_date: str | None
    total: int
    completed: int
    burndown: list[tuple[date, int]]
