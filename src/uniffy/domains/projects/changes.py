"""Tell open clients that tasks of a project changed, once per change a person made.

The event says only which project to sync. The marker on each row is what a sync reads, so a lost
event delays a client until its next visit and never leaves it wrong.
"""

from collections.abc import AsyncGenerator, Collection
from contextlib import asynccontextmanager
from contextvars import ContextVar
from uuid import UUID

from loguru import logger
from sqlalchemy import Uuid, cast, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.converters.common_proto import content_type_to_proto
from uniffy.core.events.realtime import ContentAccessAction, publish_content_access_changed
from uniffy.core.models.projects.task import Task
from uniffy.core.models.tags.tag import TagAssignment
from uniffy.core.types import ContentType

logger = logger.bind(component="projects.changes")

# A tag can sit on tasks of every project in the organization. Each event costs every open stream
# an access read, so past this many the other projects sync on their next visit.
MAX_PROJECTS_PER_TAG_CHANGE = 50

_batch: ContextVar[dict[UUID, UUID] | None] = ContextVar("projects_changed_tasks", default=None)


@asynccontextmanager
async def one_change_event() -> AsyncGenerator[None]:
    """One event per project for every commit inside, sent even when a later step fails."""
    if _batch.get() is not None:
        yield
        return
    changed: dict[UUID, UUID] = {}
    token = _batch.set(changed)
    try:
        yield
    finally:
        _batch.reset(token)
        for project_id, organization_id in changed.items():
            await _publish(organization_id, project_id)


async def tasks_changed(organization_id: UUID, project_id: UUID) -> None:
    """Call after the commit: a client that syncs before it would find nothing."""
    batch = _batch.get()
    if batch is None:
        await _publish(organization_id, project_id)
    else:
        batch[project_id] = organization_id


async def tagged_task_changed(session: AsyncSession, organization_id: UUID, task_id: UUID) -> None:
    project_id = await session.scalar(
        select(Task.project_id).where(Task.id == task_id, Task.organization_id == organization_id)
    )
    if project_id is not None:
        await tasks_changed(organization_id, project_id)


async def projects_using_tag(
    session: AsyncSession, organization_id: UUID, tag_id: UUID
) -> list[UUID]:
    """Read before a delete commits, since the assignments go with the tag."""
    tagged = select(cast(func.split_part(TagAssignment.content_urn, ":", 5), Uuid)).where(
        TagAssignment.tag_id == tag_id, TagAssignment.content_type == ContentType.TASK
    )
    rows = await session.scalars(
        select(Task.project_id)
        .where(
            Task.organization_id == organization_id,
            Task.is_deleted.is_(False),
            Task.id.in_(tagged),
        )
        .distinct()
        .limit(MAX_PROJECTS_PER_TAG_CHANGE)
    )
    return list(rows)


async def projects_changed(organization_id: UUID, project_ids: Collection[UUID]) -> None:
    for project_id in project_ids:
        await tasks_changed(organization_id, project_id)


async def _publish(organization_id: UUID, project_id: UUID) -> None:
    # Org-wide on purpose: each stream passes the project's view gate before the event leaves the
    # server, and streams waiting on one event share that read.
    try:
        await publish_content_access_changed(
            content_type=content_type_to_proto(ContentType.PROJECT),
            content_id=project_id,
            action=ContentAccessAction.TASKS_CHANGED,
            organization_id=organization_id,
        )
    except Exception:
        logger.opt(exception=True).warning(
            "Publishing a task change failed", project_id=str(project_id)
        )
