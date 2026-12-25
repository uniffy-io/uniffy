"""Scheduling, cancelling and holding the erasure of someone else's account as an operator."""

from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.errors import PermissionDeniedError
from uniffy.domains.auth.reauth import verify_reauthentication
from uniffy.domains.calls.lifecycle import CallRevocationLifecycle
from uniffy.domains.platform.directory.operations import (
    PlatformDirectoryOperations,
    PlatformUserDetail,
)
from uniffy.domains.platform.directory.throttle import check_operator_mutation, required_reason
from uniffy.domains.users.deletion.holds import hold_account_deletion, release_account_deletion
from uniffy.domains.users.deletion.operations import AccountDeletionOperations
from uniffy.domains.users.operations import UserOperations


class PlatformAccountDeletionOperations:
    def __init__(self, session: AsyncSession, call_lifecycle: CallRevocationLifecycle) -> None:
        self._session = session
        self._call_lifecycle = call_lifecycle
        self._user_ops = UserOperations(session)
        self._deletions = AccountDeletionOperations(session, call_lifecycle)
        self._directory = PlatformDirectoryOperations(session, call_lifecycle)

    async def schedule_user_deletion(
        self,
        *,
        user_id: UUID,
        target_user_id: UUID,
        reason: str,
        skip_grace: bool,
        delete_authored_content: bool,
        password: str | None = None,
        second_factor_code: str | None = None,
        second_factor_method: str | None = None,
    ) -> PlatformUserDetail:
        """For erasure requests that reach the operator outside the app."""
        operator = await self._user_ops.require_system_admin(user_id)
        await check_operator_mutation(user_id, "schedule_user_deletion", "account deletions")
        reason = required_reason(reason)
        # Self-deletion goes through the account settings, where it is re-authenticated.
        if target_user_id == user_id:
            raise PermissionDeniedError("Cannot schedule your own account for deletion here")
        if skip_grace:
            # Without a grace period nobody can take the erasure back, so a signed-in session
            # alone does not authorize it: the operator proves the account again.
            await verify_reauthentication(
                self._session,
                operator,
                password=password or "",
                second_factor_code=second_factor_code,
                second_factor_method=second_factor_method,
                call_lifecycle=self._call_lifecycle,
            )

        await self._deletions.schedule_for_user(
            target_user_id,
            operator_user_id=user_id,
            reason=reason,
            skip_grace=skip_grace,
            delete_authored_content=delete_authored_content,
        )
        return await self._directory.get_user(user_id=user_id, target_user_id=target_user_id)

    async def cancel_user_deletion(
        self, *, user_id: UUID, target_user_id: UUID, reason: str
    ) -> PlatformUserDetail:
        await self._user_ops.require_system_admin(user_id)
        await check_operator_mutation(
            user_id, "cancel_user_deletion", "account deletion cancellations"
        )
        await self._deletions.cancel(
            target_user_id,
            actor_user_id=user_id,
            by_operator=True,
            reason=required_reason(reason),
        )
        return await self._directory.get_user(user_id=user_id, target_user_id=target_user_id)

    async def hold_user_deletion(
        self, *, user_id: UUID, target_user_id: UUID, reason: str
    ) -> PlatformUserDetail:
        await self._user_ops.require_system_admin(user_id)
        await check_operator_mutation(user_id, "hold_user_deletion", "account deletion holds")
        reason = required_reason(reason)
        self._require_someone_else(user_id, target_user_id)
        await hold_account_deletion(
            self._session, target_user_id, operator_user_id=user_id, reason=reason
        )
        return await self._directory.get_user(user_id=user_id, target_user_id=target_user_id)

    async def release_user_deletion(
        self, *, user_id: UUID, target_user_id: UUID, reason: str
    ) -> PlatformUserDetail:
        await self._user_ops.require_system_admin(user_id)
        await check_operator_mutation(user_id, "release_user_deletion", "account deletion releases")
        reason = required_reason(reason)
        self._require_someone_else(user_id, target_user_id)
        await release_account_deletion(
            self._session, target_user_id, operator_user_id=user_id, reason=reason
        )
        return await self._directory.get_user(user_id=user_id, target_user_id=target_user_id)

    @staticmethod
    def _require_someone_else(user_id: UUID, target_user_id: UUID) -> None:
        """A hold preserves evidence, so the person it may concern does not decide about it."""
        if target_user_id == user_id:
            raise PermissionDeniedError("Cannot hold or release the deletion of your own account")
