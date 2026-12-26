"""Giving an organization a new owner when its owner cannot do it."""

from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.errors import PermissionDeniedError
from uniffy.domains.auth.reauth import verify_reauthentication
from uniffy.domains.calls.lifecycle import CallRevocationLifecycle
from uniffy.domains.organizations.lifecycle import transfer_ownership_by_operator
from uniffy.domains.platform.directory.operations import (
    PlatformDirectoryOperations,
    PlatformOrgDetail,
)
from uniffy.domains.platform.directory.throttle import check_operator_mutation, required_reason
from uniffy.domains.users.operations import UserOperations


class PlatformOwnershipOperations:
    def __init__(self, session: AsyncSession, call_lifecycle: CallRevocationLifecycle) -> None:
        self._session = session
        self._call_lifecycle = call_lifecycle
        self._user_ops = UserOperations(session)
        self._directory = PlatformDirectoryOperations(session, call_lifecycle)

    async def transfer_organization_ownership(
        self,
        *,
        user_id: UUID,
        organization_id: UUID,
        new_owner_user_id: UUID,
        reason: str,
        password: str,
        second_factor_code: str | None = None,
        second_factor_method: str | None = None,
    ) -> PlatformOrgDetail:
        """The way out for an owner who lost their account or whose organization is suspended."""
        operator = await self._user_ops.require_system_admin(user_id)
        await check_operator_mutation(user_id, "transfer_ownership", "ownership transfers")
        reason = required_reason(reason)
        if new_owner_user_id == user_id:
            raise PermissionDeniedError("Cannot make your own account the owner here")
        await verify_reauthentication(
            self._session,
            operator,
            password=password,
            second_factor_code=second_factor_code,
            second_factor_method=second_factor_method,
            call_lifecycle=self._call_lifecycle,
        )
        await transfer_ownership_by_operator(
            self._session,
            operator_user_id=user_id,
            org_id=organization_id,
            new_owner_user_id=new_owner_user_id,
            reason=reason,
        )
        return await self._directory.get_organization(
            user_id=user_id, organization_id=organization_id
        )
