"""What erasing an account does to the projects, tasks and saved views the person owned."""

from uuid import UUID

from loguru import logger
from sqlalchemy import delete, exists, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from uniffy.core.audit import write_audit_event
from uniffy.core.audit.actions import Action
from uniffy.core.content.mentions import publish_mention_state
from uniffy.core.models.audit.event import AuditResourceType
from uniffy.core.models.projects.project import Project
from uniffy.core.models.projects.task import Task
from uniffy.core.models.projects.timer import Timer
from uniffy.core.models.projects.view_config import ProjectViewVisibility, ViewConfig
from uniffy.core.models.projects.worklog import Worklog
from uniffy.core.realtime.buffer import UpdateBuffer
from uniffy.core.realtime.storage import lock_document, lock_documents
from uniffy.core.types import AccessMode, ContentType
from uniffy.core.users.erasure import (
    ERASURE_AUDIT_REASON,
    ErasureScope,
    ErasureServices,
    register_organization_eraser,
)
from uniffy.core.users.relabel import relabel_content
from uniffy.domains.bookmarks.purge import stage_bookmark_purge
from uniffy.domains.comments.purge import stage_comment_purge
from uniffy.domains.permissions.purge import stage_grant_purge
from uniffy.domains.permissions.requests.purge import stage_access_request_purge
from uniffy.domains.permissions.succession import OwnershipSuccession
from uniffy.domains.projects.changes import projects_changed
from uniffy.domains.projects.projects import ProjectOperations
from uniffy.domains.projects.tasks.mutations import TaskMutationOperations
from uniffy.domains.projects.tasks.reader import TaskReader
from uniffy.domains.projects.time.cleanup import stage_erase_for_tasks as stage_erase_time_records

logger = logger.bind(component="projects.erasure")

_BATCH_SIZE = 100


async def erase_projects_content(
    session: AsyncSession, scope: ErasureScope, services: ErasureServices
) -> None:
    await _ProjectsErasure(session, scope, services).run()


def register_projects_erasure() -> None:
    register_organization_eraser("projects", erase_projects_content)


