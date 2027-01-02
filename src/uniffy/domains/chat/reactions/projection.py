"""Reactions as a viewer sees them on chat messages."""

from collections.abc import Collection
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession
from uniffy_proto.chat.v1.chat_pb import ReactionGroup

from uniffy.core.models.chat.message import ChatMessage
from uniffy.domains.chat.reactions.operations import ChatReactionOperations


def reaction_group_to_proto(group: dict) -> ReactionGroup:
    return ReactionGroup(
        emoji=group["emoji"],
        count=group["count"],
        current_user_reacted=group["current_user_reacted"],
        user_ids=group["user_ids"],
    )


async def resolve_reactions(
    session: AsyncSession, messages: Collection[ChatMessage], viewer_id: UUID
) -> dict[UUID, list[ReactionGroup]]:
    """One query for the whole page; a message without reactions has no entry."""
    grouped = await ChatReactionOperations(session).get_reactions_for_messages(
        [message.id for message in messages], viewer_id
    )
    return {
        message_id: [reaction_group_to_proto(group) for group in groups]
        for message_id, groups in grouped.items()
    }
