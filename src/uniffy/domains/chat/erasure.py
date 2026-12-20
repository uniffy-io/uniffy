"""What erasing an account does to one organization's channels, messages and reactions."""

import asyncio
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from uuid import UUID

from loguru import logger
from sqlalchemy import ColumnElement, and_, delete, exists, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.errors import NotFoundError
from uniffy.core.models.chat.channel import ChannelType, ChatChannel
from uniffy.core.models.chat.channel_member import ChannelRole, ChatChannelMember
from uniffy.core.models.chat.message import ChatMessage, SenderType
from uniffy.core.models.chat.message_revision import ChatMessageRevision
from uniffy.core.models.login.user import User
from uniffy.core.search.engine import SearchTerm, all_of, any_of
from uniffy.core.search.indexer import build_content_urn
from uniffy.core.types import ContentType, SubjectType, slugify
from uniffy.core.users.erasure import (
    ERASED_DISPLAY_NAME,
    ERASURE_AUDIT_REASON,
    ErasureScope,
    ErasureServices,
    register_organization_eraser,
)
from uniffy.domains.chat.access import PERSONAL_CHANNEL_TYPES
from uniffy.domains.chat.cache import invalidate_cached_dm_peers, invalidate_cached_member_ids
from uniffy.domains.chat.channels.destruction import destroy_channel
from uniffy.domains.chat.channels.operations import ChatChannelOperations
from uniffy.domains.chat.channels.slugs import slug_suffix
from uniffy.domains.chat.channels.succession import (
    has_another_person,
    pick_channel_successor,
    stage_channel_succession,
)
from uniffy.domains.chat.cleanup import (
    cleanup_chat_membership_for_organization,
    stage_thread_membership_cleanup,
)
from uniffy.domains.chat.messages.broadcasts import lock_message_pair
from uniffy.domains.chat.messages.deletion import stage_message_deletion
from uniffy.domains.chat.messages.operations import ChatMessageOperations
from uniffy.domains.chat.messages.redaction import (
    blank_message,
    opened,
    remove_reactions,
    scrub_forward_snapshots,
    wrote_in,
)
from uniffy.domains.chat.messages.relabel import relabel_mentions, relabel_revision_mentions
from uniffy.domains.chat.search import enqueue_chat_search_acl_refresh
from uniffy.domains.chat.subjects import ChatSubject
from uniffy.domains.files.attachments.operations import AttachmentOperations

logger = logger.bind(component="chat.erasure")

_CHANNEL_BATCH = 100
_MESSAGE_BATCH = 200
_EFFECT_BATCH = 50
_CHANNEL_CACHE_SIZE = 256
_DIRECT_PARTICIPANTS = 2
_CONVERSATION_SLUG = "conversation"


