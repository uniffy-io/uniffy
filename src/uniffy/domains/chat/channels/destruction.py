"""Permanent removal of a channel together with everything stored for it."""

from datetime import UTC, datetime
from uuid import UUID

from loguru import logger
from sqlalchemy import and_, delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.audit import write_audit_event
from uniffy.core.audit.actions import Action
from uniffy.core.models.audit.event import AuditResourceType
from uniffy.core.models.chat.channel import ChatChannel
from uniffy.core.models.chat.channel_member import ChatChannelMember
from uniffy.core.models.chat.message import ChatMessage
from uniffy.core.models.files.attachment import Attachment
from uniffy.core.search import SearchIndexer
from uniffy.core.search.indexer import build_content_urn
from uniffy.core.types import ContentType, SubjectType
from uniffy.domains.bookmarks.purge import stage_bookmark_purge
from uniffy.domains.chat.access import PERSONAL_CHANNEL_TYPES
from uniffy.domains.chat.cache import (
    invalidate_cached_channel_resources,
    invalidate_cached_dm_peers,
    invalidate_cached_member_ids,
    invalidate_cached_pinned_messages,
)
from uniffy.domains.chat.search import remove_channel_message_documents
from uniffy.domains.chat.streaming.events import CHANNEL_UPDATED
from uniffy.domains.chat.streaming.publisher import publish_channel_event_to_members
from uniffy.domains.files.attachments.operations import AttachmentOperations
from uniffy.domains.permissions.requests.purge import stage_access_request_purge
from uniffy.domains.tags.operations import TagOperations

logger = logger.bind(component="chat.channels.destruction")

_ATTACHMENT_PARENT_BATCH = 200
_MESSAGE_BATCH = 500


async def purge_channel_attachments(
    session: AsyncSession,
    attachments: AttachmentOperations,
    channel: ChatChannel,
) -> None:
    """Commits per batch, because the file bytes each one removes cannot be rolled back."""
    while True:
        parent_ids = list(
            (
                await session.execute(
                    select(ChatMessage.id)
                    .join(
                        Attachment,
                        and_(
                            Attachment.content_id == ChatMessage.id,
                            Attachment.content_type == ContentType.CHAT_MESSAGE,
                            Attachment.organization_id == channel.organization_id,
                        ),
                    )
                    .where(ChatMessage.channel_id == channel.id)
                    .distinct()
                    .limit(_ATTACHMENT_PARENT_BATCH)
                )
            )
            .scalars()
            .all()
        )
        if not parent_ids:
            return
        removed = await attachments.purge_attachments_for_content(
            channel.organization_id,
            ContentType.CHAT_MESSAGE,
            parent_ids,
        )
        await session.commit()
        if not removed:
            return


async def remove_channel_search_documents(
    search_indexer: SearchIndexer, channel: ChatChannel
) -> None:
    # Agent DMs are indexed under AGENT_CHAT; removing the wrong URN type leaves the document
    # searchable forever.
    urn_type = ContentType.AGENT_CHAT if channel.is_agent_dm else ContentType.CHAT
    await search_indexer.remove(build_content_urn(urn_type, channel.id))
    await remove_channel_message_documents(search_indexer, channel.id)


async def destroy_channel(
    session: AsyncSession,
    channel: ChatChannel,
    *,
    attachments: AttachmentOperations,
    search_indexer: SearchIndexer,
    actor_user_id: UUID,
    reason: str,
) -> None:
    """No actor gate: the caller decides the channel has nobody left to keep it for."""
    channel_id = channel.id
    organization_id = channel.organization_id
    recipients = list(
        (
            await session.execute(
                select(ChatChannelMember.subject_id).where(
                    ChatChannelMember.channel_id == channel_id,
                    ChatChannelMember.subject_type == SubjectType.USER,
                    ChatChannelMember.subject_id != actor_user_id,
                )
            )
        )
        .scalars()
        .all()
    )
    # Marked deleted first and removed last, so an interrupted run finds the channel again and
    # repeats the removals outside PostgreSQL.
    if not channel.is_deleted:
        now = datetime.now(UTC)
        channel.is_deleted = True
        channel.deleted_at = now
        channel.updated_at = now
        await write_audit_event(
            session,
            organization_id=organization_id,
            actor_user_id=actor_user_id,
            action=Action.CHAT_CHANNEL_DELETED,
            resource_type=AuditResourceType.CHAT,
            resource_id=channel_id,
            # A conversation is named after its participants, so its name stays out of the trail.
            details={"channel_type": channel.channel_type.value, "reason": reason},
        )
    await session.commit()

    await invalidate_cached_member_ids(channel_id)
    await invalidate_cached_dm_peers(channel_id)
    await invalidate_cached_pinned_messages(channel_id)
    await invalidate_cached_channel_resources(channel_id)
    if recipients:
        try:
            await publish_channel_event_to_members(
                recipients,
                CHANNEL_UPDATED,
                {
                    "channel_id": str(channel_id),
                    "is_archived": channel.is_archived,
                    "is_deleted": True,
                },
                channel_id=channel_id,
            )
        except Exception:
            logger.opt(exception=True).warning(
                "Channel removal broadcast failed", channel_id=str(channel_id)
            )

    await remove_channel_search_documents(search_indexer, channel)
    await purge_channel_attachments(session, attachments, channel)

    if channel.channel_type not in PERSONAL_CHANNEL_TYPES:
        tags = TagOperations(session, search_indexer)
        unassigned = await tags.stage_unassign_all_for_urn(
            actor_id=actor_user_id,
            organization_id=organization_id,
            content_urn=build_content_urn(ContentType.CHAT, channel_id),
        )
        await session.commit()
        # A repeated run finds the assignments gone and has nothing left to project.
        try:
            await tags.finish_unassign_all_after_commit(unassigned)
        except Exception:
            logger.opt(exception=True).warning(
                "Removed channel tag projection failed", channel_id=str(channel_id)
            )

    while True:
        message_ids = list(
            (
                await session.execute(
                    select(ChatMessage.id)
                    .where(ChatMessage.channel_id == channel_id)
                    .limit(_MESSAGE_BATCH)
                )
            )
            .scalars()
            .all()
        )
        if not message_ids:
            break
        await stage_bookmark_purge(
            session,
            organization_id=organization_id,
            content_type=ContentType.CHAT_MESSAGE,
            content_ids=message_ids,
        )
        await session.execute(delete(ChatMessage).where(ChatMessage.id.in_(message_ids)))
        await session.commit()

    # Bookmarks on the channel, and requests to join it, have nothing left to point at. An agent
    # conversation can hold neither.
    for stage_purge in (stage_bookmark_purge, stage_access_request_purge):
        await stage_purge(
            session,
            organization_id=organization_id,
            content_type=ContentType.CHAT,
            content_ids=[channel_id],
        )
    await session.execute(
        delete(ChatChannel).where(
            ChatChannel.id == channel_id,
            ChatChannel.organization_id == organization_id,
        )
    )
    await session.commit()
