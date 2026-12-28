from collections.abc import Collection
from dataclasses import replace
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.models.calls import Call
from uniffy.core.types import ContentType
from uniffy.domains.chat.resources.access import resolve_chat_resources
from uniffy.domains.permissions.access.subject import AccessSubject
from uniffy.domains.permissions.access.types import ResourceAccessDecision, ResourceKey


async def load_call_parents(
    session: AsyncSession, organization_id: UUID, call_ids: Collection[UUID]
) -> dict[UUID, ResourceKey]:
    """A call has no policy of its own: whoever can view its channel can view the call."""
    rows = await session.execute(
        select(Call.id, Call.channel_id).where(
            Call.organization_id == organization_id, Call.id.in_(call_ids)
        )
    )
    return {call_id: ResourceKey(ContentType.CHAT, channel_id) for call_id, channel_id in rows}


async def resolve_calls(
    session: AsyncSession, subject: AccessSubject, call_ids: Collection[UUID]
) -> dict[ResourceKey, ResourceAccessDecision]:
    parents = await load_call_parents(session, subject.organization_id, call_ids)
    channels = await resolve_chat_resources(
        session, subject, {ContentType.CHAT: {parent.content_id for parent in parents.values()}}
    )
    return {
        (key := ResourceKey(ContentType.CALL, call_id)): replace(channels[parent], key=key)
        for call_id, parent in parents.items()
    }