class _ChatErasure:
    def __init__(
        self, session: AsyncSession, scope: ErasureScope, services: ErasureServices
    ) -> None:
        self._session = session
        self._user_id = scope.user_id
        self._organization_id = scope.organization_id
        self._organization_continues = scope.organization_continues
        # An organization nobody is left in keeps none of what the person wrote.
        self._destroys_authored = scope.delete_authored_content or not scope.organization_continues
        self._search_indexer = services.search_indexer
        self._attachments = AttachmentOperations(session, services.storage, services.search_indexer)
        self._channels = ChatChannelOperations(
            session, storage=services.storage, search_indexer=services.search_indexer
        )
        self._messages = ChatMessageOperations(
            session, storage=services.storage, search_indexer=services.search_indexer
        )
        self._audiences: dict[UUID, tuple[ChatChannel, list[UUID]]] = {}

    async def run(self) -> None:
        await self._settle_owned_channels()
        await self._settle_conversations()
        await self._rename_former_conversations()
        await self._settle_messages()
        await remove_reactions(self._session, self._organization_id, self._user_id)
        await scrub_forward_snapshots(
            self._session,
            organization_id=self._organization_id,
            user_id=self._user_id,
            display_name=ERASED_DISPLAY_NAME,
        )
        await self._relabel_mentions()
        await self._end_memberships()

    async def _relabel_mentions(self) -> None:
        urn = build_content_urn(ContentType.USER, self._user_id)
        scope = (self._session, self._organization_id, urn, ERASED_DISPLAY_NAME)
        async for message_ids in relabel_mentions(*scope):
            await self._reindex_messages(message_ids, sender_name="")
        await relabel_revision_mentions(*scope)

    async def _settle_owned_channels(self) -> None:
        async for channel_id in self._channel_ids(ChatChannel.owner_id == self._user_id):
            channel = await self._lock_channel(channel_id)
            if channel is None or channel.owner_id != self._user_id:
                await self._session.commit()
                continue
            if not self._may_change_hands(channel):
                await self._destroy(channel)
                continue
            successor_id = await pick_channel_successor(self._session, channel, self._user_id)
            if successor_id is not None:
                await stage_channel_succession(
                    self._session,
                    channel,
                    departed_owner_id=self._user_id,
                    successor_id=successor_id,
                )
                await self._rename_conversation(channel)
                await self._session.commit()
                await self._publish_succession(channel, successor_id)
            elif await has_another_person(self._session, channel, self._user_id):
                # An inactive account cannot own a channel, and may still return to this one.
                logger.warning(
                    "Channel kept without an active owner after its owner's account was erased",
                    channel_id=str(channel.id),
                    organization_id=str(self._organization_id),
                )
                await self._settle_conversation_name(channel)
            else:
                await self._destroy(channel)

    def _may_change_hands(self, channel: ChatChannel) -> bool:
        return (
            self._organization_continues
            and not channel.is_deleted
            and not channel.is_self_dm
            and not channel.is_agent_dm
        )

    async def _settle_conversations(self) -> None:
        """A conversation someone else started ends once nobody in it could come back to it."""
        async for channel_id in self._channel_ids(
            ChatChannel.channel_type.in_(PERSONAL_CHANNEL_TYPES),
            ChatChannel.owner_id != self._user_id,
            self._is_member(),
        ):
            channel = await self._lock_channel(channel_id)
            if channel is None:
                await self._session.commit()
                continue
            if not await has_another_person(self._session, channel, self._user_id):
                await self._destroy(channel)
                continue
            await self._settle_conversation_name(channel)

    async def _rename_former_conversations(self) -> None:
        """A membership that ended earlier left no row, and a matching name alone does not prove
        the title names this person. A message they sent there does, and so does a read position
        or a draft of theirs in a conversation whose title lists their name.
        """
        named_them = wrote_in(ChatChannel.id, self._user_id)
        listed = await self._listed_in_title()
        if listed is not None:
            named_them = or_(named_them, and_(listed, opened(ChatChannel.id, self._user_id)))
        async for channel_id in self._channel_ids(
            ChatChannel.channel_type.in_(PERSONAL_CHANNEL_TYPES),
            ~self._is_member(),
            named_them,
        ):
            channel = await self._lock_channel(channel_id)
            if channel is None:
                await self._session.commit()
                continue
            await self._settle_conversation_name(channel)

    async def _listed_in_title(self) -> ColumnElement[bool] | None:
        """A conversation title is its participants' names joined by commas."""
        name = await self._session.scalar(select(User.full_name).where(User.id == self._user_id))
        if not name or not name.strip():
            return None
        return or_(
            ChatChannel.name == name,
            ChatChannel.name.startswith(f"{name}, ", autoescape=True),
            ChatChannel.name.endswith(f", {name}", autoescape=True),
            ChatChannel.name.contains(f", {name}, ", autoescape=True),
        )

    def _is_member(self) -> ColumnElement[bool]:
        return exists(
            select(ChatChannelMember.channel_id).where(
                ChatChannelMember.channel_id == ChatChannel.id,
                ChatChannelMember.subject_type == SubjectType.USER,
                ChatChannelMember.subject_id == self._user_id,
            )
        )

    async def _settle_conversation_name(self, channel: ChatChannel) -> None:
        renamed = await self._rename_conversation(channel)
        await self._session.commit()
        if renamed and not channel.is_deleted:
            await self._channels._publish_channel_updated(channel)

    async def _rename_conversation(self, channel: ChatChannel) -> bool:
        """Conversation names and slugs are built from the participants' names; caller commits."""
        if (
            channel.channel_type not in PERSONAL_CHANNEL_TYPES
            or channel.is_self_dm
            or channel.is_agent_dm
        ):
            return False
        rows = (
            await self._session.execute(
                select(ChatChannelMember.subject_type, ChatChannelMember.subject_id).where(
                    ChatChannelMember.channel_id == channel.id
                )
            )
        ).all()
        remaining = sorted(
            (
                ChatSubject(subject_type, subject_id)
                for subject_type, subject_id in rows
                if (subject_type, subject_id) != (SubjectType.USER, self._user_id)
            ),
            key=lambda subject: subject.as_key,
        )
        name = await self._channels._build_dm_name_from_subjects(remaining) if remaining else ""
        # Clients show a one-to-one conversation under the other participant's name.
        if channel.channel_type == ChannelType.DIRECT and len(remaining) < _DIRECT_PARTICIPANTS:
            name = ", ".join(part for part in (ERASED_DISPLAY_NAME, name) if part)
        name = name or ERASED_DISPLAY_NAME
        if name == channel.name:
            return False
        channel.name = name
        channel.slug = f"{slugify(name) or _CONVERSATION_SLUG}-{slug_suffix(channel.id)}"
        channel.updated_at = datetime.now(UTC)
        if not channel.is_deleted:
            # Search documents are rewritten before the rename commits: a run repeated after an
            # interruption passes over a conversation that already carries its settled name.
            await self._reindex_conversation(channel)
        return True

    async def _publish_succession(self, channel: ChatChannel, successor_id: UUID) -> None:
        await invalidate_cached_member_ids(channel.id)
        successor_name = (
            await self._session.execute(select(User.full_name).where(User.id == successor_id))
        ).scalar_one_or_none()
        await self._channels._publish_member_role_changed(
            channel.id, successor_id, ChannelRole.OWNER, successor_name or ""
        )
        await self._channels._refresh_channel_live_state(channel)
        await self._channels._publish_channel_updated(channel)

    async def _destroy(self, channel: ChatChannel) -> None:
        self._audiences.pop(channel.id, None)
        await destroy_channel(
            self._session,
            channel,
            attachments=self._attachments,
            search_indexer=self._search_indexer,
            actor_user_id=self._user_id,
            reason=ERASURE_AUDIT_REASON,
        )

    async def _settle_messages(self) -> None:
        last_id: UUID | None = None
        while True:
            query = (
                select(ChatMessage.id, ChatMessage.is_deleted, ChatChannel.is_deleted)
                .join(ChatChannel, ChatChannel.id == ChatMessage.channel_id)
                .where(
                    ChatChannel.organization_id == self._organization_id,
                    ChatMessage.sender_id == self._user_id,
                    ChatMessage.sender_type == SenderType.USER,
                )
                .order_by(ChatMessage.id)
                .limit(_MESSAGE_BATCH)
            )
            if last_id is not None:
                query = query.where(ChatMessage.id > last_id)
            rows = (await self._session.execute(query)).all()
            if not rows:
                return
            last_id = rows[-1][0]
            discarded = [message_id for message_id, deleted, in_trash in rows if deleted or in_trash]
            live = [
                message_id for message_id, deleted, in_trash in rows if not (deleted or in_trash)
            ]
            await self._scrub_discarded_messages(discarded)
            if self._destroys_authored:
                for message_id in live:
                    await self._destroy_message(message_id)
            else:
                await self._reindex_messages(live, sender_name=ERASED_DISPLAY_NAME)

    async def _scrub_discarded_messages(self, message_ids: list[UUID]) -> None:
        """A deleted message, or one in a deleted channel, is hidden but still holds its text."""
        if not message_ids:
            return
        messages = (
            (
                await self._session.execute(
                    select(ChatMessage)
                    .where(ChatMessage.id.in_(message_ids))
                    .order_by(ChatMessage.id)
                    .with_for_update()
                    .execution_options(populate_existing=True)
                )
            )
            .scalars()
            .all()
        )
        await self._attachments.purge_attachments_for_content(
            self._organization_id, ContentType.CHAT_MESSAGE, message_ids
        )
        now = datetime.now(UTC)
        for message in messages:
            blank_message(message)
            if not message.is_deleted:
                message.is_deleted = True
                message.deleted_at = now
        await self._session.execute(
            delete(ChatMessageRevision).where(ChatMessageRevision.message_id.in_(message_ids))
        )
        await self._session.commit()
        # Repeated for every hidden message, so a run interrupted after it destroyed one still
        # takes its search document out.
        await self._search_indexer.remove_by_filter(
            all_of(
                SearchTerm("organization_id", str(self._organization_id)),
                any_of(
                    *(
                        SearchTerm("urn", build_content_urn(ContentType.CHAT_MESSAGE, message_id))
                        for message_id in message_ids
                    )
                ),
            )
        )

    async def _destroy_message(self, message_id: UUID) -> None:
        message = await self._session.get(ChatMessage, message_id)
        if message is None:
            return
        try:
            message, peer = await lock_message_pair(self._session, message)
        except NotFoundError:
            await self._session.commit()
            return
        channel, _ = await self._audience(message.channel_id)
        # A reply also sent to the channel is two rows of the same sender. They go together, while
        # the reply still holds the body its channel resources are released from.
        pairings = [(message, peer)] if peer is None else [(message, peer), (peer, message)]
        staged = []
        for row, other in pairings:
            if row.is_deleted:
                continue
            await self._attachments.purge_attachments_for_content(
                self._organization_id, ContentType.CHAT_MESSAGE, [row.id]
            )
            staged.append(await stage_message_deletion(self._session, row, other))
        for row, _ in pairings:
            blank_message(row)
        await self._session.execute(
            delete(ChatMessageRevision).where(
                ChatMessageRevision.message_id.in_([row.id for row, _ in pairings])
            )
        )
        await self._session.commit()
        for deletion in staged:
            await self._messages.finish_message_deletion_after_commit(deletion, channel)

    async def _reindex_messages(self, message_ids: list[UUID], *, sender_name: str) -> None:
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
            channel, member_ids = await self._audience(message.channel_id)
            # The account row keeps the real name until the erasure finishes, so an empty name
            # would resolve it for the person's own messages, for example one mentioning
            # themselves.
            own = message.sender_type == SenderType.USER and message.sender_id == self._user_id
            name = ERASED_DISPLAY_NAME if own else sender_name
            await self._messages.project_message_index(message, channel, member_ids, name)

    async def _reindex_conversation(self, channel: ChatChannel) -> None:
        """Every message's search document carries the conversation name it was sent under."""
        self._audiences.pop(channel.id, None)
        _, member_ids = await self._audience(channel.id)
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

    async def _end_memberships(self) -> None:
        """Member removal runs later and only for an active member of a living organization."""
        await stage_thread_membership_cleanup(
            self._session,
            organization_id=self._organization_id,
            user_id=self._user_id,
        )
        cleanup = await cleanup_chat_membership_for_organization(
            self._session,
            organization_id=self._organization_id,
            user_id=self._user_id,
        )
        await self._session.commit()

        private_channel_ids = set(cleanup.private_channel_ids)
        for offset in range(0, len(cleanup.channel_ids), _EFFECT_BATCH):
            batch = cleanup.channel_ids[offset : offset + _EFFECT_BATCH]
            await asyncio.gather(
                *(invalidate_cached_member_ids(channel_id) for channel_id in batch),
                *(invalidate_cached_dm_peers(channel_id) for channel_id in batch),
                *(
                    enqueue_chat_search_acl_refresh(channel_id)
                    for channel_id in batch
                    if channel_id in private_channel_ids
                ),
            )

    async def _channel_ids(self, *conditions: ColumnElement[bool]) -> AsyncIterator[UUID]:
        last_id: UUID | None = None
        while True:
            query = (
                select(ChatChannel.id)
                .where(ChatChannel.organization_id == self._organization_id, *conditions)
                .order_by(ChatChannel.id)
                .limit(_CHANNEL_BATCH)
            )
            if last_id is not None:
                query = query.where(ChatChannel.id > last_id)
            channel_ids = list((await self._session.execute(query)).scalars().all())
            if not channel_ids:
                return
            last_id = channel_ids[-1]
            for channel_id in channel_ids:
                yield channel_id

    async def _lock_channel(self, channel_id: UUID) -> ChatChannel | None:
        return (
            await self._session.execute(
                select(ChatChannel)
                .where(
                    ChatChannel.id == channel_id,
                    ChatChannel.organization_id == self._organization_id,
                )
                .with_for_update(key_share=True)
                .execution_options(populate_existing=True)
            )
        ).scalar_one_or_none()

    async def _audience(self, channel_id: UUID) -> tuple[ChatChannel, list[UUID]]:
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


async def erase_chat_content(
    session: AsyncSession, scope: ErasureScope, services: ErasureServices
) -> None:
    await _ChatErasure(session, scope, services).run()


def register_chat_erasure() -> None:
    register_organization_eraser("chat", erase_chat_content)
