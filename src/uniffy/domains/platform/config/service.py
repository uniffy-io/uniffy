from connectrpc.request import RequestContext
from uniffy_proto.superadmin.v1.system_config_pb import (
    GetMfaPolicyRequest,
    GetMfaPolicyResponse,
    GetRealtimeBufferStatusRequest,
    GetRealtimeBufferStatusResponse,
    GetSystemConfigRequest,
    GetSystemConfigResponse,
    SetAccountDeletionGraceDaysRequest,
    SetAccountDeletionGraceDaysResponse,
    SetMfaPolicyRequest,
    SetMfaPolicyResponse,
    SetOrgCreationPolicyRequest,
    SetOrgCreationPolicyResponse,
    SetPublicRegistrationRequest,
    SetPublicRegistrationResponse,
)

from uniffy.core.realtime.buffer import UpdateBuffer
from uniffy.domains.platform.config.handlers import SystemConfigHandlers


class SystemConfigServiceImpl:
    def __init__(self, buffer: UpdateBuffer) -> None:
        self._handlers = SystemConfigHandlers(buffer)

    async def get_system_config(
        self,
        request: GetSystemConfigRequest,
        ctx: RequestContext,
    ) -> GetSystemConfigResponse:
        return await self._handlers.get_system_config(request, ctx)

    async def set_public_registration(
        self,
        request: SetPublicRegistrationRequest,
        ctx: RequestContext,
    ) -> SetPublicRegistrationResponse:
        return await self._handlers.set_public_registration(request, ctx)

    async def set_org_creation_policy(
        self,
        request: SetOrgCreationPolicyRequest,
        ctx: RequestContext,
    ) -> SetOrgCreationPolicyResponse:
        return await self._handlers.set_org_creation_policy(request, ctx)

    async def set_account_deletion_grace_days(
        self,
        request: SetAccountDeletionGraceDaysRequest,
        ctx: RequestContext,
    ) -> SetAccountDeletionGraceDaysResponse:
        return await self._handlers.set_account_deletion_grace_days(request, ctx)

    async def get_mfa_policy(
        self,
        request: GetMfaPolicyRequest,
        ctx: RequestContext,
    ) -> GetMfaPolicyResponse:
        return await self._handlers.get_mfa_policy(request, ctx)

    async def set_mfa_policy(
        self,
        request: SetMfaPolicyRequest,
        ctx: RequestContext,
    ) -> SetMfaPolicyResponse:
        return await self._handlers.set_mfa_policy(request, ctx)

    async def get_realtime_buffer_status(
        self,
        request: GetRealtimeBufferStatusRequest,
        ctx: RequestContext,
    ) -> GetRealtimeBufferStatusResponse:
        return await self._handlers.get_realtime_buffer_status(request, ctx)
