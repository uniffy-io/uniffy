"""What agents were told about an erased person, in the sessions and chats of their colleagues."""

from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest
import pytest_asyncio
from sqlalchemy import select, update

from uniffy.core.models.agents.memory import AgentMemory, MemoryScope, MemorySource
from uniffy.core.models.agents.message import AgentMessage, AgentMessageRole
from uniffy.core.models.chat.channel_member import ChannelRole
from uniffy.core.models.chat.message import ChatMessage, ChatMessageMetadataKind, SenderType
from uniffy.core.models.login.user import User
from uniffy.core.models.people.profile import PeopleProfile
from uniffy.core.search.indexer import build_content_urn
from uniffy.core.types import ContentType
from uniffy.core.users.erasure import ERASED_DISPLAY_NAME
from uniffy.domains.agents.cache import fetch_memory_index
from uniffy.domains.agents.memories.scope import MemoryScopeRef
from uniffy.domains.agents.tools.builtin.calendar import find_time, get_free_busy
from uniffy.domains.agents.tools.builtin.people import get_person, list_members
from uniffy.domains.agents.tools.definitions import ToolContext, ToolDefinition
from uniffy.domains.agents.tools.registry import to_api_name
from uniffy.tests.integration.access.test_account_erasure_agents import _erase
from uniffy.tests.integration.access.test_account_erasure_agents import world as world
from uniffy.tests.integration.access.test_account_erasure_chat import _channel

pytestmark = pytest.mark.asyncio(loop_scope="session")

_TITLE = "Head of Rockets"
_PEER_TITLE = "Keeper of Rockets"


@pytest_asyncio.fixture(loop_scope="session")
async def directory(session, access, world) -> str:
    """Both people have a profile; the account is active, as it was when the agent asked."""
    session.add_all([
        PeopleProfile(organization_id=access.org_id, user_id=access.member_id, job_title=_TITLE),
        PeopleProfile(organization_id=access.org_id, user_id=access.peer_id, job_title=_PEER_TITLE),
    ])
    await session.execute(update(User).where(User.id == access.member_id).values(is_active=True))
    await session.commit()
    return await session.scalar(select(User.email).where(User.id == access.member_id))


async def _answer(session, access, buffer, tool: ToolDefinition, args: dict) -> str:
    """What the tool really tells a colleague's agent."""
    result = await tool.executor(
        ToolContext(
            session=session,
            user_id=access.peer_id,
            organization_id=access.org_id,
            buffer=buffer,
        ),
        args,
    )
    assert result.success, result.error
    return result.data


async def _exchange(
    session, session_id: UUID, tool: ToolDefinition, args: dict, answer: str
) -> tuple[UUID, UUID]:
    """The call and its answer, the way the runtime stores them."""
    shared = {
        "session_id": session_id,
        "tool_name": to_api_name(tool.name),
        "tool_call_id": f"call-{tool.name}",
    }
    call = AgentMessage(role=AgentMessageRole.ASSISTANT, tool_args=args, **shared)
    reply = AgentMessage(role=AgentMessageRole.TOOL, content=answer, tool_result=answer, **shared)
    session.add_all([call, reply])
    await session.commit()
    return call.id, reply.id


async def _message(session, model: type, message_id: UUID):
    return (
        await session.execute(
            select(model).where(model.id == message_id).execution_options(populate_existing=True)
        )
    ).scalar_one()


