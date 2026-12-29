"""One agent turn in a channel: its presence while it works and what it leaves behind."""

import asyncio
import contextlib
from collections.abc import Callable, Coroutine
from dataclasses import dataclass
from enum import StrEnum
from typing import Any
from uuid import UUID

from loguru import logger
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.errors import ValidationError
from uniffy.core.search import SearchIndexer
from uniffy.domains.agents.runtime.publishers import (
    RUN_INTERRUPTED_KEY,
    RUN_STOPPED_KEY,
    ChatStreamPublisher,
)
from uniffy.domains.agents.runtime.streams import (
    clear_chat_active_run,
    is_cancel_requested,
    set_chat_active_run,
    set_run_state,
    touch_run_state,
)
from uniffy.domains.agents.runtime.writers import ChatChannelMessageWriter
from uniffy.domains.chat import agents as chat_evt
from uniffy.domains.chat.agents import publish_channel_event_to_members

logger = logger.bind(component="agents.bridge.runs")

# The client expires an agent-typing entry after a short TTL. A turn that runs
# silently (image generation, a long tool, slow reasoning) would otherwise let
# the working indicator vanish mid-run, so re-assert typing on this interval.
TYPING_HEARTBEAT_SECONDS = 8

# How often the egress task polls the run-state cancel flag so a user "stop"
# interrupts an in-flight tool (e.g. image generation) within ~this window.
CANCEL_POLL_SECONDS = 1.5


class RunEnd(StrEnum):
    """How a chat run ended, as the run state records it."""

    COMPLETED = "completed"
    # A person pressed stop.
    STOPPED = "cancelled"
    # The worker shut down or the job ran out of time.
    INTERRUPTED = "interrupted"


_END_MARKS = {RunEnd.STOPPED: RUN_STOPPED_KEY, RunEnd.INTERRUPTED: RUN_INTERRUPTED_KEY}


@dataclass(frozen=True, slots=True)
class ChatTurn:
    """Plain values, because a cancelled run rolls its session back and expires every row."""

    organization_id: UUID
    channel_id: UUID
    member_ids: list[UUID]
    agent_id: UUID
    agent_name: str
    user_id: UUID
    trigger_message_id: UUID
    thread_root_id: UUID | None
    content: str
    metadata: dict[str, Any]


class ChatRun:
    def __init__(
        self,
        session: AsyncSession,
        turn: ChatTurn,
        *,
        run_id: UUID,
        search_indexer: SearchIndexer,
    ) -> None:
        self._session = session
        self._turn = turn
        self._run_id = run_id
        self._search_indexer = search_indexer
        self._publisher = ChatStreamPublisher(
            session=session,
            channel_id=turn.channel_id,
            agent_id=turn.agent_id,
            member_ids=turn.member_ids,
            actor_user_id=turn.user_id,
            trigger_message_id=turn.trigger_message_id,
            thread_root_id=turn.thread_root_id,
        )

    async def drive(
        self, stream: Callable[[ChatStreamPublisher], Coroutine[Any, Any, None]]
    ) -> None:
        turn = self._turn
        end = RunEnd.COMPLETED
        helpers: list[asyncio.Task[None]] = []
        try:
            await self._set_state("running")
            await set_chat_active_run(turn.channel_id, turn.agent_id, self._run_id)
            await self._emit_typing(started=True)
            stream_task = asyncio.create_task(stream(self._publisher))
            helpers = [
                asyncio.create_task(self._keep_alive()),
                asyncio.create_task(self._watch_for_stop(stream_task)),
            ]
            await stream_task
        except asyncio.CancelledError:
            # The watcher cancels only the stream task. A cancel of this task itself comes from the
            # job, and it has to travel on so the worker can finish shutting down.
            current = asyncio.current_task()
            if current is not None and current.cancelling():
                end = RunEnd.INTERRUPTED
                raise
            end = RunEnd.STOPPED
        except Exception as exc:
            logger.exception("Agent chat invocation failed")
            try:
                await self._publisher.write_agent_error_message(
                    str(exc) if isinstance(exc, ValidationError) else "Internal server error"
                )
            except Exception:
                logger.exception("Failed to write agent error message to chat")
            raise
        finally:
            for helper in helpers:
                helper.cancel()
            for outcome in await asyncio.gather(*helpers, return_exceptions=True):
                if isinstance(outcome, Exception):
                    logger.opt(exception=outcome).warning("Agent run helper task failed")
            await self._settle(end)

    async def mark_ended(self, end: RunEnd) -> None:
        try:
            await self._publisher.mark_run_ended(_END_MARKS[end])
        except Exception:
            logger.exception("Failed to mark the trigger message of a cancelled agent run")

    async def _settle(self, end: RunEnd) -> None:
        if end is not RunEnd.COMPLETED:
            await self._settle_reply()

        # A stop clicked just as the stream finishes or the worker shuts down loses the race
        # against the watcher's poll, but the cancel flag is still set. Honor it so the marker
        # reflects the user's intent.
        if end is not RunEnd.STOPPED:
            with contextlib.suppress(Exception):
                if await is_cancel_requested(self._run_id):
                    end = RunEnd.STOPPED
        if end is not RunEnd.COMPLETED:
            await self.mark_ended(end)

        await self._publisher.close()
        with contextlib.suppress(Exception):
            await self._set_state(end)
        with contextlib.suppress(Exception):
            await clear_chat_active_run(self._turn.channel_id, self._turn.agent_id)
        await self._emit_typing(started=False)

    async def _settle_reply(self) -> None:
        turn = self._turn
        try:
            # The stream was cancelled mid-await, so its transaction is unusable.
            await self._session.rollback()
            await self._publisher.settle_cancelled_reply(
                ChatChannelMessageWriter(
                    session=self._session,
                    search_indexer=self._search_indexer,
                    user_id=turn.user_id,
                    organization_id=turn.organization_id,
                    channel_id=turn.channel_id,
                    agent_id=turn.agent_id,
                    trigger_message_id=turn.trigger_message_id,
                    thread_root_id=turn.thread_root_id,
                    agent_name=turn.agent_name,
                )
            )
        except Exception:
            logger.exception("Failed to settle the reply of a cancelled agent run")
            with contextlib.suppress(Exception):
                await self._session.rollback()

    async def _emit_typing(self, *, started: bool) -> None:
        turn = self._turn
        await publish_channel_event_to_members(
            turn.member_ids,
            chat_evt.AGENT_TYPING,
            chat_evt.build_agent_typing_payload(
                agent_id=turn.agent_id,
                display_name=turn.agent_name,
                started=started,
                root_id=turn.thread_root_id,
            ),
            channel_id=turn.channel_id,
        )

    async def _set_state(self, status: str) -> None:
        await set_run_state(
            run_id=self._run_id,
            user_id=self._turn.user_id,
            organization_id=self._turn.organization_id,
            session_id=self._turn.channel_id,
            status=status,
        )

    async def _keep_alive(self) -> None:
        while True:
            await asyncio.sleep(TYPING_HEARTBEAT_SECONDS)
            await self._emit_typing(started=True)
            # Keep run-state + active-run alive for long turns. touch_run_state
            # only bumps the TTL, so a pending cancel flag is never clobbered.
            await touch_run_state(self._run_id)
            await set_chat_active_run(self._turn.channel_id, self._turn.agent_id, self._run_id)

    async def _watch_for_stop(self, stream_task: asyncio.Task[None]) -> None:
        while not stream_task.done():
            await asyncio.sleep(CANCEL_POLL_SECONDS)
            if await is_cancel_requested(self._run_id):
                stream_task.cancel()
                return
