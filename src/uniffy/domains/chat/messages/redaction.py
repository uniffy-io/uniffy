"""Take one person's words and name out of message rows that stay in place."""

from uuid import UUID

from sqlalchemy import ColumnElement, String, cast, delete, exists, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import InstrumentedAttribute, aliased

from uniffy.core.content.references import replace_mention_label
from uniffy.core.models.chat.channel import ChatChannel
from uniffy.core.models.chat.channel_member import ChatChannelMember
from uniffy.core.models.chat.draft import ChatDraft
from uniffy.core.models.chat.message import ChatMessage, ChatMessageMetadataKey, SenderType
from uniffy.core.models.chat.reaction import ChatReaction
from uniffy.core.models.chat.read_cursor import ChatReadCursor
from uniffy.core.search.indexer import build_content_urn
from uniffy.core.types import ContentType, SubjectType
from uniffy.domains.chat.access import PERSONAL_CHANNEL_TYPES
from uniffy.domains.chat.messages.converters import get_thread_reply_metadata

_FORWARD = ChatMessageMetadataKey.FORWARD.value
_THREAD_REPLY = ChatMessageMetadataKey.THREAD_REPLY.value
_SNAPSHOT = "snapshot"
_CHANNEL_NAME = "channel_name"
_FORWARD_BATCH = 200
_JSON_OBJECT = "object"
_EMPTY_SNAPSHOT = {"sender_name": "", "content": "", "attachments": []}


def blank_message(message: ChatMessage) -> None:
    """Leaves a marker row: its ids, timestamps and place in a thread, and nothing a person wrote."""
    thread_reply = get_thread_reply_metadata(message.message_metadata)
    structure = {_THREAD_REPLY: thread_reply} if thread_reply is not None else None
    message.content = ""
    message.mentioned_urns = None
    message.mentioned_agent_ids = None
    message.client_message_id = None
    message.request_fingerprint = None
    if message.message_metadata != structure:
        message.message_metadata = structure


async def remove_reactions(session: AsyncSession, organization_id: UUID, user_id: UUID) -> None:
    """Reaction chips are counted from these rows on every read, so no summary needs repair."""
    in_organization = exists(
        select(ChatMessage.id)
        .join(ChatChannel, ChatChannel.id == ChatMessage.channel_id)
        .where(
            ChatMessage.id == ChatReaction.message_id,
            ChatChannel.organization_id == organization_id,
        )
    )
    await session.execute(
        delete(ChatReaction).where(ChatReaction.user_id == user_id, in_organization)
    )
    await session.commit()


def wrote_in(channel_id: InstrumentedAttribute[UUID], user_id: UUID) -> ColumnElement[bool]:
    """Sending needs a membership, so a message the person sent proves they were in the channel
    even after a removal took their membership row.
    """
    sent = aliased(ChatMessage)
    return channel_id.in_(
        select(sent.channel_id).where(sent.sender_id == user_id, sent.sender_type == SenderType.USER)
    )


def opened(channel_id: InstrumentedAttribute[UUID], user_id: UUID) -> ColumnElement[bool]:
    """A read position or a draft outlives a membership like a message does. A moderator leaves
    one in a conversation that was never theirs, so alone it does not prove a membership.
    """
    return or_(
        channel_id.in_(select(ChatReadCursor.channel_id).where(ChatReadCursor.user_id == user_id)),
        channel_id.in_(select(ChatDraft.channel_id).where(ChatDraft.user_id == user_id)),
    )


def took_part(channel: type[ChatChannel], user_id: UUID) -> ColumnElement[bool]:
    membership = exists(
        select(ChatChannelMember.channel_id).where(
            ChatChannelMember.channel_id == channel.id,
            ChatChannelMember.subject_type == SubjectType.USER,
            ChatChannelMember.subject_id == user_id,
        )
    )
    return or_(channel.owner_id == user_id, membership, wrote_in(channel.id, user_id))


