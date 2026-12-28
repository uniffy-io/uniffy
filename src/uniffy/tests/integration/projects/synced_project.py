"""A project with real operations, and a client that applies sync responses as the contract says."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from unittest.mock import MagicMock
from uuid import UUID

from sqlalchemy import delete
from sqlalchemy.ext.asyncio import AsyncSession
from uniffy_proto.projects.v1.projects_pb import (
    SyncProjectTasksRequest,
    SyncProjectTasksResponse,
)
from uniffy_proto.projects.v1.projects_pb import Task as TaskProto

from uniffy.core.models.projects.timer import Timer
from uniffy.core.models.projects.worklog import Worklog
from uniffy.core.realtime.buffer import UpdateBuffer
from uniffy.core.storage import ObjectStorage
from uniffy.core.types import AccessMode, ContentRole, generate_id
from uniffy.domains.projects.operations import TaskOperations
from uniffy.domains.projects.projects import ProjectOperations
from uniffy.domains.projects.realtime import register_task_realtime_adapter
from uniffy.domains.projects.tasks.read_handlers import TaskReadHandlers
from uniffy.infrastructure.database import open_session
from uniffy.tests.integration.access.recording_search import recording_indexer
from uniffy.tests.integration.access.rpc_calls import call_rpc


@dataclass
class SyncedProject:
    organization_id: UUID
    owner_id: UUID
    project_id: UUID
    buffer: UpdateBuffer
    indexer: object = field(default_factory=recording_indexer)

    @asynccontextmanager
    async def operations(self) -> AsyncIterator[TaskOperations]:
        async with open_session() as session:
            yield TaskOperations(
                session,
                storage=MagicMock(spec=ObjectStorage),
                search_indexer=self.indexer,
                buffer=self.buffer,
            )

    async def create(self, title: str, **kwargs) -> UUID:
        async with self.operations() as ops:
            task = await ops.create(
                self.owner_id, self.organization_id, self.project_id, title, **kwargs
            )
            return task.id

    async def update(self, task_id: UUID, **changes) -> None:
        async with self.operations() as ops:
            await ops.update(self.owner_id, self.organization_id, task_id, **changes)

    async def delete(self, task_id: UUID, *, permanent: bool = False) -> None:
        async with self.operations() as ops:
            await ops.delete(self.owner_id, self.organization_id, task_id, permanent=permanent)

    def client(self, user_id: UUID | None = None) -> SyncClient:
        return SyncClient(user_id or self.owner_id, self.organization_id, self.project_id)


@dataclass
class SyncClient:
    user_id: UUID
    organization_id: UUID
    project_id: UUID
    cursor: str = ""
    tasks: dict[str, TaskProto] = field(default_factory=dict)

    @property
    def titles(self) -> list[str]:
        return sorted(task.title for task in self.tasks.values())

    def held(self, task_id: UUID) -> TaskProto | None:
        return self.tasks.get(str(task_id))

    async def call(self, *, limit: int = 0) -> SyncProjectTasksResponse:
        return await call_rpc(
            TaskReadHandlers().sync_project_tasks,
            SyncProjectTasksRequest(
                organization_id=str(self.organization_id),
                project_id=str(self.project_id),
                cursor=self.cursor,
                limit=limit,
            ),
            user_id=self.user_id,
            organization_id=self.organization_id,
        )

    async def page(self, *, limit: int = 0) -> SyncProjectTasksResponse:
        response = await self.call(limit=limit)
        if response.reset:
            self.tasks.clear()
            self.cursor = ""
            return response
        for task in response.tasks:
            self.tasks[task.id] = task
        for task_id in response.removed_task_ids:
            self.tasks.pop(task_id, None)
        self.cursor = response.next_cursor
        return response

    async def sync(self, *, limit: int = 0) -> list[SyncProjectTasksResponse]:
        """One pass, as the client runs it: pages until the server has no more."""
        pages = [await self.page(limit=limit)]
        while pages[-1].has_more:
            pages.append(await self.page(limit=limit))
        return pages


async def create_synced_project(
    session: AsyncSession,
    organization_id: UUID,
    owner_id: UUID,
    buffer: UpdateBuffer,
    *,
    access_mode: AccessMode = AccessMode.OPEN_TO_ORG,
) -> SyncedProject:
    project = await ProjectOperations(
        session, MagicMock(spec=ObjectStorage), recording_indexer()
    ).create(
        owner_id,
        organization_id,
        name=f"Sync {generate_id().hex[-8:]}",
        access_mode=access_mode,
        baseline_role=ContentRole.VIEWER if access_mode is AccessMode.OPEN_TO_ORG else None,
    )
    synced = SyncedProject(organization_id, owner_id, project.id, buffer)
    # Deleting a task retires its live document through this adapter.
    register_task_realtime_adapter(synced.indexer)
    return synced


async def discard_time_records(session: AsyncSession, organization_id: UUID) -> None:
    """Worklogs hold their task, so they go before the shared teardown removes it."""
    await session.rollback()
    for model in (Timer, Worklog):
        await session.execute(delete(model).where(model.organization_id == organization_id))
    await session.commit()
