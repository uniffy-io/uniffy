"""What a chat agent leaves behind when its run ends early, on real rows and run state.

A worker that stops cancels the job itself. A person who presses stop sets a flag the run polls.
"""

import asyncio
from collections.abc import AsyncIterator
from types import SimpleNamespace as NS
from unittest.mock import AsyncMock, MagicMock

import pytest
import pytest_asyncio
from sqlalchemy import delete, select

from uniffy.core.database import SESSION_FACTORY_CTX_KEY
from uniffy.core.models.agents.chat_trigger import AgentChatTrigger, ChatTriggerStatus
from uniffy.core.models.chat.message import ChatMessage
from uniffy.core.models.chat.thread import ChatThreadStats
from uniffy.core.realtime.buffer import UPDATE_BUFFER_CTX_KEY, UpdateBuffer
from uniffy.core.search import SEARCH_INDEXER_CTX_KEY
from uniffy.core.storage import OBJECT_STORAGE_CTX_KEY
from uniffy.domains.agents.bridge import runs
from uniffy.domains.agents.bridge.jobs import triggers
from uniffy.domains.agents.bridge.operations import AgentChatBridge
from uniffy.domains.agents.providers.base import EventType, StreamEvent
from uniffy.domains.agents.runtime import publishers
from uniffy.domains.agents.runtime import stream as runtime_stream
from uniffy.domains.agents.runtime.streams import (
    get_chat_active_run,
    get_run_state,
    request_run_cancel,
)
from uniffy.domains.calls.lifecycle import CALL_LIFECYCLE_CTX_KEY
from uniffy.domains.chat import agents as chat_events
from uniffy.infrastructure.database import open_session
from uniffy.infrastructure.valkey.ops import close_ops_client, init_ops_client

pytestmark = pytest.mark.asyncio(loop_scope="session")

INTERRUPTED = {"agent_run_interrupted": "true"}
STOPPED = {"agent_run_stopped": "true"}


class ScriptedModel:
    """Sends its deltas and then keeps the connection open, as a model that is still writing."""

    name = "openai"

    def __init__(self) -> None:
        self.kind = EventType.TEXT_BLOCK_DELTA
        self.deltas = ["The launch ", "is on ", "Friday"]
        self.calls = 0
        self.sent = asyncio.Event()

    async def get_available_models(self) -> list:
        return []

    async def chat_completion(self, **kwargs) -> AsyncIterator[StreamEvent]:
        self.calls += 1
        return self._events()

    async def _events(self) -> AsyncIterator[StreamEvent]:
        for delta in self.deltas:
            yield StreamEvent(type=self.kind, block_id="block", delta=delta)
        self.sent.set()
        await asyncio.Event().wait()


@pytest_asyncio.fixture(loop_scope="session")
async def run_state(database):
    await init_ops_client()
    try:
        yield
    finally:
        await close_ops_client()


@pytest_asyncio.fixture(loop_scope="session", params=["channel", "thread"])
async def reply(request, threads, session, run_state, monkeypatch):
    """An admitted question to the agent, and everything a test needs to run and inspect it."""
    model = ScriptedModel()
    monkeypatch.setattr(
        runtime_stream,
        "resolve_provider_and_model",
        AsyncMock(return_value=(model, None, "gpt-4.1")),
    )
    events = AsyncMock()
    for module in (runs, publishers):
        monkeypatch.setattr(module, "publish_channel_event_to_members", events)

    question = {"channel": threads.root_b_id, "thread": threads.reply_a_user_id}[request.param]
    trigger = AgentChatTrigger(
        organization_id=threads.org_id,
        message_id=question,
        agent_id=threads.agent_id,
        rule="mention",
    )
    session.add(trigger)
    await session.commit()
    trigger_id, run_id = trigger.id, trigger.run_id
    context = {
        SESSION_FACTORY_CTX_KEY: open_session,
        OBJECT_STORAGE_CTX_KEY: MagicMock(),
        SEARCH_INDEXER_CTX_KEY: MagicMock(index=AsyncMock()),
        UPDATE_BUFFER_CTX_KEY: UpdateBuffer(),
        CALL_LIFECYCLE_CTX_KEY: MagicMock(),
    }

    async def replies() -> list[ChatMessage]:
        async with open_session() as db:
            rows = await db.scalars(select(ChatMessage).where(ChatMessage.reply_to_id == question))
            return list(rows)

    async def question_metadata() -> dict | None:
        async with open_session() as db:
            return (await db.get(ChatMessage, question)).message_metadata

    async def trigger_state() -> tuple[ChatTriggerStatus, str | None]:
        async with open_session() as db:
            row = await db.get(AgentChatTrigger, trigger_id)
            return ChatTriggerStatus(row.status), row.last_error

    async def reply_count() -> int:
        async with open_session() as db:
            return await db.scalar(
                select(ChatThreadStats.reply_count).where(
                    ChatThreadStats.root_message_id == threads.root_a_id
                )
            )

    async def is_working() -> bool:
        typing = [
            call.args[2]["started"]
            for call in events.await_args_list
            if call.args[1] == chat_events.AGENT_TYPING
        ]
        active = await get_chat_active_run(threads.channel_id, threads.agent_id)
        return typing[-1] or active is not None

    yield NS(
        model=model,
        events=events,
        run_id=run_id,
        trigger_id=trigger_id,
        deliver=lambda: triggers.deliver_chat_trigger(context, str(trigger_id)),
        recover=lambda: triggers.recover_chat_triggers(context),
        replies=replies,
        question_metadata=question_metadata,
        trigger_state=trigger_state,
        reply_count=reply_count,
        is_working=is_working,
    )
    await session.execute(delete(AgentChatTrigger).where(AgentChatTrigger.id == trigger_id))
    await session.commit()