class _ProjectsErasure:
    def __init__(
        self, session: AsyncSession, scope: ErasureScope, services: ErasureServices
    ) -> None:
        self._session = session
        self._scope = scope
        self._search_indexer = services.search_indexer
        # Only retires the buffered edits of destroyed tasks, which any instance can do.
        self._buffer = UpdateBuffer()
        self._projects = ProjectOperations(session, services.storage, services.search_indexer)
        self._tasks = TaskReader(session, services.storage, services.search_indexer)
        self._succession = OwnershipSuccession(session, services.search_indexer)

    async def run(self) -> None:
        await self._settle_projects()
        if not self._scope.membership_ended:
            await self._destroy_trashed_tasks()
        await self._settle_views()
        await self._leave_assignments()
        await relabel_content(
            self._session,
            self._scope.organization_id,
            self._scope.user_id,
            Project,
            self._projects._index_for_search,
        )

    async def _settle_projects(self) -> None:
        scope = self._scope
        after: UUID | None = None
        while True:
            query = (
                select(Project.id, Project.is_deleted, Project.access_mode)
                .where(
                    Project.organization_id == scope.organization_id,
                    Project.owner_id == scope.user_id,
                )
                .order_by(Project.id)
                .limit(_BATCH_SIZE)
            )
            if after is not None:
                query = query.where(Project.id > after)
            rows = (await self._session.execute(query)).all()
            if not rows:
                return
            for project_id, trashed, access_mode in rows:
                if not await self._stays(project_id, trashed=trashed, access_mode=access_mode):
                    await self._destroy_project(project_id)
            after = rows[-1][0]

    async def _stays(
        self, project_id: UUID, *, trashed: bool, access_mode: AccessMode | None
    ) -> bool:
        """A trashed project has no restore path, so only its time records can hold it."""
        scope = self._scope
        if not scope.organization_continues and not scope.membership_ended:
            return False
        if not trashed and await self._hand_over(project_id):
            return True
        if scope.membership_ended or await self._holds_time_records(project_id):
            return True
        return not trashed and await self._succession.others_can_reach(
            scope.organization_id,
            ContentType.PROJECT,
            project_id,
            access_mode=access_mode,
            departed_owner_id=scope.user_id,
        )

    async def _holds_time_records(self, project_id: UUID) -> bool:
        """Logged time is the organization's record, a closed period included, so the project
        it was logged on stays, out of everyone's reach, instead of taking the entries with it.
        """
        logged = exists().where(Worklog.task_id == Task.id)
        running = exists().where(Timer.task_id == Task.id, Timer.user_id != self._scope.user_id)
        return (
            await self._session.execute(
                select(Task.id).where(Task.project_id == project_id, or_(logged, running)).limit(1)
            )
        ).first() is not None

    async def _hand_over(self, project_id: UUID) -> bool:
        successor_id = await self._succession.succeed_departed_owner(
            self._scope.organization_id,
            ContentType.PROJECT,
            project_id,
            departed_owner_id=self._scope.user_id,
        )
        return successor_id is not None

    async def _destroy_project(self, project_id: UUID) -> None:
        scope = self._scope
        await lock_document(self._session, (ContentType.PROJECT, project_id))
        project = (
            await self._session.execute(
                select(Project)
                .where(
                    Project.id == project_id,
                    Project.organization_id == scope.organization_id,
                    Project.owner_id == scope.user_id,
                )
                .execution_options(populate_existing=True)
            )
        ).scalar_one_or_none()
        if project is None:
            await self._session.rollback()
            return
        task_ids = list(
            (await self._session.scalars(select(Task.id).where(Task.project_id == project_id))).all()
        )
        # Task documents lock before the time records, the order every other delete takes them in.
        await lock_documents(self._session, [(ContentType.TASK, task_id) for task_id in task_ids])
        # Reached with time records only when the whole organization goes with the account.
        await stage_erase_time_records(self._session, scope.organization_id, task_ids)
        for content_type, content_ids in (
            (ContentType.PROJECT, [project_id]),
            (ContentType.TASK, task_ids),
        ):
            await self._stage_dependent_removal(content_type, content_ids)
        staged = await self._projects.stage_delete(
            project, actor_id=scope.user_id, permanent=True, buffer=self._buffer
        )
        # The project's name stays out of the trail: it was private and is being destroyed.
        await write_audit_event(
            self._session,
            organization_id=scope.organization_id,
            actor_user_id=scope.user_id,
            action=Action.PROJECT_PERMANENTLY_DELETED,
            resource_type=AuditResourceType.PROJECT,
            resource_id=project_id,
            details={"reason": ERASURE_AUDIT_REASON},
        )
        await self._session.commit()
        await self._projects.finish_delete_after_commit(staged)

    async def _stage_dependent_removal(
        self, content_type: ContentType, content_ids: list[UUID]
    ) -> None:
        """Rows other domains keyed on the destroyed content; none of them outlives it."""
        for stage_purge in (
            stage_comment_purge,
            stage_grant_purge,
            stage_access_request_purge,
            stage_bookmark_purge,
        ):
            await stage_purge(
                self._session,
                organization_id=self._scope.organization_id,
                content_type=content_type,
                content_ids=content_ids,
            )

    async def _destroy_trashed_tasks(self) -> None:
        """Only trashed tasks nothing hangs off; time records and subtasks are other people's."""
        scope = self._scope
        subtask = aliased(Task)
        after: UUID | None = None
        while True:
            query = (
                select(Task.id)
                .where(
                    Task.organization_id == scope.organization_id,
                    Task.owner_id == scope.user_id,
                    Task.is_deleted.is_(True),
                    ~exists().where(Worklog.task_id == Task.id),
                    ~exists().where(subtask.parent_id == Task.id),
                    ~exists().where(Timer.task_id == Task.id, Timer.user_id != scope.user_id),
                )
                .order_by(Task.id)
                .limit(_BATCH_SIZE)
            )
            if after is not None:
                query = query.where(Task.id > after)
            task_ids = list((await self._session.scalars(query)).all())
            if not task_ids:
                return
            for task_id in task_ids:
                await self._destroy_task(task_id)
            after = task_ids[-1]

    async def _destroy_task(self, task_id: UUID) -> None:
        scope = self._scope
        await lock_document(self._session, (ContentType.TASK, task_id))
        task = (
            await self._session.execute(
                select(Task)
                .where(
                    Task.id == task_id,
                    Task.organization_id == scope.organization_id,
                    Task.owner_id == scope.user_id,
                    Task.is_deleted.is_(True),
                )
                .execution_options(populate_existing=True)
            )
        ).scalar_one_or_none()
        if task is None:
            await self._session.rollback()
            return
        project_id = task.project_id
        await self._stage_dependent_removal(ContentType.TASK, [task_id])
        mutations = TaskMutationOperations(self._session, self._tasks, self._buffer)
        staged = await mutations.stage_delete(task, actor_id=scope.user_id, permanent=True)
        await write_audit_event(
            self._session,
            organization_id=scope.organization_id,
            actor_user_id=scope.user_id,
            action=Action.TASK_PERMANENTLY_DELETED,
            resource_type=AuditResourceType.TASK,
            resource_id=task_id,
            details={"project_id": str(project_id), "reason": ERASURE_AUDIT_REASON},
        )
        await self._session.commit()
        await mutations.finish_delete_after_commit(staged)

    async def _settle_views(self) -> None:
        """Personal views go; a shared view is the project's and follows the project's owner."""
        scope = self._scope
        mine = (
            ViewConfig.organization_id == scope.organization_id,
            ViewConfig.owner_id == scope.user_id,
        )
        await self._session.execute(
            delete(ViewConfig)
            .where(*mine, ViewConfig.visibility == ProjectViewVisibility.PERSONAL)
            .execution_options(synchronize_session=False)
        )
        project_owner = (
            select(Project.owner_id)
            .where(Project.id == ViewConfig.project_id)
            .correlate(ViewConfig)
            .scalar_subquery()
        )
        await self._session.execute(
            update(ViewConfig)
            .where(*mine, ViewConfig.visibility == ProjectViewVisibility.SHARED)
            .values(owner_id=project_owner)
            .execution_options(synchronize_session=False)
        )
        await self._session.commit()

    async def _leave_assignments(self) -> None:
        """The later row pass strips assignee arrays too, but it cannot refresh search."""
        scope = self._scope
        member = str(scope.user_id)
        while True:
            tasks = list(
                (
                    await self._session.scalars(
                        select(Task)
                        .where(
                            Task.organization_id == scope.organization_id,
                            Task.assignee_ids.contains([member]),
                        )
                        .order_by(Task.id)
                        .limit(_BATCH_SIZE)
                        .execution_options(populate_existing=True)
                    )
                ).all()
            )
            if not tasks:
                return
            for task in tasks:
                task.assignee_ids = [value for value in task.assignee_ids or [] if value != member]
            await self._session.commit()
            await projects_changed(scope.organization_id, {task.project_id for task in tasks})
            if scope.organization_continues:
                await self._refresh_search(tasks)

    async def _refresh_search(self, tasks: list[Task]) -> None:
        live_project_ids = set(
            (
                await self._session.scalars(
                    select(Project.id).where(
                        Project.id.in_({task.project_id for task in tasks}),
                        Project.is_deleted.is_(False),
                    )
                )
            ).all()
        )
        for task in tasks:
            # Trashed tasks and tasks of trashed projects have no search document to refresh.
            if task.is_deleted or task.project_id not in live_project_ids:
                continue
            try:
                await self._tasks._index_for_search(task)
                await publish_mention_state(
                    organization_id=task.organization_id,
                    urn=task.urn,
                    changes={"assignee_ids": ",".join(task.assignee_ids or [])},
                )
            except Exception:
                logger.opt(exception=True).warning(
                    "Task search projection kept a removed assignee", task_id=str(task.id)
                )
