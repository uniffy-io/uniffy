"""What account erasure does to the person's projects, tasks and saved views, on real rows."""

from collections.abc import AsyncIterator
from datetime import UTC, date, datetime, timedelta
from itertools import count
from types import SimpleNamespace as NS
from unittest.mock import AsyncMock
from uuid import UUID

import pytest
import pytest_asyncio
from sqlalchemy import delete, func, select, update

from uniffy.core.audit.actions import Action
from uniffy.core.models.audit.event import AuditEvent
from uniffy.core.models.comments.comment import Comment, CommentAnchorType
from uniffy.core.models.files.attachment import Attachment
from uniffy.core.models.files.file import File
from uniffy.core.models.login.user import User
from uniffy.core.models.permissions.content_member import ContentMember
from uniffy.core.models.projects.project import Project
from uniffy.core.models.projects.sprint import Sprint
from uniffy.core.models.projects.task import Task
from uniffy.core.models.projects.timesheet import TimePeriod, TimePeriodStatus
from uniffy.core.models.projects.view_config import (
    ProjectViewType,
    ProjectViewVisibility,
    ViewConfig,
)
from uniffy.core.models.projects.worklog import Worklog
from uniffy.core.models.realtime.yjs_snapshot import RealtimeYjsSnapshot
from uniffy.core.types import AccessMode, ContentRole, ContentType, SubjectType, generate_id
from uniffy.core.users.erasure import ERASURE_AUDIT_REASON, ErasureScope, ErasureServices
from uniffy.domains.projects import changes
from uniffy.domains.projects.erasure import erase_projects_content
from uniffy.domains.projects.projects import ProjectOperations
from uniffy.domains.projects.tasks.reader import TaskReader
from uniffy.domains.projects.time.locks import SheetLocks
from uniffy.domains.projects.time.periods import period_for
from uniffy.domains.projects.time.policy import load_time_policy
from uniffy.domains.tags.operations import TagOperations
from uniffy.tests.integration.access.recording_search import (
    RecordingSearchEngine,
    recording_indexer,
)
from uniffy.tests.integration.access.recording_storage import RecordingStorage

pytestmark = pytest.mark.asyncio(loop_scope="session")

_WORK_DAY = date(2026, 3, 4)
_task_numbers = count(1)


def _project(access, owner_id: UUID, name: str, **policy) -> Project:
    return Project(
        organization_id=access.org_id,
        owner_id=owner_id,
        name=name,
        slug=f"E{generate_id().hex[-4:].upper()}",
        **policy,
    )


def _task(project: Project, owner_id: UUID, title: str, **fields) -> Task:
    return Task(
        organization_id=project.organization_id,
        project_id=project.id,
        owner_id=owner_id,
        title=title,
        number=next(_task_numbers),
        **fields,
    )


def _view(project: Project, owner_id: UUID, visibility: ProjectViewVisibility) -> ViewConfig:
    return ViewConfig(
        id=f"view_{generate_id().hex[-12:]}",
        project_id=project.id,
        organization_id=project.organization_id,
        owner_id=owner_id,
        name=f"{visibility.value.title()} view",
        type=ProjectViewType.TABLE,
        visibility=visibility,
        definition={},
    )


def _grant(
    access,
    project: Project,
    subject_id: UUID,
    role: ContentRole,
    *,
    expires_at: datetime | None = None,
) -> ContentMember:
    return ContentMember(
        organization_id=access.org_id,
        content_type=ContentType.PROJECT,
        content_id=project.id,
        subject_type=SubjectType.USER,
        subject_id=subject_id,
        role=role,
        expires_at=expires_at,
        added_by_user_id=access.member_id,
    )


def _comment(access, content_type: ContentType, content_id: UUID, author_id: UUID) -> Comment:
    return Comment(
        organization_id=access.org_id,
        content_type=content_type,
        content_id=content_id,
        author_id=author_id,
        body="a colleague's remark",
        anchor_type=CommentAnchorType.PAGE,
    )


async def _lock(session, user_id: UUID) -> None:
    """A locked account keeps its membership and can be restored or reactivated."""
    await session.execute(update(User).where(User.id == user_id).values(is_active=False))
    await session.commit()


def _worklog(task: Task, user_id: UUID) -> Worklog:
    return Worklog(
        organization_id=task.organization_id,
        task_id=task.id,
        user_id=user_id,
        created_by_user_id=user_id,
        work_date=_WORK_DAY,
        duration_minutes=30,
    )


