"""The threads inbox lists a person's own threads, and only from channels they can still read."""

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace as NS

import pytest
import pytest_asyncio
from sqlalchemy import delete, select, update

from uniffy.core.errors import NotFoundError, PermissionDeniedError
from uniffy.core.models.chat.channel import ChannelType, ChatChannel
from uniffy.core.models.chat.channel_member import ChatChannelMember
from uniffy.core.models.chat.message import ChatMessage, SenderType
from uniffy.core.models.chat.thread_follow import ChatThreadFollow
from uniffy.core.models.login.organization_member import OrganizationMember
from uniffy.core.types import SubjectType, generate_id
from uniffy.domains.chat.threads.operations import ChatThreadOperations
from uniffy.domains.chat.threads.replies import record_thread_reply
from uniffy.infrastructure.database import open_session

pytestmark = pytest.mark.asyncio(loop_scope="session")

NOW = datetime.now(UTC)


@pytest_asyncio.fixture(loop_scope="session")
async def threads(session, access):
    """Threads the peer started or answered in a public and a private channel, and two others."""
    public = ChatChannel(
        organization_id=access.org_id,
        owner_id=access.member_id,
        name="open-floor",
        slug="open-floor",
        channel_type=ChannelType.PUBLIC,
    )
    private = ChatChannel(
        organization_id=access.org_id,
        owner_id=access.member_id,
        name="closed-door",
        slug="closed-door",
        channel_type=ChannelType.PRIVATE,
    )
    session.add_all([public, private])
    await session.flush()
    session.add_all([
        ChatChannelMember(
            channel_id=channel.id,
            subject_type=SubjectType.USER,
            subject_id=user_id,
            user_id=user_id,
        )
        for channel in (public, private)
        for user_id in (access.member_id, access.peer_id)
    ])

    async def thread(channel, author, replier, minute, *, by_agent=False):
        root = ChatMessage(
            channel_id=channel.id, sender_id=author, content=f"{channel.name} {minute}"
        )
        session.add(root)
        await session.flush()
        await record_thread_reply(
            session,
            root_message_id=root.id,
            channel_id=channel.id,
            sender_type=SenderType.AGENT if by_agent else SenderType.USER,
            sender_id=replier,
            at=NOW + timedelta(minutes=minute),
            root_message=None if by_agent else root,
        )
        return root.id

    env = NS(
        public=public.id,
        private=private.id,
        # Only an agent answered, so the author has no follow row.
        answered_by_agent=await thread(public, access.peer_id, generate_id(), 1, by_agent=True),
        started=await thread(private, access.peer_id, access.member_id, 2),
        replied=await thread(public, access.member_id, access.peer_id, 3),
        unrelated=await thread(public, access.member_id, access.admin_id, 4),
        private_unrelated=await thread(private, access.member_id, access.member_id, 5),
    )
    await session.commit()
    return env


async def _inbox(access, user_id, limit: int = 20):
    async with open_session() as db:
        return await ChatThreadOperations(db).get_threads_inbox(user_id, access.org_id, limit=limit)


async def _ids(access, user_id, limit: int = 20):
    return [row.root_message_id for row in await _inbox(access, user_id, limit)]


async def test_threads_started_answered_or_followed_come_newest_first(access, threads) -> None:
    own = [threads.replied, threads.started, threads.answered_by_agent]
    assert await _ids(access, access.peer_id) == own
    assert await _ids(access, access.peer_id, limit=2) == own[:2]

    async with open_session() as db:
        await ChatThreadOperations(db).follow_thread(
            access.peer_id, access.org_id, threads.unrelated
        )
    assert await _ids(access, access.peer_id) == [threads.unrelated, *own]


async def test_a_row_carries_the_channel_the_root_and_the_counter(access, threads) -> None:
    row = (await _inbox(access, access.peer_id))[0]
    assert (row.channel_name, row.content_preview) == ("open-floor", "open-floor 3")
    assert (row.sender_id, row.sender_type) == (access.member_id, SenderType.USER)
    assert (row.reply_count, row.last_reply_at) == (1, NOW + timedelta(minutes=3))


async def test_leaving_a_private_channel_takes_its_threads_out(session, access, threads) -> None:
    await session.execute(
        delete(ChatChannelMember).where(ChatChannelMember.subject_id == access.peer_id)
    )
    await session.commit()
    # A public channel stays readable without a membership.
    assert await _ids(access, access.peer_id) == [threads.replied, threads.answered_by_agent]


async def test_a_deactivated_member_and_a_deleted_channel_list_nothing(
    session, access, threads
) -> None:
    await session.execute(
        update(ChatChannel).where(ChatChannel.id == threads.public).values(is_deleted=True)
    )
    await session.commit()
    assert await _ids(access, access.peer_id) == [threads.started]
    await session.execute(
        update(OrganizationMember)
        .where(
            OrganizationMember.user_id == access.peer_id,
            OrganizationMember.organization_id == access.org_id,
        )
        .values(is_active=False)
    )
    await session.commit()
    assert await _ids(access, access.peer_id) == []


async def test_a_deleted_root_keeps_its_thread_and_loses_its_text(session, access, threads) -> None:
    await session.execute(
        update(ChatMessage).where(ChatMessage.id == threads.replied).values(is_deleted=True)
    )
    await session.commit()
    row = (await _inbox(access, access.peer_id))[0]
    assert (row.root_message_id, row.is_deleted, row.content_preview) == (threads.replied, True, "")


async def test_following_needs_access_to_the_channel(session, access, threads) -> None:
    await session.execute(
        delete(ChatChannelMember).where(ChatChannelMember.subject_id == access.peer_id)
    )
    await session.commit()
    for user_id, org_id, root_id, refusal in (
        (access.peer_id, access.org_id, threads.private_unrelated, PermissionDeniedError),
        (access.outsider_id, access.other_org_id, threads.unrelated, NotFoundError),
    ):
        async with open_session() as db:
            with pytest.raises(refusal):
                await ChatThreadOperations(db).follow_thread(user_id, org_id, root_id)
    async with open_session() as db:
        followers = await db.scalars(
            select(ChatThreadFollow.subject_id).where(
                ChatThreadFollow.root_message_id.in_([threads.private_unrelated, threads.unrelated])
            )
        )
        assert access.peer_id not in set(followers)
