"""ListMembers and ListGroups by id: a client resolves only what its plain lists would show it."""

from types import SimpleNamespace as NS
from unittest.mock import MagicMock
from uuid import UUID

import pytest
from connectrpc.code import Code
from connectrpc.errors import ConnectError
from uniffy_proto.common.v1.common_pb import PaginationRequest
from uniffy_proto.groups.v1.groups_pb import ListGroupsRequest
from uniffy_proto.organizations.v1.organizations_pb import ListMembersRequest

from uniffy.core.lookup import MAX_LOOKUP_IDS
from uniffy.core.models.login.group import Group, GroupKind
from uniffy.core.models.login.organization_member import OrganizationMember, OrganizationRole
from uniffy.core.models.login.user import User
from uniffy.core.types import generate_id
from uniffy.domains.directory.groups.service import GroupsServiceImpl
from uniffy.domains.organizations.service import OrganizationsServiceImpl
from uniffy.tests.integration.access.rpc_calls import call_rpc

pytestmark = pytest.mark.asyncio(loop_scope="session")


async def _members(access: NS, actor_id: UUID, user_ids: list, **fields) -> list[str]:
    response = await call_rpc(
        OrganizationsServiceImpl(MagicMock(), MagicMock()).list_members,
        ListMembersRequest(
            organization_id=str(access.org_id), user_ids=[str(i) for i in user_ids], **fields
        ),
        user_id=actor_id,
        organization_id=access.org_id,
    )
    assert response.pagination.total_count >= len(response.members)
    return sorted(member.user_id for member in response.members)


async def _groups(access: NS, actor_id: UUID, group_ids: list, **fields) -> list[str]:
    response = await call_rpc(
        GroupsServiceImpl(MagicMock()).list_groups,
        ListGroupsRequest(
            organization_id=str(access.org_id), group_ids=[str(i) for i in group_ids], **fields
        ),
        user_id=actor_id,
        organization_id=access.org_id,
    )
    assert response.pagination.total_count == len(response.groups)
    return sorted(group.id for group in response.groups)


def _ids(*values: UUID) -> list[str]:
    return sorted(str(value) for value in values)


class TestMembersById:
    async def test_returns_the_active_members_among_the_ids(self, access) -> None:
        asked = [
            access.peer_id,
            access.admin_id,
            access.peer_id,
            access.ghost_id,
            access.outsider_id,
            access.access_group_id,
            generate_id(),
        ]
        assert await _members(access, access.member_id, asked) == _ids(
            access.peer_id, access.admin_id
        )

    async def test_ids_that_match_nobody_are_not_an_error(self, access) -> None:
        assert await _members(access, access.member_id, [generate_id()]) == []

    async def test_a_request_without_a_page_answers_every_id(self, session, access) -> None:
        # One more than the page a plain list answers with.
        crowd = [
            User(
                email=f"ita-crowd-{number}-{access.org_id}@test.local",
                username=f"ita-crowd-{number}-{access.org_id}",
                full_name="Crowd Tester",
                hashed_password="x",
            )
            for number in range(51)
        ]
        access.user_ids.extend(user.id for user in crowd)
        session.add_all(crowd)
        await session.flush()
        session.add_all(
            OrganizationMember(
                user_id=user.id, organization_id=access.org_id, role=OrganizationRole.MEMBER
            )
            for user in crowd
        )
        await session.commit()
        asked = [user.id for user in crowd]
        assert await _members(access, access.member_id, asked) == _ids(*asked)

    async def test_the_ids_narrow_a_search(self, access) -> None:
        asked = [access.peer_id, access.admin_id]
        assert await _members(access, access.member_id, asked, search="peer") == _ids(access.peer_id)

    async def test_deactivated_people_stay_an_admin_request(self, access) -> None:
        with pytest.raises(ConnectError) as refused:
            await _members(access, access.member_id, [access.ghost_id], include_inactive=True)
        assert refused.value.code is Code.PERMISSION_DENIED
        found = await _members(access, access.admin_id, [access.ghost_id], include_inactive=True)
        assert found == _ids(access.ghost_id)

    @pytest.mark.parametrize("actor", ["ghost_id", "outsider_id"])
    async def test_a_caller_without_active_membership_is_refused(self, access, actor) -> None:
        with pytest.raises(ConnectError) as refused:
            await _members(access, getattr(access, actor), [access.peer_id])
        assert refused.value.code is Code.PERMISSION_DENIED

    async def test_too_many_or_malformed_ids_are_refused(self, access) -> None:
        for asked in ([generate_id() for _ in range(MAX_LOOKUP_IDS + 1)], ["not-an-id"]):
            with pytest.raises(ConnectError) as refused:
                await _members(access, access.member_id, asked)
            assert refused.value.code is Code.INVALID_ARGUMENT


class TestGroupsById:
    async def test_a_private_group_answers_only_its_members(self, access) -> None:
        asked = [access.private_group_id, access.team_id]
        assert await _groups(access, access.member_id, asked) == _ids(*asked)
        for actor_id in (access.peer_id, access.admin_id):
            assert await _groups(access, actor_id, asked) == _ids(access.team_id)

    async def test_private_groups_stay_an_admin_request(self, access) -> None:
        asked = [access.private_group_id]
        with pytest.raises(ConnectError) as refused:
            await _groups(access, access.peer_id, asked, include_private=True)
        assert refused.value.code is Code.PERMISSION_DENIED
        assert await _groups(access, access.admin_id, asked, include_private=True) == _ids(*asked)

    async def test_another_organization_and_unknown_ids_are_left_out(self, session, access) -> None:
        foreign = Group(
            organization_id=access.other_org_id,
            name="Elsewhere",
            slug="elsewhere",
            kind=GroupKind.TEAM,
            created_by_user_id=access.outsider_id,
        )
        session.add(foreign)
        await session.commit()
        asked = [foreign.id, generate_id(), access.member_id, access.access_group_id]
        assert await _groups(access, access.member_id, asked) == _ids(access.access_group_id)

    async def test_a_request_without_a_page_answers_every_id(self, session, access) -> None:
        # One more than the page a plain list answers with.
        crowd = [
            Group(
                organization_id=access.org_id,
                name=f"Crowd {number:02}",
                slug=f"crowd-{number:02}",
                kind=GroupKind.ACCESS,
                created_by_user_id=access.owner_id,
            )
            for number in range(21)
        ]
        session.add_all(crowd)
        await session.commit()
        asked = [group.id for group in crowd]
        assert await _groups(access, access.member_id, asked) == _ids(*asked)

    async def test_the_page_a_caller_names_still_counts(self, access) -> None:
        response = await call_rpc(
            GroupsServiceImpl(MagicMock()).list_groups,
            ListGroupsRequest(
                organization_id=str(access.org_id),
                group_ids=[str(access.team_id), str(access.access_group_id)],
                pagination=PaginationRequest(page=1, page_size=1),
            ),
            user_id=access.member_id,
            organization_id=access.org_id,
        )
        assert (len(response.groups), response.pagination.total_count) == (1, 2)

    async def test_a_caller_without_active_membership_is_refused(self, access) -> None:
        with pytest.raises(ConnectError) as refused:
            await _groups(access, access.ghost_id, [access.team_id])
        assert refused.value.code is Code.PERMISSION_DENIED

    async def test_too_many_or_malformed_ids_are_refused(self, access) -> None:
        for asked in ([generate_id() for _ in range(MAX_LOOKUP_IDS + 1)], ["not-an-id"]):
            with pytest.raises(ConnectError) as refused:
                await _groups(access, access.member_id, asked)
            assert refused.value.code is Code.INVALID_ARGUMENT
