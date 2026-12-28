"""RPC handlers that read tasks and their activity."""

from uuid import UUID

from connectrpc.errors import ConnectError
from connectrpc.request import RequestContext
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from uniffy_proto.common.v1.common_pb import PaginationResponse
from uniffy_proto.projects.v1.projects_pb import (
    GetTaskRequest,
    GetTaskResponse,
    ListActivitiesRequest,
    ListActivitiesResponse,
    ListTasksRequest,
    ListTasksResponse,
    SyncProjectTasksRequest,
    SyncProjectTasksResponse,
)

from uniffy.core.auth.principal import current_user_id
from uniffy.core.models.agents.agent import Agent
from uniffy.core.models.tags.tag import Tag
from uniffy.core.search.indexer import build_content_urn
from uniffy.core.types import ContentType
from uniffy.domains.projects import queries
from uniffy.domains.projects.converters import activity_to_proto, task_to_proto
from uniffy.domains.projects.rpc import map_domain_error, parse_uuid
from uniffy.domains.projects.tasks.listing import TaskListing
from uniffy.domains.projects.tasks.reader import TaskReader
from uniffy.domains.projects.tasks.sync import TaskSync
from uniffy.domains.tags.reader import TagReader
from uniffy.infrastructure.database import open_session


async def hydrate_task_tags(
    session: AsyncSession,
    organization_id: UUID,
    task_ids: list[UUID],
) -> dict[UUID, list[Tag]]:
    if not task_ids:
        return {}
    urn_to_id = {build_content_urn(ContentType.TASK, tid): tid for tid in task_ids}
    bulk = await TagReader(session).get_for_urns(
        organization_id=organization_id,
        content_urns=list(urn_to_id),
    )
    return {tid: bulk.get(urn, []) for urn, tid in urn_to_id.items()}


class TaskReadHandlers:
    async def get_task(
        self,
        request: GetTaskRequest,
        ctx: RequestContext,
    ) -> GetTaskResponse:
        user_id = current_user_id()
        organization_id = parse_uuid(request.organization_id, "organization_id")
        task_id = parse_uuid(request.task_id, "task_id")

        try:
            async with open_session() as session:
                ops = TaskReader(session)
                task = await ops.get_by_id(user_id, organization_id, task_id)
                user_role = await ops._resolve_role(user_id, organization_id, task)

                subtask_counts = await queries.get_subtask_counts(session, [task.id])
                st_total, st_done = subtask_counts.get(task.id, (0, 0))
                tags_by_id = await hydrate_task_tags(session, organization_id, [task.id])

                return GetTaskResponse(
                    task=task_to_proto(
                        task, user_role, st_total, st_done, tags=tags_by_id.get(task.id)
                    )
                )
        except ConnectError:
            raise
        except Exception as exc:
            raise map_domain_error("get_task", exc) from exc

    async def list_tasks(
        self,
        request: ListTasksRequest,
        ctx: RequestContext,
    ) -> ListTasksResponse:
        user_id = current_user_id()
        organization_id = parse_uuid(request.organization_id, "organization_id")
        listing = TaskListing(
            parse_uuid(request.project_id, "project_id"),
            include_deleted=request.include_deleted,
            parent_id=parse_uuid(request.parent_id, "parent_id") if request.parent_id else None,
            task_filter=request.filter if request.has_field("filter") else None,
            sort=list(request.sort),
            time_zone=request.time_zone if request.has_field("time_zone") else None,
        )

        try:
            async with open_session() as session:
                page = await TaskReader(session).list_page(
                    user_id,
                    organization_id,
                    listing,
                    cursor=request.cursor or None,
                    limit=request.limit,
                )
                task_ids = [task.id for task in page.tasks]
                subtask_counts = await queries.get_subtask_counts(session, task_ids)
                tags_by_id = await hydrate_task_tags(session, organization_id, task_ids)
                tasks = []
                for task in page.tasks:
                    total, completed = subtask_counts.get(task.id, (0, 0))
                    tasks.append(
                        task_to_proto(
                            task, page.user_role, total, completed, tags=tags_by_id.get(task.id)
                        )
                    )
                response = ListTasksResponse(tasks=tasks, total_count_capped=page.total_count_capped)
                if page.next_cursor is not None:
                    response.next_cursor = page.next_cursor
                if page.total_count is not None:
                    response.total_count = page.total_count
                return response
        except ConnectError:
            raise
        except Exception as exc:
            raise map_domain_error("list_tasks", exc) from exc

    async def sync_project_tasks(
        self,
        request: SyncProjectTasksRequest,
        ctx: RequestContext,
    ) -> SyncProjectTasksResponse:
        user_id = current_user_id()
        organization_id = parse_uuid(request.organization_id, "organization_id")
        project_id = parse_uuid(request.project_id, "project_id")

        try:
            async with open_session() as session:
                page = await TaskSync(session).page(
                    user_id,
                    organization_id,
                    project_id,
                    cursor=request.cursor,
                    limit=request.limit,
                )
                tags_by_id = await hydrate_task_tags(
                    session, organization_id, [task.id for task in page.tasks]
                )
                return SyncProjectTasksResponse(
                    tasks=[task_to_proto(t, tags=tags_by_id.get(t.id)) for t in page.tasks],
                    removed_task_ids=[str(task_id) for task_id in page.removed_task_ids],
                    next_cursor=page.next_cursor,
                    has_more=page.has_more,
                    reset=page.reset,
                )
        except ConnectError:
            raise
        except Exception as exc:
            raise map_domain_error("sync_project_tasks", exc) from exc

    async def list_activities(
        self,
        request: ListActivitiesRequest,
        ctx: RequestContext,
    ) -> ListActivitiesResponse:
        user_id = current_user_id()
        organization_id = parse_uuid(request.organization_id, "organization_id")
        task_id = parse_uuid(request.task_id, "task_id")

        page = 1
        page_size = 50
        if request.has_field("pagination"):
            page = request.pagination.page if request.pagination.page > 0 else 1
            if request.pagination.page_size > 0:
                page_size = min(request.pagination.page_size, 200)
            else:
                page_size = 50

        try:
            async with open_session() as session:
                task_ops = TaskReader(session)
                await task_ops.get_by_id(user_id, organization_id, task_id)

                activities, total = await queries.get_activities_for_task(
                    session,
                    task_id,
                    page=page,
                    page_size=page_size,
                )

                agent_ids = {a.agent_id for a in activities if a.agent_id}
                agent_names: dict[UUID, str] = {}
                if agent_ids:
                    rows = await session.execute(
                        select(Agent.id, Agent.name).where(
                            Agent.id.in_(agent_ids), Agent.organization_id == organization_id
                        )
                    )
                    agent_names = {row.id: row.name for row in rows}

                total_pages = (total + page_size - 1) // page_size

                return ListActivitiesResponse(
                    activities=[activity_to_proto(a, agent_names) for a in activities],
                    pagination=PaginationResponse(
                        page=page,
                        page_size=page_size,
                        total_count=total,
                        total_pages=total_pages,
                    ),
                )
        except ConnectError:
            raise
        except Exception as exc:
            raise map_domain_error("list_activities", exc) from exc
