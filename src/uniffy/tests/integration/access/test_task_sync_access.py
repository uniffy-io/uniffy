"""Syncing a project and hearing that it changed both need live access to it, on every call.

Org owners and admins are ordinary members here, and a cursor is not a grant: it was taken while
the person had access and gives nothing once that ended.
"""

import asyncio
from datetime import UTC, datetime

import pytest
import pytest_asyncio
from connectrpc.code import Code
from connectrpc.errors import ConnectError
from sqlalchemy import delete, update

from uniffy.core.converters.common_proto import content_type_to_proto
from uniffy.core.events.realtime import ContentAccessAction
from uniffy.core.models.login.organization_member import OrganizationMember
from uniffy.core.models.login.user import User
from uniffy.core.models.permissions.content_member import ContentMember
from uniffy.core.models.projects.project import Project
from uniffy.core.types import AccessMode, ContentRole, ContentType, SubjectType
from uniffy.domains.notifications.content import project_access_change
from uniffy.infrastructure.database import open_session
from uniffy.tests.integration.projects.synced_project import (
    SyncedProject,
    create_synced_project,
)

pytestmark = pytest.mark.asyncio(loop_scope="session")


@pytest_asyncio.fixture(loop_scope="session")
async def private(session, access, buffer) -> SyncedProject:
    project = await create_synced_project(
        session,
        access.org_id,
        access.member_id,
        buffer,
        access_mode=AccessMode.EXPLICIT_MEMBERS,
    )
    await project.create("Merger plan")
    return project


@pytest_asyncio.fixture(loop_scope="session")
async def open_project(session, access, buffer) -> SyncedProject:
    project = await create_synced_project(session, access.org_id, access.member_id, buffer)
    await project.create("Lunch menu")
    return project


async def _grant(session, project: SyncedProject, user_id, role: ContentRole) -> None:
    session.add(
        ContentMember(
            organization_id=project.organization_id,
            content_type=ContentType.PROJECT,
            content_id=project.project_id,
            subject_type=SubjectType.USER,
            subject_id=user_id,
            role=role,
            added_by_user_id=project.owner_id,
        )
    )
    await session.commit()


async def _refused(client) -> None:
    with pytest.raises(ConnectError) as refused:
        await client.call()
    assert refused.value.code in {Code.PERMISSION_DENIED, Code.NOT_FOUND}
    assert "Merger" not in refused.value.message and "Lunch" not in refused.value.message


async def _hears_of_changes(project: SyncedProject, user_id) -> bool:
    payload = {
        "content_type": content_type_to_proto(ContentType.PROJECT),
        "content_id": str(project.project_id),
        "action": ContentAccessAction.TASKS_CHANGED,
        "organization_id": str(project.organization_id),
    }
    event = await project_access_change(payload, user_id, project.organization_id, open_session)
    return event is not None


async def test_an_org_owner_or_admin_without_a_grant_gets_nothing(access, private) -> None:
    for user_id in (access.admin_id, access.owner_id):
        await _refused(private.client(user_id))
        assert not await _hears_of_changes(private, user_id)
    assert await _hears_of_changes(private, access.member_id)


async def test_a_deactivated_member_and_an_outsider_get_nothing(access, open_project) -> None:
    for user_id in (access.ghost_id, access.outsider_id):
        await _refused(open_project.client(user_id))
        assert not await _hears_of_changes(open_project, user_id)
    assert await _hears_of_changes(open_project, access.peer_id)


async def _remove_member(session, access, project) -> None:
    await session.execute(
        delete(OrganizationMember).where(
            OrganizationMember.user_id == access.peer_id,
            OrganizationMember.organization_id == access.org_id,
        )
    )


async def _deactivate_membership(session, access, project) -> None:
    await session.execute(
        update(OrganizationMember)
        .where(
            OrganizationMember.user_id == access.peer_id,
            OrganizationMember.organization_id == access.org_id,
        )
        .values(is_active=False)
    )


async def _deactivate_account(session, access, project) -> None:
    await session.execute(update(User).where(User.id == access.peer_id).values(is_active=False))


async def _block(session, access, project) -> None:
    session.add(
        ContentMember(
            organization_id=access.org_id,
            content_type=ContentType.PROJECT,
            content_id=project.project_id,
            subject_type=SubjectType.USER,
            subject_id=access.peer_id,
            role=ContentRole.BLOCKED,
            added_by_user_id=project.owner_id,
        )
    )


async def _make_private(session, access, project) -> None:
    await session.execute(
        update(Project)
        .where(Project.id == project.project_id)
        .values(access_mode=AccessMode.OWNER_ONLY, baseline_role=None)
    )


async def _trash_project(session, access, project) -> None:
    await session.execute(
        update(Project)
        .where(Project.id == project.project_id)
        .values(is_deleted=True, deleted_at=datetime.now(UTC))
    )


@pytest.mark.parametrize(
    "revoke",
    [
        _remove_member,
        _deactivate_membership,
        _deactivate_account,
        _block,
        _make_private,
        _trash_project,
    ],
)
@pytest.mark.parametrize("mid_snapshot", [False, True], ids=["delta", "snapshot"])
async def test_a_cursor_taken_before_access_ended_gives_nothing_after(
    session, access, open_project, revoke, mid_snapshot
) -> None:
    await open_project.create("Second")
    client = open_project.client(access.peer_id)
    if mid_snapshot:
        assert (await client.page(limit=1)).has_more
    else:
        await client.sync()
    assert await _hears_of_changes(open_project, access.peer_id)

    await revoke(session, access, open_project)
    await session.commit()

    await _refused(client)
    await _refused(open_project.client(access.peer_id))
    assert not await _hears_of_changes(open_project, access.peer_id)


async def test_an_expired_or_removed_grant_ends_the_sync(session, access, private) -> None:
    await _grant(session, private, access.peer_id, ContentRole.VIEWER)
    client = private.client(access.peer_id)
    await client.sync()
    assert client.titles == ["Merger plan"]
    grant = (
        ContentMember.content_id == private.project_id,
        ContentMember.subject_id == access.peer_id,
    )

    await session.execute(
        update(ContentMember).where(*grant).values(expires_at=datetime(2020, 1, 1, tzinfo=UTC))
    )
    await session.commit()
    await _refused(client)
    assert not await _hears_of_changes(private, access.peer_id)

    await session.execute(delete(ContentMember).where(*grant))
    await session.commit()
    await _refused(client)


async def test_another_organization_cannot_name_the_project(access, open_project) -> None:
    client = open_project.client(access.outsider_id)
    client.organization_id = access.other_org_id
    await _refused(client)


async def test_streams_waiting_on_one_change_share_the_access_read(access, open_project) -> None:
    reads = 0

    def counted():
        nonlocal reads
        reads += 1
        return open_session()

    payload = {
        "content_type": content_type_to_proto(ContentType.PROJECT),
        "content_id": str(open_project.project_id),
        "action": ContentAccessAction.TASKS_CHANGED,
    }
    everyone = [access.member_id, access.peer_id, access.admin_id, access.owner_id] * 25
    everyone += [access.ghost_id, access.outsider_id]

    events = await asyncio.gather(
        *(project_access_change(payload, user, access.org_id, counted) for user in everyone)
    )

    assert [event is not None for event in events] == [True] * 100 + [False, False]
    assert reads <= 2
