"""What becomes of channels and conversations when the account of someone in them is erased."""

from collections.abc import AsyncIterator
from datetime import UTC, datetime
from uuid import UUID

from loguru import logger
from sqlalchemy import ColumnElement, and_, exists, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.models.chat.channel import ChannelType, ChatChannel
from uniffy.core.models.chat.channel_member import ChannelRole, ChatChannelMember
from uniffy.core.models.login.user import User
from uniffy.core.types import SubjectType, slugify
from uniffy.core.users.erasure import (
    ERASED_DISPLAY_NAME,
    ERASURE_AUDIT_REASON,
    ErasureScope,
    ErasureServices,
)
from uniffy.core.users.relabel import relabel_content
from uniffy.domains.calls.erasure import forget_call_devices
from uniffy.domains.chat.access import PERSONAL_CHANNEL_TYPES
from uniffy.domains.chat.cache import invalidate_cached_member_ids
from uniffy.domains.chat.channels.destruction import destroy_channel
from uniffy.domains.chat.channels.naming import lists_name
from uniffy.domains.chat.channels.operations import ChatChannelOperations
from uniffy.domains.chat.channels.slugs import slug_suffix
from uniffy.domains.chat.channels.succession import (
    has_another_person,
    pick_channel_successor,
    stage_channel_succession,
)
from uniffy.domains.chat.channels.titles import forget_copied_titles
from uniffy.domains.chat.messages.redaction import opened, took_part, wrote_in
from uniffy.domains.chat.messages.reprojection import ErasedSenderProjection
from uniffy.domains.chat.subjects import ChatSubject
from uniffy.domains.files.attachments.operations import AttachmentOperations

logger = logger.bind(component="chat.channels.departure")

_CHANNEL_BATCH = 100
_DIRECT_PARTICIPANTS = 2
_CONVERSATION_SLUG = "conversation"


class ChannelDeparture:
    def __init__(
        self,
        session: AsyncSession,
        scope: ErasureScope,
        services: ErasureServices,
        projection: ErasedSenderProjection,
    ) -> None:
        self._session = session
        self._scope = scope
        self._user_id = scope.user_id
        self._organization_id = scope.organization_id
        self._search_indexer = services.search_indexer
        self._projection = projection
        self._attachments = AttachmentOperations(session, services.storage, services.search_indexer)
        self._channels = ChatChannelOperations(
            session, storage=services.storage, search_indexer=services.search_indexer
        )

    async def run(self) -> None:
        # Read before ownership moves, which can be the only thing tying them to a conversation.
        joined = await self._joined_channel_ids()
        name = await self._display_name()
        await self._settle_owned_channels()
        await self._settle_conversations()
        await self._rename_former_conversations(name)
        await forget_copied_titles(
            self._session, self._organization_id, name=name, conversation_ids=joined
        )
        await forget_call_devices(self._session, self._organization_id, self._user_id)
        await relabel_content(
            self._session,
            self._organization_id,
            self._user_id,
            ChatChannel,
            self._channels._refresh_channel_live_state,
        )

    async def _joined_channel_ids(self) -> list[UUID]:
        return list(
            (
                await self._session.scalars(
                    select(ChatChannel.id).where(
                        ChatChannel.organization_id == self._organization_id,
                        took_part(ChatChannel, self._user_id),
                    )
                )
            ).all()
        )

    async def _display_name(self) -> str:
        """The name conversation titles are built from."""
        names = (
            await self._session.execute(
                select(User.full_name, User.username).where(User.id == self._user_id)
            )
        ).first()
        return next((name.strip() for name in names or () if name and name.strip()), "")

    async def _settle_owned_channels(self) -> None:
        async for channel_id in self._channel_ids(ChatChannel.owner_id == self._user_id):
            channel = await self._lock_channel(channel_id)
            if channel is None or channel.owner_id != self._user_id:
                await self._session.commit()
                continue
            if not self._may_change_hands(channel):
                await self._settle_unreachable(channel)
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
                await self._settle_unreachable(channel)

    def _may_change_hands(self, channel: ChatChannel) -> bool:
        return (
            self._scope.organization_continues
            and not channel.is_deleted
            and not channel.is_self_dm
            and not channel.is_agent_dm
        )

    async def _settle_unreachable(self, channel: ChatChannel) -> None:
        """A conversation only the person was in is theirs. Any other channel stays with an
        organization they had already left.
        """
        personal = channel.is_self_dm or channel.is_agent_dm
        if self._scope.membership_ended and not personal:
            await self._settle_conversation_name(channel)
        else:
            await self._destroy(channel)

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
                await self._settle_unreachable(channel)
                continue
            await self._settle_conversation_name(channel)

    async def _rename_former_conversations(self, name: str) -> None:
        """A membership that ended earlier left no row, and a matching name alone does not prove
        the title names this person. A message they sent there does, and so does a read position
        or a draft of theirs in a conversation whose title lists their name.
        """
        named_them = wrote_in(ChatChannel.id, self._user_id)
        if name:
            named_them = or_(
                named_them,
                and_(lists_name(ChatChannel.name, name), opened(ChatChannel.id, self._user_id)),
            )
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
            await self._projection.reindex_conversation(channel)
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
        self._projection.forget(channel.id)
        await destroy_channel(
            self._session,
            channel,
            attachments=self._attachments,
            search_indexer=self._search_indexer,
            actor_user_id=self._user_id,
            reason=ERASURE_AUDIT_REASON,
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
