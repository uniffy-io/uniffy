"""Rewrite the search documents of messages an account erasure touches."""

from uuid import UUID

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.models.chat.channel import ChatChannel
from uniffy.core.models.chat.channel_member import ChatChannelMember
from uniffy.core.models.chat.message import ChatMessage, SenderType
from uniffy.core.types import SubjectType
from uniffy.core.users.erasure import ERASED_DISPLAY_NAME
from uniffy.domains.chat.messages.operations import ChatMessageOperations

_MESSAGE_BATCH = 200
_CHANNEL_CACHE_SIZE = 256


class ErasedSenderProjection:
    def __init__(
        self, session: AsyncSession, messages: ChatMessageOperations, user_id: UUID
    ) -> None:
        self._session = session
        self._messages = messages
        self._user_id = user_id
        self._audiences: dict[UUID, tuple[ChatChannel, list[UUID]]] = {}

    def forget(self, channel_id: UUID) -> None:
        self._audiences.pop(channel_id, None)

    async def reindex(self, message_ids: list[UUID], *, sender_name: str) -> None:
        """A search document carries the sender's name and the text with its mention labels."""
        if not message_ids:
            return
        messages = (
            (
                await self._session.execute(
                    select(ChatMessage)
                    .where(ChatMessage.id.in_(message_ids))
                    .order_by(ChatMessage.channel_id, ChatMessage.id)
                )
            )
            .scalars()
            .all()
        )
        for message in messages:
            channel, member_ids = await self.audience(message.channel_id)
            # The account row keeps the real name until the erasure finishes, so an empty name
            # would resolve it for the person's own messages, for example one mentioning
            # themselves.
            own = message.sender_type == SenderType.USER and message.sender_id == self._user_id
            name = ERASED_DISPLAY_NAME if own else sender_name
            await self._messages.project_message_index(message, channel, member_ids, name)

    async def reindex_conversation(self, channel: ChatChannel) -> None:
        """Every message's search document carries the conversation name it was sent under."""
        self.forget(channel.id)
        _, member_ids = await self.audience(channel.id)
        last_id: UUID | None = None
        while True:
            query = (
                select(ChatMessage)
                .where(
                    ChatMessage.channel_id == channel.id,
                    ChatMessage.is_deleted.is_(False),
                    or_(
                        ChatMessage.sender_id != self._user_id,
                        ChatMessage.sender_type != SenderType.USER,
                    ),
                )
                .order_by(ChatMessage.id)
                .limit(_MESSAGE_BATCH)
            )
            if last_id is not None:
                query = query.where(ChatMessage.id > last_id)
            messages = (await self._session.execute(query)).scalars().all()
            if not messages:
                return
            last_id = messages[-1].id
            for message in messages:
                await self._messages.project_message_index(message, channel, member_ids)

    async def audience(self, channel_id: UUID) -> tuple[ChatChannel, list[UUID]]:
        """The channel and the members its message documents are shared with."""
        cached = self._audiences.get(channel_id)
        if cached is not None:
            return cached
        if len(self._audiences) >= _CHANNEL_CACHE_SIZE:
            self._audiences.clear()
        channel = (
            await self._session.execute(select(ChatChannel).where(ChatChannel.id == channel_id))
        ).scalar_one()
        member_ids = [
            member_id
            for member_id in (
                await self._session.execute(
                    select(ChatChannelMember.subject_id).where(
                        ChatChannelMember.channel_id == channel_id,
                        ChatChannelMember.subject_type == SubjectType.USER,
                    )
                )
            ).scalars()
            if member_id != self._user_id
        ]
        self._audiences[channel_id] = (channel, member_ids)
        return channel, member_ids
