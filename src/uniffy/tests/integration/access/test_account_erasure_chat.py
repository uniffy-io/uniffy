"""What erasing an account leaves of the person's channels, messages and reactions, on real rows."""

from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace as NS
from uuid import UUID

import pytest
import pytest_asyncio
from sqlalchemy import delete, func, select, update

from uniffy.core.audit.actions import Action
from uniffy.core.models.audit.event import AuditEvent
from uniffy.core.models.bookmarks.bookmark import Bookmark
from uniffy.core.models.chat.channel import ChannelType, ChatChannel, ChatChannelStats
from uniffy.core.models.chat.channel_member import ChannelRole, ChatChannelMember
from uniffy.core.models.chat.channel_resource import ChatChannelResource
from uniffy.core.models.chat.draft import ChatDraft
from uniffy.core.models.chat.message import ChatMessage, ChatMessageMetadataKey, SenderType
from uniffy.core.models.chat.message_revision import ChatMessageRevision
from uniffy.core.models.chat.reaction import ChatReaction
from uniffy.core.models.chat.read_cursor import ChatReadCursor
from uniffy.core.models.chat.thread import ChatThreadParticipant, ChatThreadStats
from uniffy.core.models.chat.thread_follow import ChatThreadFollow
from uniffy.core.models.files.attachment import Attachment
from uniffy.core.models.files.file import File
from uniffy.core.models.login.user import User
from uniffy.core.models.permissions.content_access_request import ContentAccessRequest
from uniffy.core.search.engine import SearchEngineError
from uniffy.core.search.indexer import build_content_urn
from uniffy.core.types import AccessMode, ContentType, SubjectType, generate_id
from uniffy.core.users.erasure import ERASED_DISPLAY_NAME, ErasureScope, ErasureServices
from uniffy.domains.chat.erasure import erase_chat_content
from uniffy.domains.chat.messages.operations import ChatMessageOperations
from uniffy.domains.chat.messages.stats import bump_channel_message_stats
from uniffy.domains.chat.resources.operations import ChatResourceOperations
from uniffy.domains.chat.threads.replies import record_thread_reply
from uniffy.tests.integration.access.recording_search import (
    RecordingSearchEngine,
    recording_indexer,
)
from uniffy.tests.integration.access.recording_storage import RecordingStorage

pytestmark = pytest.mark.asyncio(loop_scope="session")

_MEMBER_NAME = "Member Tester"
_PEER_NAME = "Peer Tester"
_EMOJI = "ok"
_FORWARD = ChatMessageMetadataKey.FORWARD.value
_KEPT = "still here"
_GREETING = "hello"
_ANSWER = "hi back"
_TOPIC = "thoughts?"
_MEMBER_SLUG = "member"
_SOURCE_NAME = "source"


@pytest_asyncio.fixture(loop_scope="session")
async def chat(session, access) -> AsyncIterator[NS]:
    """The member's account is locked, as it is by the time an erasure runs."""
    await session.execute(update(User).where(User.id == access.member_id).values(is_active=False))
    await session.commit()
    engine = RecordingSearchEngine()
    try:
        yield NS(engine=engine, indexer=recording_indexer(engine), storage=RecordingStorage())
    finally:
        await session.rollback()
        await session.execute(
            delete(Attachment).where(Attachment.organization_id.in_(access.org_ids))
        )
        await session.execute(delete(File).where(File.organization_id.in_(access.org_ids)))
        await session.commit()


async def _erase(
    session,
    access,
    chat: NS,
    *,
    organization_continues: bool = True,
    delete_authored_content: bool = False,
) -> None:
    await erase_chat_content(
        session,
        ErasureScope(
            user_id=access.member_id,
            organization_id=access.org_id,
            organization_continues=organization_continues,
            delete_authored_content=delete_authored_content,
        ),
        ErasureServices(search_indexer=chat.indexer, storage=chat.storage),
    )


async def _channel(
    session,
    access,
    *,
    owner_id: UUID,
    members: dict[UUID, ChannelRole],
    channel_type: ChannelType = ChannelType.PRIVATE,
    name: str | None = None,
    organization_id: UUID | None = None,
    **flags: bool,
) -> ChatChannel:
    """Members join one minute apart, in the order given."""
    suffix = generate_id().hex[-10:]
    channel = ChatChannel(
        organization_id=organization_id or access.org_id,
        owner_id=owner_id,
        name=name or f"erasure-{suffix}",
        slug=f"erasure-{suffix}",
        channel_type=channel_type,
        **flags,
    )
    session.add(channel)
    await session.flush()
    first_joined = datetime.now(UTC) - timedelta(days=1)
    session.add(ChatChannelStats(channel_id=channel.id, member_count=len(members)))
    session.add_all([
        ChatChannelMember(
            channel_id=channel.id,
            subject_type=SubjectType.USER,
            subject_id=user_id,
            user_id=user_id,
            role=role,
            joined_at=first_joined + timedelta(minutes=position),
        )
        for position, (user_id, role) in enumerate(members.items())
    ])
    await session.commit()
    return channel


async def _former_conversation(session, access) -> ChatChannel:
    """A colleague started it; removal from the organization took the person's membership row."""
    return await _channel(
        session,
        access,
        owner_id=access.peer_id,
        members={access.peer_id: ChannelRole.OWNER},
        channel_type=ChannelType.DIRECT,
        name=f"{_MEMBER_NAME}, {_PEER_NAME}",
    )


async def _message(
    session,
    channel: ChatChannel,
    sender_id: UUID,
    content: str,
    *,
    root: ChatMessage | None = None,
    **fields,
) -> ChatMessage:
    now = datetime.now(UTC)
    message = ChatMessage(
        channel_id=channel.id,
        sender_id=sender_id,
        sender_type=SenderType.USER,
        content=content,
        root_id=root.id if root else None,
        **fields,
    )
    session.add(message)
    await session.flush()
    await bump_channel_message_stats(session, channel.id, at=now, is_root=root is None)
    if root is not None:
        await record_thread_reply(
            session,
            root_message_id=root.id,
            channel_id=channel.id,
            sender_type=SenderType.USER,
            sender_id=sender_id,
            at=now,
            root_message=root,
        )
    await session.commit()
    return message


