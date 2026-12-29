"""The per-user seed that wraps the key of everything clients store on that person's devices."""

import os
from dataclasses import dataclass
from enum import StrEnum
from uuid import UUID

from loguru import logger
from sqlalchemy import and_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.audit import write_audit_event
from uniffy.core.audit.actions import Action
from uniffy.core.auth.identity import get_user_by_id
from uniffy.core.errors import NotFoundError, PermissionDeniedError
from uniffy.core.events.realtime import publish_storage_key_changed
from uniffy.core.models.audit.event import AuditResourceType
from uniffy.core.models.login.organization_member import OrganizationMember
from uniffy.core.models.login.user import User
from uniffy.core.models.login.user_session import UserSession
from uniffy.domains.auth.administration import require_member_administrator

logger = logger.bind(component="auth.storage_key")

_ROTATE_ACTION = "rotate_cache_key_seed"
_SEED_BYTES = 32


class RotationInitiator(StrEnum):
    SELF = "self"
    ORGANIZATION_ADMIN = "organization_admin"
    PLATFORM_ADMIN = "platform_admin"


@dataclass(frozen=True)
class OrganizationSeed:
    organization_id: UUID
    seed: bytes
    version: int


@dataclass(frozen=True)
class DeviceSeeds:
    current: bytes
    replaced: bytes | None
    """The seed the asking session replaced itself, so what it stored under that one can stay."""
    organizations: list[OrganizationSeed]
    """Past memberships count too: unsynced edits wait on the device until access is back."""


async def stage_cache_key_seed_rotation(
    session: AsyncSession, user_id: UUID, *, kept_session_id: UUID | None = None
) -> bytes:
    """Only `kept_session_id` can learn the old seed afterwards; without it no session can."""
    old_seed = await session.scalar(
        select(User.cache_key_seed).where(User.id == user_id).with_for_update(key_share=True)
    )
    if old_seed is None:
        raise NotFoundError("User", str(user_id))
    seed = os.urandom(_SEED_BYTES)
    await session.execute(update(User).where(User.id == user_id).values(cache_key_seed=seed))
    await session.execute(
        update(UserSession)
        .where(UserSession.user_id == user_id, UserSession.replaced_cache_key_seed.is_not(None))
        .values(replaced_cache_key_seed=None)
    )
    if kept_session_id is not None:
        await session.execute(
            update(UserSession)
            .where(UserSession.id == kept_session_id, UserSession.user_id == user_id)
            .values(replaced_cache_key_seed=old_seed)
        )
    return seed


class StorageKeyOperations:
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def get_device_seeds(self, user_id: UUID, session_id: UUID | None) -> DeviceSeeds:
        result = await self._session.execute(
            select(User.cache_key_seed, UserSession.replaced_cache_key_seed)
            .outerjoin(
                UserSession, and_(UserSession.id == session_id, UserSession.user_id == User.id)
            )
            .where(User.id == user_id)
        )
        row = result.one_or_none()
        if row is None:
            raise NotFoundError("User", str(user_id))
        memberships = await self._session.execute(
            select(
                OrganizationMember.organization_id,
                OrganizationMember.cache_key_seed,
                OrganizationMember.cache_key_version,
            ).where(OrganizationMember.user_id == user_id)
        )
        return DeviceSeeds(
            current=row[0],
            replaced=row[1],
            organizations=[OrganizationSeed(*membership) for membership in memberships.all()],
        )

    async def rotate_cache_key_seed(
        self,
        actor_user_id: UUID,
        *,
        target_user_id: UUID,
        organization_id: UUID | None = None,
    ) -> bytes | None:
        """With `organization_id` only the data of that organization goes.

        The seed opens the target's stored data, so nobody but the target gets it back.
        """
        seed: bytes | None = None
        if organization_id is not None:
            initiator = await self._require_organization_reach(
                actor_user_id, target_user_id, organization_id
            )
            await self._replace_organization_seed(target_user_id, organization_id)
        else:
            initiator = await self._require_account_reach(actor_user_id, target_user_id)
            seed = await stage_cache_key_seed_rotation(self._session, target_user_id)
        await write_audit_event(
            self._session,
            organization_id=organization_id,
            actor_user_id=actor_user_id,
            action=Action.AUTH_STORAGE_KEY_ROTATED,
            resource_type=AuditResourceType.USER,
            resource_id=target_user_id,
            details={"target_user_id": str(target_user_id), "initiator": initiator.value},
        )
        await self._session.commit()

        try:
            await publish_storage_key_changed(target_user_id)
        except Exception:
            # Open clients read the seed again on their next start, so the rotation stands.
            logger.opt(exception=True).warning(
                "storage key change publish failed", user_id=str(target_user_id)
            )
        logger.info("cache key seed rotated", user_id=str(target_user_id), initiator=initiator.value)
        return seed if initiator is RotationInitiator.SELF else None

    async def _replace_organization_seed(self, user_id: UUID, organization_id: UUID) -> None:
        replaced = await self._session.execute(
            update(OrganizationMember)
            .where(
                OrganizationMember.user_id == user_id,
                OrganizationMember.organization_id == organization_id,
            )
            .values(
                cache_key_seed=os.urandom(_SEED_BYTES),
                cache_key_version=OrganizationMember.cache_key_version + 1,
            )
            .returning(OrganizationMember.id)
        )
        if replaced.scalar_one_or_none() is None:
            raise NotFoundError("OrganizationMember", str(user_id))

    async def _require_account_reach(
        self, actor_user_id: UUID, target_user_id: UUID
    ) -> RotationInitiator:
        if target_user_id == actor_user_id:
            return RotationInitiator.SELF
        if not (await get_user_by_id(self._session, actor_user_id)).is_system_admin:
            raise PermissionDeniedError(_ROTATE_ACTION, "user")
        return RotationInitiator.PLATFORM_ADMIN

    async def _require_organization_reach(
        self, actor_user_id: UUID, target_user_id: UUID, organization_id: UUID
    ) -> RotationInitiator:
        try:
            await require_member_administrator(
                self._session,
                actor_user_id=actor_user_id,
                organization_id=organization_id,
                target_user_id=target_user_id,
                action=_ROTATE_ACTION,
            )
        except PermissionDeniedError:
            if not (await get_user_by_id(self._session, actor_user_id)).is_system_admin:
                raise
            return RotationInitiator.PLATFORM_ADMIN
        return RotationInitiator.ORGANIZATION_ADMIN