@pytest_asyncio.fixture(loop_scope="session")
async def world(session, access) -> AsyncIterator[NS]:
    """The member's projects in every sharing state, plus their work inside the peer's project."""
    engine = RecordingSearchEngine()
    storage = RecordingStorage()
    member, peer = access.member_id, access.peer_id

    private = _project(access, member, "Private", access_mode=AccessMode.OWNER_ONLY)
    shared = _project(access, member, "Shared", access_mode=AccessMode.EXPLICIT_MEMBERS)
    org_wide = _project(
        access,
        member,
        "Org wide",
        access_mode=AccessMode.OPEN_TO_ORG,
        baseline_role=ContentRole.VIEWER,
    )
    unreachable = _project(access, member, "Unreachable", access_mode=AccessMode.EXPLICIT_MEMBERS)
    trashed = _project(
        access,
        member,
        "Trashed",
        access_mode=AccessMode.EXPLICIT_MEMBERS,
        is_deleted=True,
        deleted_at=datetime.now(UTC),
    )
    peers = _project(
        access,
        peer,
        "Peer owned",
        access_mode=AccessMode.OPEN_TO_ORG,
        baseline_role=ContentRole.EDITOR,
    )
    session.add_all([private, shared, org_wide, unreachable, trashed, peers])
    await session.flush()

    private_task = _task(private, member, "Private task")
    private_subtask = _task(private, member, "Private subtask")
    shared_task = _task(shared, member, "Shared task", assignee_ids=[str(member), str(peer)])
    trashed_project_task = _task(trashed, peer, "In the trashed project")
    kept_task = _task(peers, member, "Written for the peer", assignee_ids=[str(member)])
    loose_trash = _task(peers, member, "Trashed, nothing attached", is_deleted=True)
    logged_trash = _task(peers, member, "Trashed, time logged", is_deleted=True)
    parent_trash = _task(peers, member, "Trashed, has a subtask", is_deleted=True)
    session.add_all([
        private_task,
        shared_task,
        trashed_project_task,
        kept_task,
        loose_trash,
        logged_trash,
        parent_trash,
    ])
    await session.flush()
    private_subtask.parent_id = private_task.id
    child_of_trash = _task(peers, peer, "Subtask of the trashed parent", parent_id=parent_trash.id)
    session.add_all([private_subtask, child_of_trash])

    file = File(
        organization_id=access.org_id,
        owner_id=member,
        access_mode=AccessMode.OWNER_ONLY,
        filename="spec.png",
        original_filename="spec.png",
        mime_type="image/png",
        size_bytes=10,
        storage_key=f"itdb/{generate_id().hex}",
        storage_bucket="itdb",
    )
    session.add(file)
    await session.flush()
    period_start, period_end = period_for(_WORK_DAY, await load_time_policy(session, access.org_id))
    views = NS(
        private=_view(private, member, ProjectViewVisibility.SHARED),
        member_shared=_view(shared, member, ProjectViewVisibility.SHARED),
        member_personal=_view(shared, member, ProjectViewVisibility.PERSONAL),
        peer_personal=_view(shared, peer, ProjectViewVisibility.PERSONAL),
        in_peers_project=_view(peers, member, ProjectViewVisibility.SHARED),
    )
    session.add_all([
        *vars(views).values(),
        Sprint(project_id=private.id, organization_id=access.org_id, name="Sprint 1"),
        _grant(access, shared, peer, ContentRole.VIEWER),
        _grant(access, unreachable, access.ghost_id, ContentRole.ADMIN),
        _grant(access, unreachable, peer, ContentRole.BLOCKED),
        _grant(access, trashed, peer, ContentRole.EDITOR),
        _worklog(logged_trash, peer),
        # A closed period makes the ordinary permanent delete refuse.
        TimePeriod(
            organization_id=access.org_id,
            start_date=period_start,
            end_date=period_end,
            status=TimePeriodStatus.CLOSED,
        ),
        Comment(
            organization_id=access.org_id,
            content_type=ContentType.TASK,
            content_id=private_task.id,
            author_id=member,
            body="A note to self",
            anchor_type=CommentAnchorType.PAGE,
        ),
        RealtimeYjsSnapshot(
            content_type=ContentType.TASK,
            content_id=private_task.id,
            organization_id=access.org_id,
            state_vector=b"",
            updates=b"",
        ),
        Attachment(
            organization_id=access.org_id,
            file_id=file.id,
            source_file_id=file.id,
            content_type=ContentType.TASK,
            content_id=private_task.id,
            attached_by_user_id=member,
        ),
    ])
    # An erased account is inactive long before its content is settled.
    await session.execute(update(User).where(User.id == member).values(is_active=False))
    await session.commit()

    indexer = recording_indexer(engine)
    project_ops = ProjectOperations(session, storage, indexer)
    task_ops = TaskReader(session, storage, indexer)
    for project in (private, shared, org_wide, unreachable, peers):
        await project_ops._index_for_search(project)
    for task in (private_task, private_subtask, shared_task, kept_task):
        await task_ops._index_for_search(task)
    await session.commit()

    try:
        yield NS(
            engine=engine,
            storage=storage,
            file_key=file.storage_key,
            file_id=file.id,
            private=private.id,
            shared=shared.id,
            org_wide=org_wide.id,
            unreachable=unreachable.id,
            trashed=trashed.id,
            peers=peers.id,
            private_task=private_task.id,
            private_subtask=private_subtask.id,
            shared_task=shared_task.id,
            trashed_project_task=trashed_project_task.id,
            kept_task=kept_task.id,
            loose_trash=loose_trash.id,
            logged_trash=logged_trash.id,
            parent_trash=parent_trash.id,
            views=NS(**{name: view.id for name, view in vars(views).items()}),
        )
    finally:
        await session.rollback()
        org = access.org_id
        await session.execute(delete(Attachment).where(Attachment.organization_id == org))
        await session.execute(delete(File).where(File.organization_id == org))
        await session.execute(delete(Worklog).where(Worklog.organization_id == org))
        await session.execute(delete(TimePeriod).where(TimePeriod.organization_id == org))
        await session.execute(update(Task).where(Task.organization_id == org).values(parent_id=None))
        await session.commit()