async def scrub_forward_snapshots(
    session: AsyncSession,
    *,
    organization_id: UUID,
    user_id: UUID,
    display_name: str,
    empties_orphaned_copies: bool,
) -> None:
    """The copy a forward keeps of a message that is gone is emptied, whoever sent it, unless the
    caller keeps such copies; the copy of the person's surviving message only loses their name. A
    forward out of a conversation also quotes its title, which is built from the participants'
    names, and a copy of anyone's message that mentions the person keeps the mention with their
    name taken out.
    """
    urn = build_content_urn(ContentType.USER, user_id)
    source_channel = aliased(ChatChannel)
    is_source = (
        source_channel.organization_id == organization_id,
        cast(source_channel.id, String)
        == ChatMessage.message_metadata[(_FORWARD, "channel_id")].astext,
    )
    source_channel_exists = exists(select(source_channel.id).where(*is_source))
    from_their_conversation = exists(
        select(source_channel.id).where(
            *is_source,
            source_channel.channel_type.in_(PERSONAL_CHANNEL_TYPES),
            took_part(source_channel, user_id),
        )
    )
    candidates = (
        select(ChatMessage)
        .where(
            ChatMessage.channel_id.in_(
                select(ChatChannel.id).where(ChatChannel.organization_id == organization_id)
            ),
            func.jsonb_typeof(ChatMessage.message_metadata[(_FORWARD, _SNAPSHOT)]) == _JSON_OBJECT,
            or_(
                ChatMessage.message_metadata[(_FORWARD, _SNAPSHOT, "sender_id")].astext
                == str(user_id),
                ~source_channel_exists,
                from_their_conversation,
                ChatMessage.message_metadata[(_FORWARD, _SNAPSHOT, "content")].astext.contains(
                    urn, autoescape=True
                ),
            ),
        )
        .order_by(ChatMessage.id)
        .limit(_FORWARD_BATCH)
    )
    last_id: UUID | None = None
    while True:
        page = candidates if last_id is None else candidates.where(ChatMessage.id > last_id)
        forwards = list((await session.execute(page)).scalars().all())
        if not forwards:
            return
        last_id = forwards[-1].id
        live_sources = await _live_source_ids(session, organization_id, forwards)
        source_names = await _source_channel_names(session, organization_id, forwards)
        for forward in forwards:
            metadata = forward.message_metadata or {}
            context = metadata[_FORWARD]
            snapshot = context[_SNAPSHOT]
            scrubbed = {**context, **_source_title(context, source_names)}
            orphaned = _reference(context, "message_id") not in live_sources
            if orphaned and empties_orphaned_copies:
                scrubbed[_SNAPSHOT] = {**snapshot, **_EMPTY_SNAPSHOT}
            else:
                kept = dict(snapshot)
                content = snapshot.get("content")
                if isinstance(content, str):
                    kept["content"] = replace_mention_label(content, urn, display_name)
                if snapshot.get("sender_id") == str(user_id):
                    kept["sender_name"] = display_name
                if kept != snapshot:
                    scrubbed[_SNAPSHOT] = kept
            if scrubbed != context:
                forward.message_metadata = {**metadata, _FORWARD: scrubbed}
        await session.commit()


def _source_title(context: dict, source_names: dict[UUID, str | None]) -> dict[str, str]:
    """A channel that is gone leaves no title to quote; a conversation shows the one it has now,
    and any other channel keeps the name it was forwarded under.
    """
    channel_id = _reference(context, "channel_id")
    if channel_id not in source_names:
        return {_CHANNEL_NAME: ""}
    current = source_names[channel_id]
    return {} if current is None else {_CHANNEL_NAME: current}


def _reference(context: dict, key: str) -> UUID | None:
    try:
        return UUID(str(context.get(key)))
    except ValueError:
        return None


def _referenced(forwards: list[ChatMessage], key: str) -> set[UUID]:
    found = (_reference((forward.message_metadata or {})[_FORWARD], key) for forward in forwards)
    return {reference for reference in found if reference is not None}


async def _source_channel_names(
    session: AsyncSession, organization_id: UUID, forwards: list[ChatMessage]
) -> dict[UUID, str | None]:
    """Every source channel that still exists; only a conversation maps to its current name."""
    channel_ids = _referenced(forwards, "channel_id")
    if not channel_ids:
        return {}
    rows = await session.execute(
        select(ChatChannel.id, ChatChannel.name, ChatChannel.channel_type).where(
            ChatChannel.id.in_(channel_ids), ChatChannel.organization_id == organization_id
        )
    )
    return {
        channel_id: name if channel_type in PERSONAL_CHANNEL_TYPES else None
        for channel_id, name, channel_type in rows.all()
    }


async def _live_source_ids(
    session: AsyncSession, organization_id: UUID, forwards: list[ChatMessage]
) -> set[UUID]:
    source_ids = _referenced(forwards, "message_id")
    if not source_ids:
        return set()
    return set(
        (
            await session.execute(
                select(ChatMessage.id)
                .join(ChatChannel, ChatChannel.id == ChatMessage.channel_id)
                .where(
                    ChatMessage.id.in_(source_ids),
                    ChatMessage.is_deleted.is_(False),
                    ChatChannel.organization_id == organization_id,
                    ChatChannel.is_deleted.is_(False),
                )
            )
        )
        .scalars()
        .all()
    )