async def _react(session, message: ChatMessage, user_id: UUID) -> None:
    session.add(ChatReaction(message_id=message.id, user_id=user_id, emoji=_EMOJI))
    await session.commit()


async def _revise(session, message: ChatMessage, previous: str) -> None:
    session.add(
        ChatMessageRevision(
            message_id=message.id, revision_no=1, content=previous, edited_by=message.sender_id
        )
    )
    await session.commit()


async def _attach(session, access, message: ChatMessage) -> File:
    suffix = generate_id().hex[-10:]
    file = File(
        organization_id=access.org_id,
        owner_id=message.sender_id,
        filename=f"erasure-{suffix}.txt",
        original_filename=f"erasure-{suffix}.txt",
        mime_type="text/plain",
        size_bytes=10,
        storage_key=f"erasure/{suffix}",
        storage_bucket="erasure",
    )
    session.add(file)
    await session.flush()
    session.add(
        Attachment(
            organization_id=access.org_id,
            file_id=file.id,
            source_file_id=file.id,
            content_type=ContentType.CHAT_MESSAGE,
            content_id=message.id,
            attached_by_user_id=message.sender_id,
        )
    )
    await session.commit()
    return file


async def _index(session, chat: NS, channel: ChatChannel, message: ChatMessage) -> None:
    members = (
        await session.execute(
            select(ChatChannelMember.subject_id).where(ChatChannelMember.channel_id == channel.id)
        )
    ).scalars()
    await ChatMessageOperations(session, search_indexer=chat.indexer).project_message_index(
        message, channel, list(members)
    )


async def _forward(
    session,
    target: ChatChannel,
    sender_id: UUID,
    source: ChatMessage,
    sender_name: str,
    *,
    channel_name: str = _SOURCE_NAME,
) -> ChatMessage:
    return await _message(
        session,
        target,
        sender_id,
        "see this",
        message_metadata={
            _FORWARD: {
                "message_id": str(source.id),
                "channel_id": str(source.channel_id),
                "channel_name": channel_name,
                "snapshot": {
                    "sender_id": str(source.sender_id),
                    "sender_type": SenderType.USER.value,
                    "sender_name": sender_name,
                    "created_at": source.created_at.isoformat(),
                    "content": source.content,
                    "attachments": [{"file_id": str(generate_id()), "filename": "plan.txt"}],
                },
            }
        },
    )


