"""ConnectRPC service bindings for ``superadmin.v1`` directory services."""

from connectrpc.request import RequestContext
from uniffy_proto.superadmin.v1.system_directory_pb import (
    CancelUserDeletionRequest,
    CancelUserDeletionResponse,
    CreateOrganizationRequest,
    CreateOrganizationResponse,
    CreateUserRequest,
    CreateUserResponse,
    DeleteOrganizationRequest,
    DeleteOrganizationResponse,
    ForceLogoutUserRequest,
    ForceLogoutUserResponse,
    GetOrganizationRequest,
    GetOrganizationResponse,
    GetUserRequest,
    GetUserResponse,
    HoldUserDeletionRequest,
    HoldUserDeletionResponse,
    ListOrganizationsRequest,
    ListOrganizationsResponse,
    ListUsersRequest,
    ListUsersResponse,
    ReleaseUserDeletionRequest,
    ReleaseUserDeletionResponse,
    RestoreOrganizationRequest,
    RestoreOrganizationResponse,
    ScheduleUserDeletionRequest,
    ScheduleUserDeletionResponse,
    SetSystemAdminRequest,
    SetSystemAdminResponse,
    SuspendOrganizationRequest,
    SuspendOrganizationResponse,
    TransferOrganizationOwnershipRequest,
    TransferOrganizationOwnershipResponse,
    UnsuspendOrganizationRequest,
    UnsuspendOrganizationResponse,
    UpdateOrganizationRequest,
    UpdateOrganizationResponse,
    UpdateUserRequest,
    UpdateUserResponse,
)

from uniffy.core.search import SearchIndexer
from uniffy.domains.calls.lifecycle import CallRevocationLifecycle
from uniffy.domains.platform.directory.handlers import (
    SystemOrganizationsHandlers,
    SystemUsersHandlers,
)


class SystemOrganizationsServiceImpl:
    def __init__(
        self,
        search_indexer: SearchIndexer,
        call_lifecycle: CallRevocationLifecycle,
    ) -> None:
        self._handlers = SystemOrganizationsHandlers(search_indexer, call_lifecycle)

    async def list_organizations(
        self, request: ListOrganizationsRequest, ctx: RequestContext
    ) -> ListOrganizationsResponse:
        return await self._handlers.list_organizations(request, ctx)

    async def get_organization(
        self, request: GetOrganizationRequest, ctx: RequestContext
    ) -> GetOrganizationResponse:
        return await self._handlers.get_organization(request, ctx)

    async def create_organization(
        self, request: CreateOrganizationRequest, ctx: RequestContext
    ) -> CreateOrganizationResponse:
        return await self._handlers.create_organization(request, ctx)

    async def update_organization(
        self, request: UpdateOrganizationRequest, ctx: RequestContext
    ) -> UpdateOrganizationResponse:
        return await self._handlers.update_organization(request, ctx)

    async def suspend_organization(
        self, request: SuspendOrganizationRequest, ctx: RequestContext
    ) -> SuspendOrganizationResponse:
        return await self._handlers.suspend_organization(request, ctx)

    async def unsuspend_organization(
        self, request: UnsuspendOrganizationRequest, ctx: RequestContext
    ) -> UnsuspendOrganizationResponse:
        return await self._handlers.unsuspend_organization(request, ctx)

    async def delete_organization(
        self, request: DeleteOrganizationRequest, ctx: RequestContext
    ) -> DeleteOrganizationResponse:
        return await self._handlers.delete_organization(request, ctx)

    async def restore_organization(
        self, request: RestoreOrganizationRequest, ctx: RequestContext
    ) -> RestoreOrganizationResponse:
        return await self._handlers.restore_organization(request, ctx)

    async def transfer_organization_ownership(
        self, request: TransferOrganizationOwnershipRequest, ctx: RequestContext
    ) -> TransferOrganizationOwnershipResponse:
        return await self._handlers.transfer_organization_ownership(request, ctx)


class SystemUsersServiceImpl:
    def __init__(
        self,
        search_indexer: SearchIndexer,
        call_lifecycle: CallRevocationLifecycle,
    ) -> None:
        self._handlers = SystemUsersHandlers(search_indexer, call_lifecycle)

    async def list_users(self, request: ListUsersRequest, ctx: RequestContext) -> ListUsersResponse:
        return await self._handlers.list_users(request, ctx)

    async def get_user(self, request: GetUserRequest, ctx: RequestContext) -> GetUserResponse:
        return await self._handlers.get_user(request, ctx)

    async def create_user(
        self, request: CreateUserRequest, ctx: RequestContext
    ) -> CreateUserResponse:
        return await self._handlers.create_user(request, ctx)

    async def update_user(
        self, request: UpdateUserRequest, ctx: RequestContext
    ) -> UpdateUserResponse:
        return await self._handlers.update_user(request, ctx)

    async def force_logout_user(
        self, request: ForceLogoutUserRequest, ctx: RequestContext
    ) -> ForceLogoutUserResponse:
        return await self._handlers.force_logout_user(request, ctx)

    async def set_system_admin(
        self, request: SetSystemAdminRequest, ctx: RequestContext
    ) -> SetSystemAdminResponse:
        return await self._handlers.set_system_admin(request, ctx)

    async def schedule_user_deletion(
        self, request: ScheduleUserDeletionRequest, ctx: RequestContext
    ) -> ScheduleUserDeletionResponse:
        return await self._handlers.schedule_user_deletion(request, ctx)

    async def cancel_user_deletion(
        self, request: CancelUserDeletionRequest, ctx: RequestContext
    ) -> CancelUserDeletionResponse:
        return await self._handlers.cancel_user_deletion(request, ctx)

    async def hold_user_deletion(
        self, request: HoldUserDeletionRequest, ctx: RequestContext
    ) -> HoldUserDeletionResponse:
        return await self._handlers.hold_user_deletion(request, ctx)

    async def release_user_deletion(
        self, request: ReleaseUserDeletionRequest, ctx: RequestContext
    ) -> ReleaseUserDeletionResponse:
        return await self._handlers.release_user_deletion(request, ctx)
