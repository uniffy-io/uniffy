"""Rewrite the name a mention froze into other people's messages."""

from collections.abc import AsyncIterator
from uuid import UUID

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.content.references import replace_mention_label
from uniffy.core.models.chat.channel import ChatChannel
from uniffy.core.models.chat.message import ChatMessage
from uniffy.core.models.chat.message_revision import ChatMessageRevision
from uniffy.core.search.indexer import build_content_urn
from uniffy.core.types import ContentType
from uniffy.core.users.relabel import relabel_cut_preview, stage_preview_relabel

_BATCH_SIZE = 200
# How much of a message its notifications quote.
_PREVIEW_LENGTH = 200


async def relabel_mentions(
    session: AsyncSession, organization_id: UUID, urn: str, label: str
) -> AsyncIterator[list[UUID]]:
    """Yields the messages changed by each committed batch; their search documents quote the
    old label until the caller indexes them again.
    """
    last_id: UUID | None = None
    while True:
        query = (
            select(ChatMessage.id, ChatMessage.channel_id, ChatMessage.content)
            .join(ChatChannel, ChatChannel.id == ChatMessage.channel_id)
            .where(
                ChatChannel.organization_id == organization_id,
                # Every writer of a message keeps this column in step with its text.
                ChatMessage.mentioned_urns.contains([urn]),
            )
            .order_by(ChatMessage.id)
            .limit(_BATCH_SIZE)
        )
        if last_id is not None:
            query = query.where(ChatMessage.id > last_id)
        rows = (await session.execute(query)).all()
        if not rows:
            return
        changed: list[UUID] = []
        for message_id, channel_id, content in rows:
            renamed = replace_mention_label(content, urn, label)
            if renamed == content:
                continue
            await session.execute(
                update(ChatMessage).where(ChatMessage.id == message_id).values(content=renamed)
            )
            preview = relabel_cut_preview(content, _PREVIEW_LENGTH, urn)
            if preview is not None:
                await stage_preview_relabel(
                    session,
                    organization_id,
                    build_content_urn(ContentType.CHAT, channel_id),
                    previous=content[:_PREVIEW_LENGTH],
                    renamed=preview,
                )
            changed.append(message_id)
        await session.commit()
        last_id = rows[-1][0]
        if changed:
            yield changed


async def relabel_revision_mentions(
    session: AsyncSession, organization_id: UUID, urn: str, label: str
) -> None:
    """An edit history quotes each earlier text, and the label in it would keep the old name."""
    last_id: UUID | None = None
    while True:
        query = (
            select(ChatMessageRevision.id, ChatMessageRevision.content)
            .join(ChatMessage, ChatMessage.id == ChatMessageRevision.message_id)
            .join(ChatChannel, ChatChannel.id == ChatMessage.channel_id)
            .where(
                ChatChannel.organization_id == organization_id,
                ChatMessageRevision.content.contains(urn, autoescape=True),
            )
            .order_by(ChatMessageRevision.id)
            .limit(_BATCH_SIZE)
        )
        if last_id is not None:
            query = query.where(ChatMessageRevision.id > last_id)
        rows = (await session.execute(query)).all()
        if not rows:
            return
        for revision_id, content in rows:
            renamed = replace_mention_label(content, urn, label)
            if renamed != content:
                await session.execute(
                    update(ChatMessageRevision)
                    .where(ChatMessageRevision.id == revision_id)
                    .values(content=renamed)
                )
        await session.commit()
        last_id = rows[-1][0]
