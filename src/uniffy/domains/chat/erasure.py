"""What erasing an account does to one organization's channels, messages and reactions."""

import asyncio
from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.errors import NotFoundError
from uniffy.core.models.chat.channel import ChatChannel
from uniffy.core.models.chat.message import ChatMessage, SenderType
from uniffy.core.models.chat.message_revision import ChatMessageRevision
from uniffy.core.search.engine import SearchTerm, all_of, any_of
from uniffy.core.search.indexer import build_content_urn
from uniffy.core.types import ContentType
from uniffy.core.users.erasure import (
    ERASED_DISPLAY_NAME,
    ErasureScope,
    ErasureServices,
    register_organization_eraser,
)
from uniffy.domains.chat.cache import invalidate_cached_dm_peers, invalidate_cached_member_ids
from uniffy.domains.chat.channels.departure import ChannelDeparture
from uniffy.domains.chat.cleanup import (
    cleanup_chat_membership_for_organization,
    stage_thread_membership_cleanup,
)
from uniffy.domains.chat.messages.broadcasts import lock_message_pair
from uniffy.domains.chat.messages.deletion import stage_message_deletion
from uniffy.domains.chat.messages.operations import ChatMessageOperations
from uniffy.domains.chat.messages.redaction import (
    blank_message,
    remove_reactions,
    scrub_forward_snapshots,
)
from uniffy.domains.chat.messages.relabel import relabel_mentions, relabel_revision_mentions
from uniffy.domains.chat.messages.reprojection import ErasedSenderProjection
from uniffy.domains.chat.search import enqueue_chat_search_acl_refresh
from uniffy.domains.files.attachments.operations import AttachmentOperations

_MESSAGE_BATCH = 200
_EFFECT_BATCH = 50


class _ChatErasure:
    def __init__(
        self, session: AsyncSession, scope: ErasureScope, services: ErasureServices
    ) -> None:
        self._session = session
        self._user_id = scope.user_id
        self._organization_id = scope.organization_id
        self._keeps_messages = scope.membership_ended
        # An organization nobody is left in keeps none of what the person wrote.
        self._destroys_authored = not scope.membership_ended and (
            scope.delete_authored_content or not scope.organization_continues
        )
        self._search_indexer = services.search_indexer
        self._attachments = AttachmentOperations(session, services.storage, services.search_indexer)
        self._messages = ChatMessageOperations(
            session, storage=services.storage, search_indexer=services.search_indexer
        )
        self._projection = ErasedSenderProjection(session, self._messages, scope.user_id)
        self._channels = ChannelDeparture(session, scope, services, self._projection)

    async def run(self) -> None:
        await self._channels.run()
        await self._settle_messages()
        await remove_reactions(self._session, self._organization_id, self._user_id)
        await scrub_forward_snapshots(
            self._session,
            organization_id=self._organization_id,
            user_id=self._user_id,
            display_name=ERASED_DISPLAY_NAME,
            empties_orphaned_copies=not self._keeps_messages,
        )
        await self._relabel_mentions()
        await self._end_memberships()

    async def _relabel_mentions(self) -> None:
        urn = build_content_urn(ContentType.USER, self._user_id)
        scope = (self._session, self._organization_id, urn, ERASED_DISPLAY_NAME)
        async for message_ids in relabel_mentions(*scope):
            await self._projection.reindex(message_ids, sender_name="")
        await relabel_revision_mentions(*scope)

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
            if not self._keeps_messages:
                await self._scrub_discarded_messages(discarded)
            if self._destroys_authored:
                for message_id in live:
                    await self._destroy_message(message_id)
            else:
                await self._projection.reindex(live, sender_name=ERASED_DISPLAY_NAME)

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
        channel, _ = await self._projection.audience(message.channel_id)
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


async def erase_chat_content(
    session: AsyncSession, scope: ErasureScope, services: ErasureServices
) -> None:
    await _ChatErasure(session, scope, services).run()


def register_chat_erasure() -> None:
    register_organization_eraser("chat", erase_chat_content)