async def interrupt(reply) -> None:
    """Cancel the job mid-answer, as a worker does when its wait for running jobs is over."""
    job = asyncio.create_task(reply.deliver())
    async with asyncio.timeout(20):
        await reply.model.sent.wait()
        job.cancel()
        with pytest.raises(asyncio.CancelledError):
            await job


async def test_an_interrupted_reply_keeps_its_text_and_says_so(reply):
    before = await reply.reply_count()
    await interrupt(reply)

    [answer] = await reply.replies()
    assert answer.content.strip() == "The launch is on Friday"
    assert answer.message_metadata["was_cancelled"] is True
    assert "streaming" not in answer.message_metadata
    assert await reply.question_metadata() == INTERRUPTED
    assert not await reply.is_working()
    assert (await get_run_state(reply.run_id))["status"] == "interrupted"
    counted = answer.root_id is not None
    assert await reply.reply_count() == before + counted
    # The open bubble settles for whoever is watching, without a reload.
    [settled] = [
        call.args[2]
        for call in reply.events.await_args_list
        if call.args[1] == chat_events.MESSAGE_UPDATED
        and call.args[2]["message_id"] == str(answer.id)
    ]
    assert settled["content"] == answer.content


async def test_an_interrupted_reply_without_text_leaves_no_empty_message(reply):
    reply.model.kind = EventType.THINKING_BLOCK_DELTA
    before = await reply.reply_count()
    await interrupt(reply)

    assert await reply.replies() == []
    assert await reply.reply_count() == before
    assert await reply.question_metadata() == INTERRUPTED
    assert not await reply.is_working()


@pytest.mark.parametrize("step", ["_load_user_member_ids", "_load_trigger_attachments"])
async def test_a_run_cut_off_while_it_was_starting_says_so_too(reply, monkeypatch, step):
    reached = asyncio.Event()
    original = getattr(AgentChatBridge, step)

    async def stuck_once(self, *args, **kwargs):
        if not reached.is_set():
            reached.set()
            await asyncio.Event().wait()
        return await original(self, *args, **kwargs)

    monkeypatch.setattr(AgentChatBridge, step, stuck_once)
    job = asyncio.create_task(reply.deliver())
    async with asyncio.timeout(20):
        await reached.wait()
        job.cancel()
        with pytest.raises(asyncio.CancelledError):
            await job
    assert await reply.replies() == []
    assert await reply.question_metadata() == INTERRUPTED
    assert await reply.trigger_state() == (ChatTriggerStatus.UNCERTAIN, "WorkerInterrupted")
    assert reply.model.calls == 0


async def test_an_interrupted_run_is_open_for_inspection_at_once_and_never_starts_again(
    reply, monkeypatch
):
    await interrupt(reply)
    assert await reply.trigger_state() == (ChatTriggerStatus.UNCERTAIN, "WorkerInterrupted")

    enqueue = AsyncMock()
    monkeypatch.setattr(triggers, "enqueue_job", enqueue)
    await reply.recover()
    assert not any(call.args[1] == str(reply.trigger_id) for call in enqueue.await_args_list)
    # The queue hands a cancelled job to the next worker.
    assert (await reply.deliver())["status"] == "skipped"
    assert reply.model.calls == 1


async def test_a_person_pressing_stop_is_not_an_interruption(reply, monkeypatch):
    monkeypatch.setattr(runs, "CANCEL_POLL_SECONDS", 0.01)
    job = asyncio.create_task(reply.deliver())
    async with asyncio.timeout(20):
        await reply.model.sent.wait()
        assert await request_run_cancel(reply.run_id)
        assert await job == {"status": "success"}

    [answer] = await reply.replies()
    assert answer.content.strip() == "The launch is on Friday"
    assert await reply.question_metadata() == STOPPED
    assert await reply.trigger_state() == (ChatTriggerStatus.COMPLETED, None)
    assert (await get_run_state(reply.run_id))["status"] == "cancelled"
    assert not await reply.is_working()


async def test_a_stop_pressed_just_before_the_worker_goes_away_still_counts_as_a_stop(
    reply, monkeypatch
):
    monkeypatch.setattr(runs, "CANCEL_POLL_SECONDS", 3600)
    job = asyncio.create_task(reply.deliver())
    async with asyncio.timeout(20):
        await reply.model.sent.wait()
        assert await request_run_cancel(reply.run_id)
        job.cancel()
        with pytest.raises(asyncio.CancelledError):
            await job
    assert await reply.question_metadata() == STOPPED