async def _row(session, model, *conditions):
    return (
        await session.execute(
            select(model).where(*conditions).execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()


async def _count(session, model, *conditions) -> int:
    return (
        await session.execute(select(func.count()).select_from(model).where(*conditions))
    ).scalar_one()


async def _membership(session, channel_id: UUID, user_id: UUID) -> ChatChannelMember | None:
    return await _row(
        session,
        ChatChannelMember,
        ChatChannelMember.channel_id == channel_id,
        ChatChannelMember.subject_id == user_id,
    )


def _sender_name(chat: NS, message: ChatMessage) -> str | None:
    document = chat.engine.indexed(ContentType.CHAT_MESSAGE, message.id)
    return document["metadata"]["sender_name"] if document else None


class TestOwnedChannels:
    async def test_a_private_conversation_is_destroyed_with_everything_stored_for_it(
        self, session, access, chat
    ) -> None:
        own = await _channel(
            session,
            access,
            owner_id=access.member_id,
            members={access.member_id: ChannelRole.OWNER},
            channel_type=ChannelType.DIRECT,
            is_self_dm=True,
        )
        note = await _message(session, own, access.member_id, "note to self")
        reply = await _message(session, own, access.member_id, "and more", root=note)
        await _revise(session, note, "first draft")
        await _react(session, note, access.member_id)
        file = await _attach(session, access, note)
        await _index(session, chat, own, note)
        agent_chat = await _channel(
            session,
            access,
            owner_id=access.member_id,
            members={access.member_id: ChannelRole.OWNER},
            channel_type=ChannelType.DIRECT,
            is_agent_dm=True,
        )
        asked = await _message(session, agent_chat, access.member_id, "question")
        await chat.indexer.index(
            urn=f"urn:uniffy:content:AGENT_CHAT:{agent_chat.id}",
            organization_id=access.org_id,
            title=agent_chat.name,
            entity_type=ContentType.AGENT_CHAT.value,
            url_path=f"/chat/{agent_chat.id}",
            owner_id=access.member_id,
            access_mode=AccessMode.EXPLICIT_MEMBERS,
            baseline_role=None,
        )
        general = await _channel(
            session,
            access,
            owner_id=access.owner_id,
            members={access.owner_id: ChannelRole.OWNER, access.member_id: ChannelRole.MEMBER},
            channel_type=ChannelType.PUBLIC,
        )
        shared = await _forward(session, general, access.member_id, note, _MEMBER_NAME)

        await _erase(session, access, chat)

        assert await _count(session, ChatChannel, ChatChannel.id.in_([own.id, agent_chat.id])) == 0
        assert chat.engine.indexed(ContentType.AGENT_CHAT, agent_chat.id) is None
        # The copy a forward kept of the destroyed note is emptied; the forward itself stays.
        forward = await _row(session, ChatMessage, ChatMessage.id == shared.id)
        copy = forward.message_metadata[_FORWARD]["snapshot"]
        assert (copy["sender_name"], copy["content"], copy["attachments"]) == ("", "", [])
        assert forward.is_deleted is False
        assert (
            await _count(session, ChatMessage, ChatMessage.id.in_([note.id, reply.id, asked.id]))
            == 0
        )
        assert await _count(session, ChatReaction, ChatReaction.message_id == note.id) == 0
        assert (
            await _count(session, ChatMessageRevision, ChatMessageRevision.message_id == note.id)
            == 0
        )
        assert await _count(session, Attachment, Attachment.content_id == note.id) == 0
        assert await _count(session, File, File.id == file.id) == 0
        assert file.storage_key in chat.storage.deleted
        assert chat.engine.indexed(ContentType.CHAT_MESSAGE, note.id) is None

    async def test_what_other_people_pointed_at_a_destroyed_channel_goes_with_it(
        self, session, access, chat
    ) -> None:
        private = await _channel(
            session, access, owner_id=access.member_id, members={access.member_id: ChannelRole.OWNER}
        )
        said = await _message(session, private, access.member_id, "plans")
        general = await _channel(
            session,
            access,
            owner_id=access.owner_id,
            members={access.owner_id: ChannelRole.OWNER},
            channel_type=ChannelType.PUBLIC,
        )
        private_urn = build_content_urn(ContentType.CHAT, private.id)
        session.add_all([
            *(
                Bookmark(
                    user_id=access.admin_id,
                    organization_id=access.org_id,
                    urn=build_content_urn(content_type, content_id),
                    content_type=content_type,
                )
                for content_type, content_id in (
                    (ContentType.CHAT, private.id),
                    (ContentType.CHAT_MESSAGE, said.id),
                    (ContentType.CHAT, general.id),
                )
            ),
            ContentAccessRequest(
                organization_id=access.org_id,
                requester_id=access.peer_id,
                requested_urn=private_urn,
                original_content_type=ContentType.CHAT,
                original_content_id=private.id,
                canonical_content_type=ContentType.CHAT,
                canonical_content_id=private.id,
            ),
        ])
        await session.commit()
        general_urn = build_content_urn(ContentType.CHAT, general.id)

        await _erase(session, access, chat)

        assert await _count(session, ChatChannel, ChatChannel.id == private.id) == 0
        bookmarked = await session.scalars(
            select(Bookmark.urn).where(Bookmark.organization_id == access.org_id)
        )
        assert bookmarked.all() == [general_urn]
        assert (
            await _count(
                session,
                ContentAccessRequest,
                ContentAccessRequest.organization_id == access.org_id,
            )
            == 0
        )

    async def test_a_shared_channel_passes_to_its_highest_ranked_member(
        self, session, access, chat
    ) -> None:
        ranked = await _channel(
            session,
            access,
            owner_id=access.member_id,
            members={
                access.member_id: ChannelRole.OWNER,
                access.peer_id: ChannelRole.MEMBER,
                access.admin_id: ChannelRole.ADMIN,
            },
        )
        kept = await _message(session, ranked, access.peer_id, _KEPT)
        equal = await _channel(
            session,
            access,
            owner_id=access.member_id,
            members={
                access.member_id: ChannelRole.OWNER,
                access.peer_id: ChannelRole.MEMBER,
                access.owner_id: ChannelRole.MEMBER,
            },
        )

        await _erase(session, access, chat)

        assert (await _row(session, ChatChannel, ChatChannel.id == ranked.id)).owner_id == (
            access.admin_id
        )
        assert (await _membership(session, ranked.id, access.admin_id)).role is ChannelRole.OWNER
        assert (await _membership(session, ranked.id, access.peer_id)).role is ChannelRole.MEMBER
        assert (await _row(session, ChatMessage, ChatMessage.id == kept.id)).content == _KEPT
        # Equal roles: the longest-standing member takes over.
        assert (await _row(session, ChatChannel, ChatChannel.id == equal.id)).owner_id == (
            access.peer_id
        )
        recorded = await _row(
            session,
            AuditEvent,
            AuditEvent.resource_id == ranked.id,
            AuditEvent.action == Action.CHAT_CHANNEL_MEMBER_ROLE_CHANGED,
        )
        assert recorded.details["target_user_id"] == str(access.admin_id)
        assert recorded.details["previous_owner_id"] == str(access.member_id)

    async def test_nothing_is_handed_to_someone_outside_the_channel(
        self, session, access, chat
    ) -> None:
        alone = await _channel(
            session, access, owner_id=access.member_id, members={access.member_id: ChannelRole.OWNER}
        )
        # The ghost's organization membership is inactive, so the channel reaches nobody.
        with_ghost = await _channel(
            session,
            access,
            owner_id=access.member_id,
            members={access.member_id: ChannelRole.OWNER, access.ghost_id: ChannelRole.ADMIN},
        )
        elsewhere = await _channel(
            session,
            access,
            owner_id=access.member_id,
            members={access.member_id: ChannelRole.OWNER},
            organization_id=access.other_org_id,
        )

        await _erase(session, access, chat)

        assert await _count(session, ChatChannel, ChatChannel.id.in_([alone.id, with_ghost.id])) == 0
        # Another organization's rows belong to another run.
        untouched = await _row(session, ChatChannel, ChatChannel.id == elsewhere.id)
        assert untouched.owner_id == access.member_id
        assert await _membership(session, elsewhere.id, access.member_id) is not None

    async def test_a_channel_whose_only_other_member_is_locked_stays_without_a_new_owner(
        self, session, access, chat
    ) -> None:
        waiting = await _channel(
            session,
            access,
            owner_id=access.member_id,
            members={access.member_id: ChannelRole.OWNER, access.peer_id: ChannelRole.ADMIN},
        )
        from_peer = await _message(session, waiting, access.peer_id, _KEPT)
        await session.execute(update(User).where(User.id == access.peer_id).values(is_active=False))
        await session.commit()

        await _erase(session, access, chat)

        channel = await _row(session, ChatChannel, ChatChannel.id == waiting.id)
        assert (channel.owner_id, channel.is_deleted) == (access.member_id, False)
        assert (await _membership(session, waiting.id, access.peer_id)).role is ChannelRole.ADMIN
        assert await _membership(session, waiting.id, access.member_id) is None
        assert (await _row(session, ChatMessage, ChatMessage.id == from_peer.id)).content == _KEPT

    async def test_a_channel_already_deleted_is_destroyed_instead_of_handed_over(
        self, session, access, chat
    ) -> None:
        trashed = await _channel(
            session,
            access,
            owner_id=access.member_id,
            members={access.member_id: ChannelRole.OWNER, access.peer_id: ChannelRole.ADMIN},
            is_deleted=True,
        )
        said = await _message(session, trashed, access.member_id, "hidden, not gone")

        await _erase(session, access, chat)

        assert await _count(session, ChatChannel, ChatChannel.id == trashed.id) == 0
        assert await _count(session, ChatMessage, ChatMessage.id == said.id) == 0

    async def test_a_public_channel_nobody_joined_goes_to_the_organization_owner(
        self, session, access, chat
    ) -> None:
        announcements = await _channel(
            session,
            access,
            owner_id=access.member_id,
            members={access.member_id: ChannelRole.OWNER},
            channel_type=ChannelType.PUBLIC,
        )

        await _erase(session, access, chat)

        channel = await _row(session, ChatChannel, ChatChannel.id == announcements.id)
        assert channel.owner_id == access.owner_id
        assert (await _membership(session, channel.id, access.owner_id)).role is ChannelRole.OWNER
        assert await _membership(session, channel.id, access.member_id) is None
        stats = await _row(session, ChatChannelStats, ChatChannelStats.channel_id == channel.id)
        assert stats.member_count == 1


class TestConversations:
    async def test_a_direct_conversation_stays_for_the_other_person(
        self, session, access, chat
    ) -> None:
        direct = await _channel(
            session,
            access,
            owner_id=access.member_id,
            members={access.member_id: ChannelRole.OWNER, access.peer_id: ChannelRole.MEMBER},
            channel_type=ChannelType.DIRECT,
            name=f"{_MEMBER_NAME}, {_PEER_NAME}",
        )
        from_member = await _message(session, direct, access.member_id, _GREETING)
        from_peer = await _message(session, direct, access.peer_id, _ANSWER)
        await _index(session, chat, direct, from_member)
        await _index(session, chat, direct, from_peer)

        await _erase(session, access, chat)

        channel = await _row(session, ChatChannel, ChatChannel.id == direct.id)
        assert channel.owner_id == access.peer_id
        assert channel.name == f"{ERASED_DISPLAY_NAME}, {_PEER_NAME}"
        assert _MEMBER_SLUG not in channel.slug
        assert await _membership(session, direct.id, access.member_id) is None
        assert (await _row(session, ChatMessage, ChatMessage.id == from_peer.id)).content == (
            _ANSWER
        )
        assert (await _row(session, ChatMessage, ChatMessage.id == from_member.id)).content == (
            _GREETING
        )
        peer_document = chat.engine.indexed(ContentType.CHAT_MESSAGE, from_peer.id)
        assert _MEMBER_NAME not in str(peer_document["metadata"])
        assert str(access.member_id) not in peer_document["shared_user_ids"]
        assert _sender_name(chat, from_member) == ERASED_DISPLAY_NAME

    async def test_a_conversation_waits_for_a_locked_counterpart_who_can_return(
        self, session, access, chat
    ) -> None:
        direct = await _channel(
            session,
            access,
            owner_id=access.member_id,
            members={access.member_id: ChannelRole.OWNER, access.peer_id: ChannelRole.MEMBER},
            channel_type=ChannelType.DIRECT,
            name=f"{_MEMBER_NAME}, {_PEER_NAME}",
        )
        from_peer = await _message(session, direct, access.peer_id, _ANSWER)
        # Deactivated or in their own grace period: locked, with nothing erased yet.
        await session.execute(update(User).where(User.id == access.peer_id).values(is_active=False))
        await session.commit()

        await _erase(session, access, chat)

        channel = await _row(session, ChatChannel, ChatChannel.id == direct.id)
        # An inactive account cannot own it, so it stays with the anonymous placeholder.
        assert (channel.owner_id, channel.is_deleted) == (access.member_id, False)
        assert channel.name == f"{ERASED_DISPLAY_NAME}, {_PEER_NAME}"
        assert (await _row(session, ChatMessage, ChatMessage.id == from_peer.id)).content == _ANSWER
        assert await _membership(session, direct.id, access.peer_id) is not None
        assert await _membership(session, direct.id, access.member_id) is None

    async def test_a_conversation_with_an_erased_counterpart_is_destroyed(
        self, session, access, chat
    ) -> None:
        direct = await _channel(
            session,
            access,
            owner_id=access.member_id,
            members={access.member_id: ChannelRole.OWNER, access.peer_id: ChannelRole.MEMBER},
            channel_type=ChannelType.DIRECT,
            name=f"{_MEMBER_NAME}, {_PEER_NAME}",
        )
        from_peer = await _message(session, direct, access.peer_id, _ANSWER)
        started_by_peer = await _channel(
            session,
            access,
            owner_id=access.peer_id,
            members={access.peer_id: ChannelRole.OWNER, access.member_id: ChannelRole.MEMBER},
            channel_type=ChannelType.GROUP_DM,
        )
        await session.execute(
            update(User)
            .where(User.id == access.peer_id)
            .values(is_active=False, erased_at=datetime.now(UTC))
        )
        await session.commit()

        await _erase(session, access, chat)

        assert (
            await _count(session, ChatChannel, ChatChannel.id.in_([direct.id, started_by_peer.id]))
            == 0
        )
        assert await _count(session, ChatMessage, ChatMessage.id == from_peer.id) == 0

    async def test_a_conversation_started_by_someone_who_left_ends_with_its_last_person(
        self, session, access, chat
    ) -> None:
        # The ghost started it and was removed since, which took their membership row.
        orphaned = await _channel(
            session,
            access,
            owner_id=access.ghost_id,
            members={access.member_id: ChannelRole.MEMBER},
            channel_type=ChannelType.DIRECT,
            name=f"Ghost Tester, {_MEMBER_NAME}",
        )
        said = await _message(session, orphaned, access.member_id, "anyone?")
        group = await _channel(
            session,
            access,
            owner_id=access.owner_id,
            members={
                access.owner_id: ChannelRole.OWNER,
                access.member_id: ChannelRole.MEMBER,
                access.peer_id: ChannelRole.MEMBER,
            },
            channel_type=ChannelType.GROUP_DM,
            name=f"Owner Tester, {_MEMBER_NAME}, {_PEER_NAME}",
        )

        await _erase(session, access, chat)

        assert await _count(session, ChatChannel, ChatChannel.id == orphaned.id) == 0
        assert await _count(session, ChatMessage, ChatMessage.id == said.id) == 0
        kept = await _row(session, ChatChannel, ChatChannel.id == group.id)
        assert kept.owner_id == access.owner_id
        assert set(kept.name.split(", ")) == {"Owner Tester", _PEER_NAME}

    async def test_a_name_left_by_an_earlier_departure_is_removed(
        self, session, access, chat
    ) -> None:
        # Removal from the organization deleted the membership row and kept the title; what the
        # person wrote there is the proof that the title names them.
        former = await _channel(
            session,
            access,
            owner_id=access.peer_id,
            members={access.peer_id: ChannelRole.OWNER},
            channel_type=ChannelType.DIRECT,
            name=f"{_MEMBER_NAME}, {_PEER_NAME}",
        )
        await _message(session, former, access.member_id, _GREETING)

        await _erase(session, access, chat)

        channel = await _row(session, ChatChannel, ChatChannel.id == former.id)
        assert channel.name == f"{ERASED_DISPLAY_NAME}, {_PEER_NAME}"
        assert channel.owner_id == access.peer_id

    async def test_a_name_left_in_a_conversation_the_person_only_read_is_removed(
        self, session, access, chat
    ) -> None:
        # They never answered, so no message proves the title names them; their read position
        # and their draft outlived the removal.
        read = await _former_conversation(session, access)
        session.add(ChatReadCursor(channel_id=read.id, user_id=access.member_id))
        drafted = await _former_conversation(session, access)
        session.add(
            ChatDraft(
                user_id=access.member_id,
                organization_id=access.org_id,
                channel_id=drafted.id,
                content="Sorry, only saw this now",
                updated_at=datetime.now(UTC),
            )
        )
        await session.commit()

        await _erase(session, access, chat)

        for former in (read, drafted):
            channel = await _row(session, ChatChannel, ChatChannel.id == former.id)
            assert channel.name == f"{ERASED_DISPLAY_NAME}, {_PEER_NAME}"

    async def test_a_moderators_read_position_does_not_make_a_conversation_theirs(
        self, session, access, chat
    ) -> None:
        # The person looked into a conversation of two other people, one of whom has left since.
        peeked = await _channel(
            session,
            access,
            owner_id=access.peer_id,
            members={access.peer_id: ChannelRole.OWNER},
            channel_type=ChannelType.DIRECT,
            name=f"Ghost Tester, {_PEER_NAME}",
        )
        session.add(ChatReadCursor(channel_id=peeked.id, user_id=access.member_id))
        await session.commit()

        await _erase(session, access, chat)

        channel = await _row(session, ChatChannel, ChatChannel.id == peeked.id)
        assert channel.name == f"Ghost Tester, {_PEER_NAME}"

    async def test_a_conversation_of_other_people_keeps_a_name_that_only_looks_like_the_persons(
        self, session, access, chat
    ) -> None:
        # The peer's counterparts were removed earlier; neither of them is the person erased.
        namesake = f"{_MEMBER_NAME}, {_PEER_NAME}"
        longer_name = f"{_MEMBER_NAME}man, {_PEER_NAME}"
        kept = {}
        for name in (namesake, longer_name):
            channel = await _channel(
                session,
                access,
                owner_id=access.peer_id,
                members={access.peer_id: ChannelRole.OWNER},
                channel_type=ChannelType.DIRECT,
                name=name,
            )
            said = await _message(session, channel, access.peer_id, _ANSWER)
            await _index(session, chat, channel, said)
            kept[channel.id] = (name, channel.slug, said.id)

        await _erase(session, access, chat)

        for channel_id, (name, slug, said_id) in kept.items():
            channel = await _row(session, ChatChannel, ChatChannel.id == channel_id)
            assert (channel.name, channel.slug) == (name, slug)
            document = chat.engine.indexed(ContentType.CHAT_MESSAGE, said_id)
            assert document["metadata"]["channel_name"] == name


class TestMessages:
    async def test_a_mention_in_a_colleagues_message_loses_the_name_everywhere(
        self, session, access, chat
    ) -> None:
        general = await _channel(
            session,
            access,
            owner_id=access.owner_id,
            members={
                access.owner_id: ChannelRole.OWNER,
                access.member_id: ChannelRole.MEMBER,
                access.peer_id: ChannelRole.MEMBER,
            },
            channel_type=ChannelType.PUBLIC,
        )
        urn = build_content_urn(ContentType.USER, access.member_id)
        mention = f"[[[{_MEMBER_NAME}|{urn}]]]"
        asked = await _message(
            session,
            general,
            access.peer_id,
            f"{mention} can you look at this?",
            mentioned_urns=[urn],
        )
        await _revise(session, asked, f"{mention} can you look?")
        await _index(session, chat, general, asked)
        assert _MEMBER_NAME in chat.engine.indexed_text(ContentType.CHAT_MESSAGE, asked.id)

        await _erase(session, access, chat)

        kept = await _row(session, ChatMessage, ChatMessage.id == asked.id)
        assert kept.content == f"[[[{ERASED_DISPLAY_NAME}|{urn}]]] can you look at this?"
        revision = await _row(
            session, ChatMessageRevision, ChatMessageRevision.message_id == asked.id
        )
        assert _MEMBER_NAME not in revision.content
        assert _MEMBER_NAME not in chat.engine.indexed_text(ContentType.CHAT_MESSAGE, asked.id)

    async def test_messages_stay_without_the_name_and_reactions_go(
        self, session, access, chat
    ) -> None:
        general = await _channel(
            session,
            access,
            owner_id=access.owner_id,
            members={
                access.owner_id: ChannelRole.OWNER,
                access.member_id: ChannelRole.MEMBER,
                access.peer_id: ChannelRole.MEMBER,
            },
            channel_type=ChannelType.PUBLIC,
        )
        said = await _message(session, general, access.member_id, "the plan")
        answer = await _message(session, general, access.peer_id, "sounds good")
        await _react(session, answer, access.member_id)
        await _react(session, answer, access.peer_id)
        await _index(session, chat, general, said)
        assert _sender_name(chat, said) == _MEMBER_NAME
        withdrawn = await _message(
            session, general, access.member_id, "said in anger", is_deleted=True
        )
        await _revise(session, withdrawn, "said in rage")
        quoted = await _forward(session, general, access.peer_id, said, _MEMBER_NAME)

        await _erase(session, access, chat)

        kept = await _row(session, ChatMessage, ChatMessage.id == said.id)
        assert (kept.content, kept.is_deleted, kept.sender_id) == (
            "the plan",
            False,
            access.member_id,
        )
        assert _sender_name(chat, said) == ERASED_DISPLAY_NAME
        reactors = (
            await session.execute(
                select(ChatReaction.user_id).where(ChatReaction.message_id == answer.id)
            )
        ).scalars()
        assert list(reactors) == [access.peer_id]
        # A message the person had deleted was hidden, not gone.
        assert (await _row(session, ChatMessage, ChatMessage.id == withdrawn.id)).content == ""
        assert (
            await _count(
                session, ChatMessageRevision, ChatMessageRevision.message_id == withdrawn.id
            )
            == 0
        )
        snapshot = (await _row(session, ChatMessage, ChatMessage.id == quoted.id)).message_metadata[
            _FORWARD
        ]["snapshot"]
        assert (snapshot["sender_name"], snapshot["content"]) == (ERASED_DISPLAY_NAME, "the plan")

    async def test_a_message_that_mentions_its_own_sender_keeps_the_erased_name_in_search(
        self, session, access, chat
    ) -> None:
        general = await _channel(
            session,
            access,
            owner_id=access.owner_id,
            members={access.owner_id: ChannelRole.OWNER, access.member_id: ChannelRole.MEMBER},
            channel_type=ChannelType.PUBLIC,
        )
        urn = build_content_urn(ContentType.USER, access.member_id)
        note_to_self = await _message(
            session,
            general,
            access.member_id,
            f"[[[{_MEMBER_NAME}|{urn}]]] owns this one",
            mentioned_urns=[urn],
        )
        await _index(session, chat, general, note_to_self)

        await _erase(session, access, chat)

        assert _sender_name(chat, note_to_self) == ERASED_DISPLAY_NAME
        assert _MEMBER_NAME not in chat.engine.indexed_text(
            ContentType.CHAT_MESSAGE, note_to_self.id
        )

    async def test_a_forwarded_copy_of_a_colleagues_message_loses_the_mentioned_name(
        self, session, access, chat
    ) -> None:
        general = await _channel(
            session,
            access,
            owner_id=access.owner_id,
            members={
                access.owner_id: ChannelRole.OWNER,
                access.member_id: ChannelRole.MEMBER,
                access.peer_id: ChannelRole.MEMBER,
            },
            channel_type=ChannelType.PUBLIC,
        )
        urn = build_content_urn(ContentType.USER, access.member_id)
        asked = await _message(
            session,
            general,
            access.owner_id,
            f"ask [[[{_MEMBER_NAME}|{urn}]]]",
            mentioned_urns=[urn],
        )
        quoted = await _forward(session, general, access.peer_id, asked, "Owner Tester")

        await _erase(session, access, chat)

        snapshot = (await _row(session, ChatMessage, ChatMessage.id == quoted.id)).message_metadata[
            _FORWARD
        ]["snapshot"]
        assert (snapshot["sender_name"], snapshot["content"]) == (
            "Owner Tester",
            f"ask [[[{ERASED_DISPLAY_NAME}|{urn}]]]",
        )

    async def test_authored_content_is_destroyed_on_request(self, session, access, chat) -> None:
        general = await _channel(
            session,
            access,
            owner_id=access.owner_id,
            members={
                access.owner_id: ChannelRole.OWNER,
                access.member_id: ChannelRole.MEMBER,
                access.peer_id: ChannelRole.MEMBER,
            },
            channel_type=ChannelType.PUBLIC,
        )
        topic = await _message(session, general, access.peer_id, _TOPIC)
        said = await _message(session, general, access.member_id, "my secret plan", root=topic)
        await _revise(session, said, "my first plan")
        await _react(session, said, access.peer_id)
        await _react(session, topic, access.member_id)
        file = await _attach(session, access, said)
        await _index(session, chat, general, said)
        quoted = await _forward(session, general, access.peer_id, said, _MEMBER_NAME)
        before = await _row(session, ChatChannelStats, ChatChannelStats.channel_id == general.id)
        messages_before = before.message_count

        await _erase(session, access, chat, delete_authored_content=True)

        marker = await _row(session, ChatMessage, ChatMessage.id == said.id)
        assert (marker.content, marker.is_deleted, marker.root_id) == ("", True, topic.id)
        assert marker.deleted_at is not None
        assert (
            await _count(session, ChatMessageRevision, ChatMessageRevision.message_id == said.id)
            == 0
        )
        assert await _count(session, Attachment, Attachment.content_id == said.id) == 0
        assert await _count(session, File, File.id == file.id) == 0
        assert file.storage_key in chat.storage.deleted
        assert chat.engine.indexed(ContentType.CHAT_MESSAGE, said.id) is None
        # Other people's reaction to it stays; the person's own reactions go.
        assert await _count(session, ChatReaction, ChatReaction.message_id == said.id) == 1
        assert await _count(session, ChatReaction, ChatReaction.user_id == access.member_id) == 0
        snapshot = (await _row(session, ChatMessage, ChatMessage.id == quoted.id)).message_metadata[
            _FORWARD
        ]["snapshot"]
        assert (snapshot["sender_name"], snapshot["content"], snapshot["attachments"]) == (
            "",
            "",
            [],
        )
        after = await _row(session, ChatChannelStats, ChatChannelStats.channel_id == general.id)
        assert after.message_count == messages_before - 1
        thread = await _row(session, ChatThreadStats, ChatThreadStats.root_message_id == topic.id)
        assert thread.reply_count == 0
        assert (await _row(session, ChatMessage, ChatMessage.id == topic.id)).content == _TOPIC

    async def test_a_forward_stops_quoting_the_persons_name_in_a_conversation_title(
        self, session, access, chat
    ) -> None:
        title = f"{_MEMBER_NAME}, {_PEER_NAME}"
        direct = await _channel(
            session,
            access,
            owner_id=access.peer_id,
            members={access.peer_id: ChannelRole.OWNER, access.member_id: ChannelRole.MEMBER},
            channel_type=ChannelType.DIRECT,
            name=title,
        )
        from_peer = await _message(session, direct, access.peer_id, _ANSWER)
        # Nobody else is left in this one, so it is destroyed together with its title.
        alone = await _channel(
            session,
            access,
            owner_id=access.member_id,
            members={access.member_id: ChannelRole.OWNER},
            channel_type=ChannelType.GROUP_DM,
            name=_MEMBER_NAME,
        )
        noted = await _message(session, alone, access.member_id, "note to self")
        general = await _channel(
            session,
            access,
            owner_id=access.owner_id,
            members={access.owner_id: ChannelRole.OWNER, access.peer_id: ChannelRole.MEMBER},
            channel_type=ChannelType.PUBLIC,
        )
        elsewhere = await _message(session, general, access.owner_id, _TOPIC)
        quotes = {
            "kept": await _forward(
                session, general, access.peer_id, from_peer, _PEER_NAME, channel_name=title
            ),
            "destroyed": await _forward(
                session, general, access.owner_id, noted, _MEMBER_NAME, channel_name=_MEMBER_NAME
            ),
            "unrelated": await _forward(session, general, access.peer_id, elsewhere, "Owner Tester"),
        }

        await _erase(session, access, chat)

        contexts = {
            name: (await _row(session, ChatMessage, ChatMessage.id == quote.id)).message_metadata[
                _FORWARD
            ]
            for name, quote in quotes.items()
        }
        assert _MEMBER_NAME not in str(contexts)
        assert contexts["kept"]["channel_name"] == f"{ERASED_DISPLAY_NAME}, {_PEER_NAME}"
        # The peer's own words are theirs to keep quoting.
        assert contexts["kept"]["snapshot"]["content"] == _ANSWER
        gone = contexts["destroyed"]
        assert (gone["channel_name"], gone["snapshot"]["sender_name"]) == ("", "")
        assert gone["snapshot"]["content"] == ""
        assert contexts["unrelated"]["channel_name"] == _SOURCE_NAME

    async def test_a_reply_also_sent_to_the_channel_goes_as_one(self, session, access, chat) -> None:
        general = await _channel(
            session,
            access,
            owner_id=access.owner_id,
            members={access.owner_id: ChannelRole.OWNER, access.member_id: ChannelRole.MEMBER},
            channel_type=ChannelType.PUBLIC,
        )
        topic = await _message(session, general, access.owner_id, _TOPIC)
        body = f"see [[[Plan|urn:uniffy:content:NOTE:{access.admin_note_id}]]]"
        reply = await _message(session, general, access.member_id, body, root=topic)
        copy = await _message(
            session,
            general,
            access.member_id,
            body,
            message_metadata={
                ChatMessageMetadataKey.THREAD_REPLY.value: {
                    "root_message_id": str(topic.id),
                    "reply_message_id": str(reply.id),
                }
            },
        )
        await ChatResourceOperations(session).stage_resources_from_message(
            general.id, body, access.member_id
        )
        await session.commit()

        await _erase(session, access, chat, delete_authored_content=True)

        for row in (reply, copy):
            marker = await _row(session, ChatMessage, ChatMessage.id == row.id)
            assert (marker.content, marker.is_deleted) == ("", True)
        pairing = (await _row(session, ChatMessage, ChatMessage.id == copy.id)).message_metadata
        assert pairing[ChatMessageMetadataKey.THREAD_REPLY.value]["reply_message_id"] == str(
            reply.id
        )
        assert (
            await _count(session, ChatChannelResource, ChatChannelResource.channel_id == general.id)
            == 0
        )
        stats = await _row(session, ChatChannelStats, ChatChannelStats.channel_id == general.id)
        assert (stats.message_count, stats.root_message_count) == (1, 1)


class TestOrganizationThatDoesNotContinue:
    async def test_everything_the_person_owned_or_wrote_is_destroyed(
        self, session, access, chat
    ) -> None:
        owned = await _channel(
            session,
            access,
            owner_id=access.member_id,
            members={access.member_id: ChannelRole.OWNER, access.peer_id: ChannelRole.ADMIN},
        )
        inside = await _message(session, owned, access.peer_id, "in the owned channel")
        general = await _channel(
            session,
            access,
            owner_id=access.owner_id,
            members={access.owner_id: ChannelRole.OWNER, access.member_id: ChannelRole.MEMBER},
            channel_type=ChannelType.PUBLIC,
        )
        said = await _message(session, general, access.member_id, "written here")

        await _erase(session, access, chat, organization_continues=False)

        assert await _count(session, ChatChannel, ChatChannel.id == owned.id) == 0
        assert await _count(session, ChatMessage, ChatMessage.id == inside.id) == 0
        marker = await _row(session, ChatMessage, ChatMessage.id == said.id)
        assert (marker.content, marker.is_deleted) == ("", True)
        # Member removal is skipped for the owner of a deleted organization.
        assert await _membership(session, general.id, access.member_id) is None
        stats = await _row(session, ChatChannelStats, ChatChannelStats.channel_id == general.id)
        assert stats.member_count == 1


class TestMembership:
    async def test_no_membership_or_thread_row_names_the_person_afterwards(
        self, session, access, chat
    ) -> None:
        general = await _channel(
            session,
            access,
            owner_id=access.owner_id,
            members={access.owner_id: ChannelRole.OWNER, access.member_id: ChannelRole.MEMBER},
            channel_type=ChannelType.PUBLIC,
        )
        topic = await _message(session, general, access.owner_id, _TOPIC)
        await _message(session, general, access.member_id, "some", root=topic)
        # The person left this channel earlier, which keeps their thread rows.
        left = await _channel(
            session,
            access,
            owner_id=access.owner_id,
            members={access.owner_id: ChannelRole.OWNER, access.member_id: ChannelRole.MEMBER},
            channel_type=ChannelType.PUBLIC,
        )
        old_topic = await _message(session, left, access.owner_id, "old thoughts?")
        await _message(session, left, access.member_id, "old reply", root=old_topic)
        await session.execute(
            delete(ChatChannelMember).where(
                ChatChannelMember.channel_id == left.id,
                ChatChannelMember.subject_id == access.member_id,
            )
        )
        await session.commit()

        await _erase(session, access, chat)

        for model in (ChatChannelMember, ChatThreadParticipant, ChatThreadFollow):
            assert await _count(session, model, model.subject_id == access.member_id) == 0
            assert await _count(session, model, model.user_id == access.member_id) == 0
        stats = await _row(session, ChatChannelStats, ChatChannelStats.channel_id == general.id)
        assert stats.member_count == 1
        owner_follows = await _count(
            session, ChatThreadFollow, ChatThreadFollow.subject_id == access.owner_id
        )
        assert owner_follows > 0


async def _state(session, access) -> dict[str, list]:
    in_organization = select(ChatChannel.id).where(ChatChannel.organization_id == access.org_id)
    channels = await session.execute(
        select(
            ChatChannel.id,
            ChatChannel.owner_id,
            ChatChannel.name,
            ChatChannel.slug,
            ChatChannel.is_deleted,
            ChatChannel.updated_at,
        )
        .where(ChatChannel.organization_id == access.org_id)
        .order_by(ChatChannel.id)
    )
    messages = await session.execute(
        select(
            ChatMessage.id,
            ChatMessage.content,
            ChatMessage.is_deleted,
            ChatMessage.message_metadata,
            ChatMessage.updated_at,
        )
        .where(ChatMessage.channel_id.in_(in_organization))
        .order_by(ChatMessage.id)
    )
    members = await session.execute(
        select(ChatChannelMember.channel_id, ChatChannelMember.subject_id, ChatChannelMember.role)
        .where(ChatChannelMember.channel_id.in_(in_organization))
        .order_by(ChatChannelMember.channel_id, ChatChannelMember.subject_id)
    )
    stats = await session.execute(
        select(
            ChatChannelStats.channel_id,
            ChatChannelStats.message_count,
            ChatChannelStats.member_count,
        )
        .where(ChatChannelStats.channel_id.in_(in_organization))
        .order_by(ChatChannelStats.channel_id)
    )
    audits = await _count(session, AuditEvent, AuditEvent.organization_id == access.org_id)
    return {
        "channels": [tuple(row) for row in channels],
        "messages": [tuple(row) for row in messages],
        "members": [tuple(row) for row in members],
        "stats": [tuple(row) for row in stats],
        "audits": [audits],
    }


class TestRepeatedRun:
    async def test_a_second_run_changes_nothing(self, session, access, chat) -> None:
        await _channel(
            session,
            access,
            owner_id=access.member_id,
            members={access.member_id: ChannelRole.OWNER},
            channel_type=ChannelType.DIRECT,
            is_self_dm=True,
        )
        await _channel(
            session,
            access,
            owner_id=access.member_id,
            members={access.member_id: ChannelRole.OWNER, access.peer_id: ChannelRole.MEMBER},
        )
        direct = await _channel(
            session,
            access,
            owner_id=access.member_id,
            members={access.member_id: ChannelRole.OWNER, access.peer_id: ChannelRole.MEMBER},
            channel_type=ChannelType.DIRECT,
            name=f"{_MEMBER_NAME}, {_PEER_NAME}",
        )
        said = await _message(session, direct, access.member_id, _GREETING)
        await _revise(session, said, "helo")
        await _forward(session, direct, access.peer_id, said, _MEMBER_NAME)
        await _react(session, said, access.member_id)

        await _erase(session, access, chat, delete_authored_content=True)
        first = await _state(session, access)
        await _erase(session, access, chat, delete_authored_content=True)

        assert await _state(session, access) == first

    async def test_a_run_interrupted_by_a_search_outage_finishes_on_the_next_one(
        self, session, access, chat
    ) -> None:
        direct = await _channel(
            session,
            access,
            owner_id=access.member_id,
            members={access.member_id: ChannelRole.OWNER, access.peer_id: ChannelRole.MEMBER},
            channel_type=ChannelType.DIRECT,
            name=f"{_MEMBER_NAME}, {_PEER_NAME}",
        )
        from_peer = await _message(session, direct, access.peer_id, _ANSWER)
        await _index(session, chat, direct, from_peer)
        # A rollback expires loaded rows, so their ids are read before the failing run.
        direct_id, from_peer_id = direct.id, from_peer.id
        chat.engine.available = False

        with pytest.raises(SearchEngineError):
            await _erase(session, access, chat)
        await session.rollback()

        interrupted = await _row(session, ChatChannel, ChatChannel.id == direct_id)
        assert (interrupted.owner_id, interrupted.name) == (
            access.member_id,
            f"{_MEMBER_NAME}, {_PEER_NAME}",
        )
        chat.engine.available = True

        await _erase(session, access, chat)

        finished = await _row(session, ChatChannel, ChatChannel.id == direct_id)
        assert (finished.owner_id, finished.name) == (
            access.peer_id,
            f"{ERASED_DISPLAY_NAME}, {_PEER_NAME}",
        )
        document = chat.engine.indexed(ContentType.CHAT_MESSAGE, from_peer_id)
        assert _MEMBER_NAME not in str(document["metadata"])
