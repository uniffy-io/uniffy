from __future__ import annotations

from connectrpc.code import Code
from connectrpc.errors import ConnectError
from connectrpc.request import RequestContext
from loguru import logger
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
from uniffy_proto.superadmin.v1.system_config_pb import (
    MfaPolicy as MfaPolicyProto,
)

from uniffy.core.auth.principal import current_user_id
from uniffy.core.errors import NotFoundError, PermissionDeniedError, ValidationError
from uniffy.core.realtime.buffer import UpdateBuffer
from uniffy.domains.auth.mfa.policy import MfaDeploymentPolicy, MfaPolicyOperations
from uniffy.domains.platform.config.converters import (
    config_to_proto,
    org_creation_policy_from_proto,
    realtime_buffer_to_proto,
)
from uniffy.domains.platform.config.operations import SystemConfigOperations
from uniffy.domains.platform.config.realtime import RealtimeBufferOperations
from uniffy.domains.users.operations import UserOperations
from uniffy.infrastructure.database import open_session

logger = logger.bind(component="platform.config.handlers")


def _map_domain_error(exc: Exception) -> ConnectError:
    if isinstance(exc, PermissionDeniedError):
        return ConnectError(Code.PERMISSION_DENIED, str(exc))
    if isinstance(exc, NotFoundError):
        return ConnectError(Code.NOT_FOUND, str(exc))
    if isinstance(exc, ValidationError):
        return ConnectError(Code.INVALID_ARGUMENT, str(exc))
    if isinstance(exc, ValueError):
        return ConnectError(Code.INVALID_ARGUMENT, str(exc))
    logger.exception("Unhandled error in SystemConfigService handler")
    return ConnectError(Code.INTERNAL, "Internal server error")


class SystemConfigHandlers:
    def __init__(self, buffer: UpdateBuffer) -> None:
        self._buffer = buffer

    async def get_system_config(
        self,
        request: GetSystemConfigRequest,
        ctx: RequestContext,
    ) -> GetSystemConfigResponse:
        del request
        user_id = current_user_id()
        try:
            async with open_session() as session:
                state = await SystemConfigOperations(session).get_state(user_id=user_id)
        except ConnectError:
            raise
        except Exception as exc:
            raise _map_domain_error(exc) from exc
        return GetSystemConfigResponse(config=config_to_proto(state))

    async def set_public_registration(
        self,
        request: SetPublicRegistrationRequest,
        ctx: RequestContext,
    ) -> SetPublicRegistrationResponse:
        user_id = current_user_id()
        try:
            async with open_session() as session:
                state = await SystemConfigOperations(session).set_public_registration(
                    user_id=user_id,
                    enabled=request.enabled,
                )
        except ConnectError:
            raise
        except Exception as exc:
            raise _map_domain_error(exc) from exc
        return SetPublicRegistrationResponse(config=config_to_proto(state))

    async def set_org_creation_policy(
        self,
        request: SetOrgCreationPolicyRequest,
        ctx: RequestContext,
    ) -> SetOrgCreationPolicyResponse:
        user_id = current_user_id()
        policy = org_creation_policy_from_proto(request.policy)
        if policy is None:
            raise ConnectError(Code.INVALID_ARGUMENT, "policy is required")
        try:
            async with open_session() as session:
                state = await SystemConfigOperations(session).set_org_creation_policy(
                    user_id=user_id,
                    policy=policy,
                )
        except ConnectError:
            raise
        except Exception as exc:
            raise _map_domain_error(exc) from exc
        return SetOrgCreationPolicyResponse(config=config_to_proto(state))

    async def set_account_deletion_grace_days(
        self,
        request: SetAccountDeletionGraceDaysRequest,
        ctx: RequestContext,
    ) -> SetAccountDeletionGraceDaysResponse:
        user_id = current_user_id()
        if request.has_field("days") == request.use_server_default:
            raise ConnectError(
                Code.INVALID_ARGUMENT, "set either days or use_server_default, not both"
            )
        try:
            async with open_session() as session:
                operations = SystemConfigOperations(session)
                if request.use_server_default:
                    state = await operations.reset_account_deletion_grace_days(user_id=user_id)
                else:
                    state = await operations.set_account_deletion_grace_days(
                        user_id=user_id,
                        days=request.days,
                    )
        except ConnectError:
            raise
        except Exception as exc:
            raise _map_domain_error(exc) from exc
        return SetAccountDeletionGraceDaysResponse(config=config_to_proto(state))

    async def get_mfa_policy(
        self,
        request: GetMfaPolicyRequest,
        ctx: RequestContext,
    ) -> GetMfaPolicyResponse:
        del request
        user_id = current_user_id()
        try:
            async with open_session() as session:
                await UserOperations(session).require_system_admin(user_id)
                policy = await MfaPolicyOperations(session).get()
        except ConnectError:
            raise
        except Exception as exc:
            raise _map_domain_error(exc) from exc
        return GetMfaPolicyResponse(policy=_mfa_to_proto(policy))

    async def set_mfa_policy(
        self,
        request: SetMfaPolicyRequest,
        ctx: RequestContext,
    ) -> SetMfaPolicyResponse:
        user_id = current_user_id()
        try:
            async with open_session() as session:
                await UserOperations(session).require_system_admin(user_id)
                ops = MfaPolicyOperations(session)
                policy = await ops.set_required_for_system_admins(
                    required=request.required_for_system_admins,
                    actor_user_id=user_id,
                )
        except ConnectError:
            raise
        except Exception as exc:
            raise _map_domain_error(exc) from exc
        return SetMfaPolicyResponse(policy=_mfa_to_proto(policy))

    async def get_realtime_buffer_status(
        self,
        request: GetRealtimeBufferStatusRequest,
        ctx: RequestContext,
    ) -> GetRealtimeBufferStatusResponse:
        del request
        user_id = current_user_id()
        try:
            async with open_session() as session:
                status = await RealtimeBufferOperations(session, self._buffer).get_status(
                    user_id=user_id
                )
        except ConnectError:
            raise
        except Exception as exc:
            raise _map_domain_error(exc) from exc
        return GetRealtimeBufferStatusResponse(status=realtime_buffer_to_proto(status))


def _mfa_to_proto(policy: MfaDeploymentPolicy) -> MfaPolicyProto:
    return MfaPolicyProto(
        required_for_system_admins=policy.required_for_system_admins,
    )
