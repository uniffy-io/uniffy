"""A member's agent on a scripted model, with a due cron task that runs as that member.

The model is the one boundary double: a scripted client sits in the provider client cache, where a
decrypted credential would put the real one.
"""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any
from unittest.mock import MagicMock

from sqlalchemy import delete, select

from uniffy.core.database import SESSION_FACTORY_CTX_KEY
from uniffy.core.models.agents.agent import Agent
from uniffy.core.models.agents.cron_task import AgentCronTask
from uniffy.core.models.agents.message import AgentMessage
from uniffy.core.models.agents.provider_key import ProviderKey
from uniffy.core.models.agents.run_log import AgentRunLog
from uniffy.core.models.agents.session import AgentSession
from uniffy.core.realtime.buffer import UPDATE_BUFFER_CTX_KEY, UpdateBuffer
from uniffy.core.search import SEARCH_INDEXER_CTX_KEY
from uniffy.core.storage import OBJECT_STORAGE_CTX_KEY, ObjectStorage
from uniffy.core.types import generate_id
from uniffy.domains.agents.providers.base import CompletionResult, LLMProvider, ModelInfo
from uniffy.domains.agents.providers.clients import get_provider_lru
from uniffy.domains.calls.channels import CallsLifecycle
from uniffy.domains.calls.lifecycle import CALL_LIFECYCLE_CTX_KEY
from uniffy.infrastructure.database import open_session
from uniffy.tests.integration.access.realtime_live import BUDGET
from uniffy.tests.integration.access.recording_search import recording_indexer

MODEL = "scripted-model"


class ScriptedModel(LLMProvider):
    """Answers each completion with the next scripted turn."""

    name = "anthropic"

    def __init__(self, turns: list[CompletionResult]) -> None:
        self.turns = turns

    async def validate(self) -> tuple[bool, str | None]:
        return True, None

    async def chat_completion(self, messages: list[dict], model: str, **_: Any) -> CompletionResult:
        return self.turns.pop(0)

    async def get_available_models(self) -> list[ModelInfo]:
        return [
            ModelInfo(
                id=MODEL,
                display_name=MODEL,
                provider=self.name,
                context_window=200_000,
                supports_tools=True,
            )
        ]


@asynccontextmanager
async def scripted_cron_task(
    access: SimpleNamespace, model: LLMProvider, enabled_tools: list[str] | None = None
) -> AsyncIterator[SimpleNamespace]:
    async with open_session() as db:
        key = ProviderKey(
            organization_id=access.org_id,
            provider="anthropic",
            label="Scripted",
            encrypted_credential="unused",
            key_hint="none",
            created_by=access.member_id,
        )
        db.add(key)
        await db.flush()
        agent = Agent(
            organization_id=access.org_id,
            owner_id=access.member_id,
            name=f"Scheduler {generate_id().hex[:8]}",
            soul_prompt="",
            primary_model=MODEL,
            primary_provider_key_id=key.id,
            enabled_tools=enabled_tools or [],
        )
        db.add(agent)
        await db.flush()
        task = AgentCronTask(
            organization_id=access.org_id,
            owner_id=access.member_id,
            agent_id=agent.id,
            execution_user_id=access.member_id,
            name="Nightly tidy",
            prompt="Tidy up",
            cron_expression="0 3 * * *",
            timezone="UTC",
            next_run_at=datetime.now(UTC) - timedelta(minutes=1),
        )
        db.add(task)
        await db.commit()
        ids = SimpleNamespace(key_id=key.id, agent_id=agent.id, task_id=task.id)
    await get_provider_lru().set(ids.key_id, "unused", model)
    ctx = {
        SESSION_FACTORY_CTX_KEY: open_session,
        OBJECT_STORAGE_CTX_KEY: MagicMock(spec=ObjectStorage),
        SEARCH_INDEXER_CTX_KEY: recording_indexer(),
        UPDATE_BUFFER_CTX_KEY: UpdateBuffer(pending_budget_bytes=BUDGET),
        CALL_LIFECYCLE_CTX_KEY: CallsLifecycle(open_session),
    }
    try:
        yield SimpleNamespace(**vars(ids), ctx=ctx, model=model, access=access)
    finally:
        async with open_session() as db:
            await db.execute(delete(AgentRunLog).where(AgentRunLog.agent_id == ids.agent_id))
            sessions = select(AgentSession.id).where(AgentSession.agent_id == ids.agent_id)
            await db.execute(delete(AgentMessage).where(AgentMessage.session_id.in_(sessions)))
            await db.execute(delete(AgentCronTask).where(AgentCronTask.id == ids.task_id))
            await db.execute(delete(AgentSession).where(AgentSession.agent_id == ids.agent_id))
            await db.execute(delete(Agent).where(Agent.id == ids.agent_id))
            await db.execute(delete(ProviderKey).where(ProviderKey.id == ids.key_id))
            await db.commit()
