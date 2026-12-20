"""Agents content-registry bindings."""

from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.content.registry import (
    register_content_loader,
    register_manage_override,
    register_ownership_transfer_hook,
)
from uniffy.core.models.agents.agent import Agent
from uniffy.core.models.agents.cron_task import AgentCronTask
from uniffy.core.types import ContentType
from uniffy.domains.agents.access import is_agents_builder

_registered = False


async def _load_agent(
    session: AsyncSession,
    organization_id: UUID,
    content_id: UUID,
) -> Agent | None:
    result = await session.execute(
        select(Agent).where(
            Agent.id == content_id,
            Agent.organization_id == organization_id,
        )
    )
    return result.scalar_one_or_none()


async def _load_cron_task(
    session: AsyncSession,
    organization_id: UUID,
    content_id: UUID,
) -> AgentCronTask | None:
    result = await session.execute(
        select(AgentCronTask).where(
            AgentCronTask.id == content_id,
            AgentCronTask.organization_id == organization_id,
        )
    )
    return result.scalar_one_or_none()


async def _repoint_execution_identity(
    session: AsyncSession,
    organization_id: UUID,
    content_id: UUID,
    new_owner_id: UUID,
) -> None:
    """A cron run executes with ``execution_user_id``'s permissions, so it must
    move with owner_id in the same transaction on every transfer path.

    The task also stops: its new owner did not write the prompt, so it runs in
    their name only once they switch it on themselves.
    """
    task = await _load_cron_task(session, organization_id, content_id)
    if task is not None:
        task.execution_user_id = new_owner_id
        task.is_enabled = False
        task.updated_at = datetime.now(UTC)


def register_agent_content() -> None:
    global _registered
    if _registered:
        return
    register_content_loader(ContentType.AGENT, _load_agent)
    register_manage_override(ContentType.AGENT, is_agents_builder)
    register_content_loader(ContentType.AGENT_CRON_TASK, _load_cron_task)
    register_ownership_transfer_hook(ContentType.AGENT_CRON_TASK, _repoint_execution_identity)
    _registered = True
