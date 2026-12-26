"""Operator writes for deployment-wide platform flags."""

from __future__ import annotations

from dataclasses import dataclass
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.audit import write_audit_event
from uniffy.core.audit.actions import Action
from uniffy.core.config.account_deletion import (
    ACCOUNT_DELETION_GRACE_KEY,
    ACCOUNT_DELETION_NAMESPACE,
    MAX_ACCOUNT_DELETION_GRACE_DAYS,
    AccountDeletionGrace,
    resolve_account_deletion_grace,
    server_default_account_deletion_grace,
)
from uniffy.core.config.org_creation import (
    ORG_CREATION_KEY,
    ORG_CREATION_NAMESPACE,
    OrgCreationPolicy,
    OrgCreationState,
    resolve_org_creation,
)
from uniffy.core.config.registration import (
    PUBLIC_REGISTRATION_KEY,
    PUBLIC_REGISTRATION_NAMESPACE,
    PublicRegistrationState,
    resolve_public_registration,
)
from uniffy.core.config.settings import DeploymentSettingsOperations
from uniffy.core.errors import ValidationError
from uniffy.core.models.audit.event import AuditResourceType
from uniffy.domains.users.operations import UserOperations


@dataclass(frozen=True, slots=True)
class SystemConfigState:
    public_registration: PublicRegistrationState
    org_creation: OrgCreationState
    account_deletion_grace: AccountDeletionGrace
    account_deletion_grace_server_default: AccountDeletionGrace


class SystemConfigOperations:
    def __init__(self, session: AsyncSession) -> None:
        self._session = session
        self._user_ops = UserOperations(session)
        self._settings = DeploymentSettingsOperations(session)

    async def get_state(self, *, user_id: UUID) -> SystemConfigState:
        await self._user_ops.require_system_admin(user_id)
        return SystemConfigState(
            public_registration=await resolve_public_registration(self._session),
            org_creation=await resolve_org_creation(self._session),
            account_deletion_grace=await resolve_account_deletion_grace(self._session),
            account_deletion_grace_server_default=server_default_account_deletion_grace(),
        )

    async def set_public_registration(
        self,
        *,
        user_id: UUID,
        enabled: bool,
    ) -> SystemConfigState:
        await self._user_ops.require_system_admin(user_id)
        previous = await resolve_public_registration(self._session)
        await self._settings.set(
            namespace=PUBLIC_REGISTRATION_NAMESPACE,
            key=PUBLIC_REGISTRATION_KEY,
            value=bool(enabled),
            is_secret=False,
            updated_by_user_id=user_id,
        )
        await write_audit_event(
            self._session,
            organization_id=None,
            actor_user_id=user_id,
            action=Action.SYSTEM_PUBLIC_REGISTRATION_CHANGED,
            resource_type=AuditResourceType.SYSTEM_FLAG,
            resource_id=None,
            details={
                "key": PUBLIC_REGISTRATION_KEY,
                "previous_enabled": previous.enabled,
                "previous_source": previous.source.value,
                "new_enabled": bool(enabled),
            },
        )
        await self._session.commit()
        return await self.get_state(user_id=user_id)

    async def set_org_creation_policy(
        self,
        *,
        user_id: UUID,
        policy: OrgCreationPolicy,
    ) -> SystemConfigState:
        await self._user_ops.require_system_admin(user_id)
        previous = await resolve_org_creation(self._session)
        await self._settings.set(
            namespace=ORG_CREATION_NAMESPACE,
            key=ORG_CREATION_KEY,
            value=policy.value,
            is_secret=False,
            updated_by_user_id=user_id,
        )
        await write_audit_event(
            self._session,
            organization_id=None,
            actor_user_id=user_id,
            action=Action.SYSTEM_ORG_CREATION_CHANGED,
            resource_type=AuditResourceType.SYSTEM_FLAG,
            resource_id=None,
            details={
                "key": ORG_CREATION_KEY,
                "policy": policy.value,
                "previous_policy": previous.policy.value,
                "previous_source": previous.source.value,
            },
        )
        await self._session.commit()
        return await self.get_state(user_id=user_id)

    async def set_account_deletion_grace_days(
        self,
        *,
        user_id: UUID,
        days: int,
    ) -> SystemConfigState:
        """Deletions already scheduled keep the date their owner was told."""
        await self._user_ops.require_system_admin(user_id)
        if not 0 <= days <= MAX_ACCOUNT_DELETION_GRACE_DAYS:
            raise ValidationError("days", f"must be between 0 and {MAX_ACCOUNT_DELETION_GRACE_DAYS}")
        previous = await resolve_account_deletion_grace(self._session)
        await self._settings.set(
            namespace=ACCOUNT_DELETION_NAMESPACE,
            key=ACCOUNT_DELETION_GRACE_KEY,
            value=days,
            is_secret=False,
            updated_by_user_id=user_id,
        )
        await write_audit_event(
            self._session,
            organization_id=None,
            actor_user_id=user_id,
            action=Action.SYSTEM_ACCOUNT_DELETION_GRACE_CHANGED,
            resource_type=AuditResourceType.SYSTEM_FLAG,
            resource_id=None,
            details={
                "key": ACCOUNT_DELETION_GRACE_KEY,
                "days": days,
                "previous_days": previous.days,
                "previous_source": previous.source.value,
            },
        )
        await self._session.commit()
        return await self.get_state(user_id=user_id)

    async def reset_account_deletion_grace_days(self, *, user_id: UUID) -> SystemConfigState:
        """Drops the operator's value, so a change to the environment setting takes effect again."""
        await self._user_ops.require_system_admin(user_id)
        previous = await resolve_account_deletion_grace(self._session)
        removed = await self._settings.delete_key(
            namespace=ACCOUNT_DELETION_NAMESPACE, key=ACCOUNT_DELETION_GRACE_KEY
        )
        if removed:
            restored = server_default_account_deletion_grace()
            await write_audit_event(
                self._session,
                organization_id=None,
                actor_user_id=user_id,
                action=Action.SYSTEM_ACCOUNT_DELETION_GRACE_CHANGED,
                resource_type=AuditResourceType.SYSTEM_FLAG,
                resource_id=None,
                details={
                    "key": ACCOUNT_DELETION_GRACE_KEY,
                    "days": restored.days,
                    "source": restored.source.value,
                    "previous_days": previous.days,
                    "previous_source": previous.source.value,
                },
            )
        await self._session.commit()
        return await self.get_state(user_id=user_id)