async def _erase(session, access, world, *, organization_continues: bool = True) -> None:
    await erase_projects_content(
        session,
        ErasureScope(
            user_id=access.member_id,
            organization_id=access.org_id,
            organization_continues=organization_continues,
            delete_authored_content=False,
        ),
        ErasureServices(search_indexer=recording_indexer(world.engine), storage=world.storage),
    )


async def _count(session, model, *conditions) -> int:
    return (
        await session.execute(select(func.count()).select_from(model).where(*conditions))
    ).scalar_one()


async def _project_owner(session, project_id: UUID) -> UUID | None:
    return (
        await session.execute(select(Project.owner_id).where(Project.id == project_id))
    ).scalar_one_or_none()


async def _task_row(session, task_id: UUID) -> Task | None:
    return (
        await session.execute(
            select(Task).where(Task.id == task_id).execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()


async def _view_owner(session, view_id: str) -> UUID | None:
    return (
        await session.execute(select(ViewConfig.owner_id).where(ViewConfig.id == view_id))
    ).scalar_one_or_none()


class TestPrivateProjects:
    async def test_a_private_project_goes_with_everything_under_it(
        self, session, access, world
    ) -> None:
        await _erase(session, access, world)

        project_tasks = [world.private_task, world.private_subtask]
        remaining = {
            "project": await _count(session, Project, Project.id == world.private),
            "tasks": await _count(session, Task, Task.project_id == world.private),
            "views": await _count(session, ViewConfig, ViewConfig.project_id == world.private),
            "sprints": await _count(session, Sprint, Sprint.project_id == world.private),
            "comments": await _count(session, Comment, Comment.content_id.in_(project_tasks)),
            "snapshots": await _count(
                session, RealtimeYjsSnapshot, RealtimeYjsSnapshot.content_id.in_(project_tasks)
            ),
            "attachments": await _count(session, Attachment, Attachment.file_id == world.file_id),
            "files": await _count(session, File, File.id == world.file_id),
        }
        assert remaining == dict.fromkeys(remaining, 0)

    async def test_a_project_with_logged_time_stays_for_the_organization(
        self, session, access, world
    ) -> None:
        task = await _task_row(session, world.private_task)
        session.add(_worklog(task, access.member_id))
        await session.commit()
        locked = await SheetLocks(session).locked_periods_for_tasks(
            access.org_id, [world.private_task]
        )
        await session.rollback()
        assert locked

        await _erase(session, access, world)

        # Nobody can open it: it is still private and its owner is gone.
        assert await _project_owner(session, world.private) == access.member_id
        assert await _count(session, Worklog, Worklog.task_id == world.private_task) == 1

    async def test_its_copies_outside_the_database_are_removed(self, session, access, world) -> None:
        await _erase(session, access, world)

        assert world.file_key in world.storage.deleted
        assert world.engine.indexed(ContentType.PROJECT, world.private) is None
        assert world.engine.indexed(ContentType.TASK, world.private_task) is None
        assert world.engine.indexed(ContentType.TASK, world.private_subtask) is None

    async def test_a_failed_tag_projection_still_takes_it_out_of_search(
        self, session, access, world, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        async def unavailable(self, staged) -> list[UUID]:
            raise RuntimeError("tag projection unavailable")

        monkeypatch.setattr(TagOperations, "finish_unassign_all_after_commit", unavailable)

        await _erase(session, access, world)

        assert await _project_owner(session, world.private) is None
        assert world.engine.indexed(ContentType.PROJECT, world.private) is None
        assert world.engine.indexed(ContentType.TASK, world.private_task) is None
        assert world.engine.indexed(ContentType.TASK, world.private_subtask) is None
        assert await _task_row(session, world.loose_trash) is None

    async def test_the_audit_trail_records_the_removal_without_the_name(
        self, session, access, world
    ) -> None:
        await _erase(session, access, world)

        event = (
            await session.execute(
                select(AuditEvent).where(
                    AuditEvent.organization_id == access.org_id,
                    AuditEvent.resource_id == world.private,
                    AuditEvent.action == Action.PROJECT_PERMANENTLY_DELETED,
                )
            )
        ).scalar_one()
        assert event.actor_user_id == access.member_id
        assert event.details == {"reason": ERASURE_AUDIT_REASON}

    async def test_a_project_only_blocked_and_departed_people_were_named_on_is_destroyed(
        self, session, access, world
    ) -> None:
        await _erase(session, access, world)

        assert await _project_owner(session, world.unreachable) is None
        assert world.engine.indexed(ContentType.PROJECT, world.unreachable) is None

    async def test_a_trashed_project_is_destroyed_even_though_it_was_shared(
        self, session, access, world
    ) -> None:
        await _erase(session, access, world)

        assert await _project_owner(session, world.trashed) is None
        assert await _task_row(session, world.trashed_project_task) is None


class TestSharedProjects:
    async def test_a_shared_project_passes_to_the_member_who_already_had_access(
        self, session, access, world
    ) -> None:
        await _erase(session, access, world)

        assert await _project_owner(session, world.shared) == access.peer_id
        assert world.engine.indexed(ContentType.PROJECT, world.shared) is not None
        assert world.engine.indexed(ContentType.TASK, world.shared_task) is not None

    async def test_an_organization_wide_project_passes_to_the_organization_owner(
        self, session, access, world
    ) -> None:
        await _erase(session, access, world)

        assert await _project_owner(session, world.org_wide) == access.owner_id

    async def test_tasks_in_a_surviving_project_keep_their_author(
        self, session, access, world
    ) -> None:
        await _erase(session, access, world)

        shared_task = await _task_row(session, world.shared_task)
        kept_task = await _task_row(session, world.kept_task)
        assert shared_task is not None
        assert kept_task is not None
        assert (shared_task.owner_id, kept_task.owner_id) == (access.member_id, access.member_id)
        assert await _project_owner(session, world.peers) == access.peer_id

    async def test_shared_views_follow_the_project_and_personal_views_go(
        self, session, access, world
    ) -> None:
        await _erase(session, access, world)

        assert await _view_owner(session, world.views.member_shared) == access.peer_id
        assert await _view_owner(session, world.views.in_peers_project) == access.peer_id
        assert await _view_owner(session, world.views.member_personal) is None
        assert await _view_owner(session, world.views.peer_personal) == access.peer_id


class TestProjectsOthersStillReach:
    async def test_a_project_shared_only_with_a_locked_colleague_stays_without_a_new_owner(
        self, session, access, world
    ) -> None:
        await _lock(session, access.peer_id)
        session.add_all([
            _comment(access, ContentType.PROJECT, world.shared, access.peer_id),
            _comment(access, ContentType.TASK, world.shared_task, access.peer_id),
        ])
        await session.commit()

        await _erase(session, access, world)
        await _erase(session, access, world)

        assert await _project_owner(session, world.shared) == access.member_id
        assert await _count(session, ContentMember, ContentMember.content_id == world.shared) == 1
        assert await _task_row(session, world.shared_task) is not None
        commented = (world.shared, world.shared_task)
        assert await _count(session, Comment, Comment.content_id.in_(commented)) == 2
        assert await _view_owner(session, world.views.member_shared) == access.member_id
        assert await _view_owner(session, world.views.peer_personal) == access.peer_id
        assert world.engine.indexed(ContentType.PROJECT, world.shared) is not None
        assert world.engine.indexed(ContentType.TASK, world.shared_task) is not None
        # What nobody else reaches still goes.
        assert await _project_owner(session, world.private) is None
        assert await _project_owner(session, world.unreachable) is None

    async def test_a_project_lent_for_a_while_stays_with_its_old_owner(
        self, session, access, world
    ) -> None:
        lent = _project(access, access.member_id, "Lent", access_mode=AccessMode.EXPLICIT_MEMBERS)
        session.add(lent)
        await session.flush()
        session.add_all([
            _grant(
                access,
                lent,
                access.peer_id,
                ContentRole.ADMIN,
                expires_at=datetime.now(UTC) + timedelta(days=1),
            ),
            _task(lent, access.peer_id, "Written by the peer"),
        ])
        await session.commit()
        lent_id = lent.id

        await _erase(session, access, world)

        assert await _project_owner(session, lent_id) == access.member_id
        assert await _count(session, Task, Task.project_id == lent_id) == 1

    async def test_an_organization_wide_project_stays_when_the_organization_owner_is_locked(
        self, session, access, world
    ) -> None:
        await _lock(session, access.owner_id)

        await _erase(session, access, world)

        assert await _project_owner(session, world.org_wide) == access.member_id
        assert await _count(session, Project, Project.owner_id == access.owner_id) == 0


class TestAssignments:
    async def test_the_person_leaves_every_assignee_list(self, session, access, world) -> None:
        await _erase(session, access, world)

        shared_task = await _task_row(session, world.shared_task)
        kept_task = await _task_row(session, world.kept_task)
        assert shared_task is not None
        assert kept_task is not None
        assert shared_task.assignee_ids == [str(access.peer_id)]
        assert kept_task.assignee_ids == []
        assert world.engine.indexed(ContentType.TASK, world.shared_task) is not None
        assert world.engine.indexed(ContentType.TASK, world.kept_task) is not None

    async def test_open_clients_of_both_projects_hear_about_it(
        self, session, access, world, monkeypatch
    ) -> None:
        published = AsyncMock()
        monkeypatch.setattr(changes, "publish_content_access_changed", published)
        await _erase(session, access, world)

        shared_task = await _task_row(session, world.shared_task)
        kept_task = await _task_row(session, world.kept_task)
        told = {call.kwargs["content_id"] for call in published.await_args_list}
        assert {shared_task.project_id, kept_task.project_id} <= told


class TestTrashedTasks:
    async def test_a_trashed_task_nothing_hangs_off_is_destroyed(
        self, session, access, world
    ) -> None:
        await _erase(session, access, world)

        assert await _task_row(session, world.loose_trash) is None

    async def test_a_trashed_task_holding_other_peoples_records_stays(
        self, session, access, world
    ) -> None:
        await _erase(session, access, world)

        assert await _task_row(session, world.logged_trash) is not None
        assert await _task_row(session, world.parent_trash) is not None
        assert await _count(session, Worklog, Worklog.task_id == world.logged_trash) == 1


class TestEndedOrganization:
    async def test_every_owned_project_is_destroyed_without_a_successor(
        self, session, access, world
    ) -> None:
        await _erase(session, access, world, organization_continues=False)

        owned = (world.private, world.shared, world.org_wide, world.unreachable, world.trashed)
        assert await _count(session, Project, Project.id.in_(owned)) == 0
        assert await _count(session, Task, Task.id == world.shared_task) == 0
        assert await _count(session, Project, Project.owner_id == access.member_id) == 0
        # Other people's projects are not the person's to destroy.
        assert await _project_owner(session, world.peers) == access.peer_id
        assert await _task_row(session, world.kept_task) is not None


class TestRepeatedRuns:
    async def test_a_second_run_changes_nothing(self, session, access, world) -> None:
        async def state() -> dict[str, object]:
            projects = (
                await session.execute(
                    select(Project.id, Project.owner_id)
                    .where(Project.organization_id == access.org_id)
                    .order_by(Project.id)
                )
            ).all()
            tasks = (
                await session.execute(
                    select(Task.id, Task.owner_id, Task.assignee_ids)
                    .where(Task.organization_id == access.org_id)
                    .order_by(Task.id)
                )
            ).all()
            views = (
                await session.execute(
                    select(ViewConfig.id, ViewConfig.owner_id)
                    .where(ViewConfig.organization_id == access.org_id)
                    .order_by(ViewConfig.id)
                )
            ).all()
            return {
                "projects": [tuple(row) for row in projects],
                "tasks": [tuple(row) for row in tasks],
                "views": [tuple(row) for row in views],
                "documents": sorted(world.engine.documents),
                "storage": list(world.storage.deleted),
            }

        await _erase(session, access, world)
        first = await state()

        await _erase(session, access, world)

        assert await state() == first
