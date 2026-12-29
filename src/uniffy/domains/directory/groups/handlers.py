"""Groups service RPC handlers."""

from uuid import UUID

from connectrpc.code import Code
from connectrpc.errors import ConnectError
from connectrpc.request import RequestContext
from uniffy_proto.common.v1 import common_pb as common
from uniffy_proto.groups.v1 import groups_pb as pb

from uniffy.core.auth.principal import (
    current_user_id,
    resolve_organization_id,
)
from uniffy.core.converters import (
    group_info_to_proto,
    group_kind_from_proto,
    group_member_info_to_proto,
    group_role_from_proto,
)
from uniffy.core.errors import NotFoundError, ValidationError
from uniffy.core.lookup import MAX_LOOKUP_IDS, parse_lookup_ids
from uniffy.core.models.login.group import GroupKind
from uniffy.core.models.login.group_member import GroupRole
from uniffy.domains.directory.groups.converters import group_with_count_to_proto
from uniffy.domains.directory.groups.lifecycle import UNSET, GroupOperations
from uniffy.domains.directory.groups.members import GroupMemberOperations
from uniffy.infrastructure.database import open_session


class GroupsHandlers:
    """Handlers for GroupsService RPC methods."""

    async def list_groups(
        self,
        request: pb.ListGroupsRequest,
        ctx: RequestContext,
    ) -> pb.ListGroupsResponse:
        user_id = current_user_id()
        org_id = resolve_organization_id(request.organization_id)
        group_ids = parse_lookup_ids(request.group_ids, "group_ids")

        page = 1
        page_size = MAX_LOOKUP_IDS if group_ids else 20
        if request.has_field("pagination"):
            page = request.pagination.page or 1
            page_size = request.pagination.page_size or 20

        async with open_session() as session:
            ops = GroupOperations(session, self.search_indexer)
            groups_with_counts, total = await ops.list_in_organization(
                organization_id=org_id,
                actor_user_id=user_id,
                page=page,
                page_size=page_size,
                search=request.search if request.has_field("search") else None,
                include_private=(
                    request.include_private if request.has_field("include_private") else False
                ),
                group_ids=group_ids,
                kind=group_kind_from_proto(request.kind) if request.has_field("kind") else None,
            )

        return pb.ListGroupsResponse(
            groups=[group_with_count_to_proto(g, count) for g, count in groups_with_counts],
            pagination=common.PaginationResponse(
                page=page,
                page_size=page_size,
                total_count=total,
                total_pages=(total + page_size - 1) // page_size if page_size > 0 else 0,
            ),
        )

    async def get_group(
        self,
        request: pb.GetGroupRequest,
        ctx: RequestContext,
    ) -> pb.GetGroupResponse:
        user_id = current_user_id()
        org_id = resolve_organization_id(request.organization_id)
        group_id = UUID(request.group_id)

        async with open_session() as session:
            ops = GroupOperations(session, self.search_indexer)
            group = await ops.get_by_id(group_id, org_id, user_id)

        return pb.GetGroupResponse(group=group_info_to_proto(group))

    async def create_group(
        self,
        request: pb.CreateGroupRequest,
        ctx: RequestContext,
    ) -> pb.CreateGroupResponse:
        user_id = current_user_id()
        org_id = resolve_organization_id(request.organization_id)

        try:
            async with open_session() as session:
                ops = GroupOperations(session, self.search_indexer)
                group = await ops.create(
                    organization_id=org_id,
                    name=request.name,
                    created_by_user_id=user_id,
                    description=request.description if request.has_field("description") else None,
                    is_private=request.is_private,
                    kind=group_kind_from_proto(request.kind) or GroupKind.ACCESS,
                    parent_group_id=(
                        UUID(request.parent_group_id)
                        if request.has_field("parent_group_id")
                        else None
                    ),
                    lead_user_id=(
                        UUID(request.lead_user_id) if request.has_field("lead_user_id") else None
                    ),
                )
        except NotFoundError as e:
            raise ConnectError(Code.NOT_FOUND, str(e))
        except (ValidationError, ValueError) as e:
            raise ConnectError(Code.INVALID_ARGUMENT, str(e))

        return pb.CreateGroupResponse(group=group_info_to_proto(group))

    async def update_group(
        self,
        request: pb.UpdateGroupRequest,
        ctx: RequestContext,
    ) -> pb.UpdateGroupResponse:
        user_id = current_user_id()
        org_id = resolve_organization_id(request.organization_id)
        group_id = UUID(request.group_id)

        if request.clear_parent_group:
            parent_group_id: UUID | None | object = None
        elif request.has_field("parent_group_id"):
            parent_group_id = UUID(request.parent_group_id)
        else:
            parent_group_id = UNSET
        if request.clear_lead:
            lead_user_id: UUID | None | object = None
        elif request.has_field("lead_user_id"):
            lead_user_id = UUID(request.lead_user_id)
        else:
            lead_user_id = UNSET

        try:
            async with open_session() as session:
                ops = GroupOperations(session, self.search_indexer)
                group = await ops.update(
                    group_id=group_id,
                    organization_id=org_id,
                    actor_user_id=user_id,
                    name=request.name if request.has_field("name") else None,
                    description=request.description if request.has_field("description") else None,
                    is_private=request.is_private if request.has_field("is_private") else None,
                    kind=(
                        group_kind_from_proto(request.kind) if request.has_field("kind") else None
                    ),
                    parent_group_id=parent_group_id,
                    lead_user_id=lead_user_id,
                )
        except NotFoundError as e:
            raise ConnectError(Code.NOT_FOUND, str(e))
        except (ValidationError, ValueError) as e:
            raise ConnectError(Code.INVALID_ARGUMENT, str(e))

        return pb.UpdateGroupResponse(group=group_info_to_proto(group))

    async def delete_group(
        self,
        request: pb.DeleteGroupRequest,
        ctx: RequestContext,
    ) -> pb.DeleteGroupResponse:
        user_id = current_user_id()
        org_id = resolve_organization_id(request.organization_id)
        group_id = UUID(request.group_id)

        async with open_session() as session:
            ops = GroupOperations(session, self.search_indexer)
            await ops.delete(group_id, org_id, actor_user_id=user_id)

        return pb.DeleteGroupResponse(success=True)

    async def list_group_members(
        self,
        request: pb.ListGroupMembersRequest,
        ctx: RequestContext,
    ) -> pb.ListGroupMembersResponse:
        user_id = current_user_id()
        org_id = resolve_organization_id(request.organization_id)
        group_id = UUID(request.group_id)

        page = 1
        page_size = 20
        if request.has_field("pagination"):
            page = request.pagination.page or 1
            page_size = request.pagination.page_size or 20

        role_filter = None
        if request.has_field("role_filter"):
            role_filter = group_role_from_proto(request.role_filter)

        async with open_session() as session:
            ops = GroupMemberOperations(session, self.search_indexer)
            members, total = await ops.list_members(
                group_id=group_id,
                organization_id=org_id,
                actor_user_id=user_id,
                page=page,
                page_size=page_size,
                role_filter=role_filter,
            )

        return pb.ListGroupMembersResponse(
            members=[group_member_info_to_proto(u, m) for m, u in members],
            pagination=common.PaginationResponse(
                page=page,
                page_size=page_size,
                total_count=total,
                total_pages=(total + page_size - 1) // page_size if page_size > 0 else 0,
            ),
        )

    async def add_group_member(
        self,
        request: pb.AddGroupMemberRequest,
        ctx: RequestContext,
    ) -> pb.AddGroupMemberResponse:
        user_id = current_user_id()
        org_id = resolve_organization_id(request.organization_id)
        group_id = UUID(request.group_id)
        target_user_id = UUID(request.user_id)
        role = group_role_from_proto(request.role) or GroupRole.MEMBER

        async with open_session() as session:
            ops = GroupMemberOperations(session, self.search_indexer)
            membership = await ops.add_member(
                group_id=group_id,
                organization_id=org_id,
                user_id=target_user_id,
                actor_user_id=user_id,
                role=role,
            )
            _, user = await ops.get_member(group_id, org_id, target_user_id, user_id)

        return pb.AddGroupMemberResponse(member=group_member_info_to_proto(user, membership))

    async def update_group_member(
        self,
        request: pb.UpdateGroupMemberRequest,
        ctx: RequestContext,
    ) -> pb.UpdateGroupMemberResponse:
        user_id = current_user_id()
        org_id = resolve_organization_id(request.organization_id)
        group_id = UUID(request.group_id)
        target_user_id = UUID(request.user_id)
        role = group_role_from_proto(request.role)
        if role is None:
            raise ValidationError("role", "A group role is required")

        async with open_session() as session:
            ops = GroupMemberOperations(session, self.search_indexer)
            membership = await ops.update_member_role(
                group_id=group_id,
                organization_id=org_id,
                user_id=target_user_id,
                role=role,
                actor_user_id=user_id,
            )
            _, user = await ops.get_member(group_id, org_id, target_user_id, user_id)

        return pb.UpdateGroupMemberResponse(member=group_member_info_to_proto(user, membership))

    async def remove_group_member(
        self,
        request: pb.RemoveGroupMemberRequest,
        ctx: RequestContext,
    ) -> pb.RemoveGroupMemberResponse:
        user_id = current_user_id()
        org_id = resolve_organization_id(request.organization_id)
        group_id = UUID(request.group_id)
        target_user_id = UUID(request.user_id)

        async with open_session() as session:
            ops = GroupMemberOperations(session, self.search_indexer)
            await ops.remove_member(group_id, org_id, target_user_id, actor_user_id=user_id)

        return pb.RemoveGroupMemberResponse(success=True)

    async def get_user_groups(
        self,
        request: pb.GetUserGroupsRequest,
        ctx: RequestContext,
    ) -> pb.GetUserGroupsResponse:
        user_id = current_user_id()
        org_id = resolve_organization_id(request.organization_id)
        target_user_id = UUID(request.user_id)

        async with open_session() as session:
            ops = GroupMemberOperations(session, self.search_indexer)
            groups = await ops.get_user_groups(target_user_id, org_id, user_id)

        return pb.GetUserGroupsResponse(
            groups=[group_info_to_proto(g) for g in groups],
        )
