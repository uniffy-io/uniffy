"""Soft deletion of one chat message, without the actor gate its callers apply."""

from dataclasses import dataclass
from datetime import UTC, datetime

from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.models.chat.channel import ChatChannelStats
from uniffy.core.models.chat.message import ChatMessage
from uniffy.domains.chat.messages.broadcasts import released_resource_content
from uniffy.domains.chat.resources.operations import ChatResourceOperations
from uniffy.domains.chat.threads.replies import counts_as_thread_reply, drop_thread_reply


@dataclass(frozen=True, slots=True)
class StagedMessageDeletion:
    message: ChatMessage
    peer: ChatMessage | None
    deleted_at: datetime
    was_pinned: bool
    resource_types: tuple[str, ...]


async def stage_message_deletion(
    session: AsyncSession,
    message: ChatMessage,
    peer: ChatMessage | None,
) -> StagedMessageDeletion:
    """Expects the message and its broadcast peer locked, and the caller to have authorized it."""
    was_pinned = message.is_pinned
    now = datetime.now(UTC)
    message.is_deleted = True
    message.deleted_at = now
    message.updated_at = now

    counters = {"message_count": ChatChannelStats.message_count - 1}
    if message.root_id is None:
        counters["root_message_count"] = ChatChannelStats.root_message_count - 1
    await session.execute(
        update(ChatChannelStats)
        .where(ChatChannelStats.channel_id == message.channel_id)
        .values(**counters)
    )
    if message.root_id is not None and counts_as_thread_reply(message):
        await drop_thread_reply(session, message.root_id)

    released = released_resource_content(message, peer)
    resource_types: list[str] = []
    if released is not None:
        source_id = peer.id if peer is not None and message.root_id is None else message.id
        resource_types = await ChatResourceOperations(session).stage_replace_message_resources(
            source_id,
            message.channel_id,
            message.sender_id,
            released,
            "",
        )
    return StagedMessageDeletion(message, peer, now, was_pinned, tuple(resource_types))
