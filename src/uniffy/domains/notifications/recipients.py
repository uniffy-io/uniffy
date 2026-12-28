"""Whether a notification stream's recipient may receive an event, read fresh for every event.

Streams waiting on the same event share one read on one connection. Nothing is kept after it.
"""

from uuid import UUID

from loguru import logger

from uniffy.core.auth.permissions.batching import FreshAudience
from uniffy.core.database import SessionFactory
from uniffy.domains.permissions.access import ResourceAudienceResolver, ResourceKey

logger = logger.bind(component="notifications.recipients")


async def _resolve_viewers(
    scope: tuple[SessionFactory, UUID, ResourceKey],
    user_ids: list[UUID],
) -> dict[UUID, bool]:
    session_factory, organization_id, key = scope
    try:
        async with session_factory() as session:
            allowed = await ResourceAudienceResolver(session).filter_resource(
                organization_id=organization_id,
                key=key,
                candidate_user_ids=user_ids,
                include_support=True,
            )
    except Exception:
        return _denied(user_ids)
    viewers = set(allowed)
    return {user_id: user_id in viewers for user_id in user_ids}


async def _resolve_active_members(
    scope: tuple[SessionFactory, UUID],
    user_ids: list[UUID],
) -> dict[UUID, bool]:
    session_factory, organization_id = scope
    try:
        async with session_factory() as session:
            active = await ResourceAudienceResolver(session).active_roles(organization_id, user_ids)
    except Exception:
        return _denied(user_ids)
    return {user_id: user_id in active for user_id in user_ids}


def _denied(user_ids: list[UUID]) -> dict[UUID, bool]:
    # Raising would reach every waiting stream, and each would log the same traceback.
    logger.opt(exception=True).warning(
        "recipient authorization failed; dropping the event for {} streams", len(user_ids)
    )
    return dict.fromkeys(user_ids, False)


_viewers = FreshAudience(_resolve_viewers, one_read_per_key=True)
_active_members = FreshAudience(_resolve_active_members, one_read_per_key=True)


async def recipient_can_view(
    session_factory: SessionFactory,
    *,
    organization_id: UUID,
    user_id: UUID,
    key: ResourceKey,
) -> bool:
    """False as well when the read fails, so an outage drops the event instead of disclosing it."""
    return await _viewers.check((session_factory, organization_id, key), user_id)


async def recipient_is_active_member(
    session_factory: SessionFactory,
    *,
    organization_id: UUID,
    user_id: UUID,
) -> bool:
    """False as well when the read fails."""
    return await _active_members.check((session_factory, organization_id), user_id)