class TestSessions:
    async def test_a_list_of_people_keeps_everyone_else(
        self, session, access, buffer, world, directory
    ) -> None:
        args = {"query": "tester"}
        answer = await _answer(session, access, buffer, list_members, args)
        assert _TITLE in answer
        assert directory in answer
        call_id, reply_id = await _exchange(
            session, world.peer_session, list_members, {"query": "Member Tester"}, answer
        )
        before = answer.split("\n")

        await _erase(session, access, world)

        reply = await _message(session, AgentMessage, reply_id)
        after = reply.tool_result.split("\n")
        urn = build_content_urn(ContentType.USER, access.member_id)
        changed = [new for old, new in zip(before, after, strict=True) if old != new]
        assert changed == [f"- [[[{ERASED_DISPLAY_NAME}|{urn}]]]"]
        assert any(_PEER_TITLE in line for line in after)
        assert reply.content == reply.tool_result
        call = await _message(session, AgentMessage, call_id)
        assert call.tool_args == {"query": ERASED_DISPLAY_NAME}

    async def test_a_profile_keeps_only_whom_it_was_about(
        self, session, access, buffer, world, directory
    ) -> None:
        args = {"user_id": str(access.member_id)}
        answer = await _answer(session, access, buffer, get_person, args)
        assert _TITLE in answer
        _, reply_id = await _exchange(session, world.peer_session, get_person, args, answer)

        await _erase(session, access, world)

        reply = await _message(session, AgentMessage, reply_id)
        urn = build_content_urn(ContentType.USER, access.member_id)
        assert reply.tool_result == f"Person: [[[{ERASED_DISPLAY_NAME}|{urn}]]]"
        assert reply.content == reply.tool_result

    async def test_a_colleagues_profile_only_loses_the_managers_name(
        self, session, access, buffer, world, directory
    ) -> None:
        await session.execute(
            update(PeopleProfile)
            .where(
                PeopleProfile.organization_id == access.org_id,
                PeopleProfile.user_id == access.peer_id,
            )
            .values(manager_user_id=access.member_id)
        )
        await session.commit()
        args = {"user_id": str(access.peer_id)}
        answer = await _answer(session, access, buffer, get_person, args)
        _, reply_id = await _exchange(session, world.peer_session, get_person, args, answer)

        await _erase(session, access, world)

        reply = await _message(session, AgentMessage, reply_id)
        assert reply.tool_result == answer.replace("Member Tester", ERASED_DISPLAY_NAME)
        assert _PEER_TITLE in reply.tool_result

    @pytest.mark.parametrize("tool", [get_free_busy, find_time], ids=lambda tool: tool.name)
    async def test_an_answer_that_repeats_bare_names_is_found_through_its_call(
        self, session, access, buffer, world, directory, tool
    ) -> None:
        start = f"{datetime.now(UTC) + timedelta(days=1):%Y-%m-%dT%H:%M:%S}"
        people = [str(access.member_id), str(access.owner_id)]
        args = {"user_ids": people, "attendee_ids": people, "start_time": start}
        answer = await _answer(session, access, buffer, tool, args)
        assert "Member Tester" in answer
        _, reply_id = await _exchange(session, world.peer_session, tool, args, answer)

        await _erase(session, access, world)

        reply = await _message(session, AgentMessage, reply_id)
        assert reply.tool_result == answer.replace("Member Tester", ERASED_DISPLAY_NAME)
        assert "Owner Tester" in reply.tool_result

    async def test_a_bare_name_nothing_ties_to_the_person_stays(
        self, session, access, world, directory
    ) -> None:
        said = "Member Tester is also the name of a band"
        message = AgentMessage(
            session_id=world.peer_session, role=AgentMessageRole.ASSISTANT, content=said
        )
        session.add(message)
        await session.commit()

        await _erase(session, access, world)

        assert (await _message(session, AgentMessage, message.id)).content == said

    async def test_an_address_goes_only_as_a_whole(self, session, access, world, directory) -> None:
        longer = f"not.{directory}"
        message = AgentMessage(
            session_id=world.peer_session,
            role=AgentMessageRole.ASSISTANT,
            content=f"Write to {directory.upper()}. Not to {longer}!",
        )
        session.add(message)
        await session.commit()

        await _erase(session, access, world)

        assert (await _message(session, AgentMessage, message.id)).content == (
            f"Write to {ERASED_DISPLAY_NAME}. Not to {longer}!"
        )


class TestChats:
    async def test_tool_calls_in_a_colleagues_chat_lose_what_they_said(
        self, session, access, buffer, world, directory
    ) -> None:
        channel = await _channel(
            session, access, owner_id=access.peer_id, members={access.peer_id: ChannelRole.OWNER}
        )
        args = {"user_id": str(access.member_id)}
        answer = await _answer(session, access, buffer, get_person, args)
        urn = build_content_urn(ContentType.USER, access.member_id)
        message = ChatMessage(
            channel_id=channel.id,
            sender_id=world.peers,
            sender_type=SenderType.AGENT,
            content=answer,
            message_metadata={
                "kind": ChatMessageMetadataKind.TOOL_RESULT,
                "tool_name": to_api_name(get_person.name),
                "tool_call_id": "call",
                "tool_result": answer,
                "input_tokens": 12,
            },
            mentioned_urns=[urn],
        )
        session.add(message)
        await session.commit()

        await _erase(session, access, world)

        row = await _message(session, ChatMessage, message.id)
        nameless = f"Person: [[[{ERASED_DISPLAY_NAME}|{urn}]]]"
        assert row.content == nameless
        assert row.message_metadata == {
            "kind": "tool_result",
            "tool_name": to_api_name(get_person.name),
            "tool_call_id": "call",
            "tool_result": nameless,
            "input_tokens": 12,
        }


class TestMemories:
    async def test_an_organization_memory_and_its_cached_copy_lose_the_name(
        self, session, access, world, directory
    ) -> None:
        urn = build_content_urn(ContentType.USER, access.member_id)
        memory = AgentMemory(
            organization_id=access.org_id,
            scope=MemoryScope.ORG,
            source=MemorySource.TOOL,
            created_by_user_id=access.peer_id,
            key="launch-owner",
            description=f"[[[Member Tester|{urn}]]] owns launches",
            content=f"Ask [[[Member Tester|{urn}]]] at {directory}",
            importance=0.5,
            pinned=False,
        )
        session.add(memory)
        await session.commit()
        cached = await fetch_memory_index(
            session, organization_id=access.org_id, scope_ref=MemoryScopeRef.org()
        )
        assert "Member Tester" in str(cached)

        await _erase(session, access, world)

        row = await _message(session, AgentMemory, memory.id)
        assert row.description == f"[[[{ERASED_DISPLAY_NAME}|{urn}]]] owns launches"
        assert row.content == f"Ask [[[{ERASED_DISPLAY_NAME}|{urn}]]] at {ERASED_DISPLAY_NAME}"
        cached = await fetch_memory_index(
            session, organization_id=access.org_id, scope_ref=MemoryScopeRef.org()
        )
        assert "Member Tester" not in str(cached)
