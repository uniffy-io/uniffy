"""Agent runs on live PostgreSQL: a failing write tool keeps earlier writes and cron bookkeeping."""

from collections.abc import AsyncIterator
from datetime import UTC, datetime
from types import SimpleNamespace

import pytest
import pytest_asyncio
from sqlalchemy import select

from uniffy.core.models.agents.cron_task import AgentCronRunStatus, AgentCronTask
from uniffy.core.models.agents.run_log import AgentRunKind, AgentRunLog, AgentRunStatus
from uniffy.core.models.audit.event import AuditEvent
from uniffy.core.models.notes.note import Note
from uniffy.core.types import generate_id
from uniffy.domains.agents.cron.jobs.jobs import (
    execute_agent_cron_tasks,
    execute_single_agent_cron_task,
)
from uniffy.domains.agents.providers.base import CompletionResult, CompletionStopReason, ToolCall
from uniffy.infrastructure.database import open_session
from uniffy.tests.integration.access.scripted_agents import (
    MODEL,
    ScriptedModel,
    scripted_cron_task,
)

pytestmark = pytest.mark.asyncio(loop_scope="session")

FOLDER = "Cron folder"


def tool_turn() -> list[CompletionResult]:
    """One turn with two write tools, the second of which names a task that does not exist."""
    calls = [
        ToolCall(id="create", name="notes-create_folder", input={"name": FOLDER}),
        ToolCall(
            id="update",
            name="tasks-update_task",
            input={"task_id": str(generate_id()), "title": "Never there"},
        ),
    ]
    return [
        CompletionResult(
            content="", model=MODEL, stop_reason=CompletionStopReason.TOOL_USE, tool_calls=calls
        ),
        CompletionResult(content="Done", model=MODEL),
    ]


@pytest_asyncio.fixture(loop_scope="session")
async def cron(access: SimpleNamespace) -> AsyncIterator[SimpleNamespace]:
    tools = ["notes.create_folder", "tasks.update_task"]
    async with scripted_cron_task(access, ScriptedModel(tool_turn()), tools) as task:
        yield task


async def outcome(cron: SimpleNamespace) -> SimpleNamespace:
    async with open_session() as db:
        task = await db.get(AgentCronTask, cron.task_id)
        logs = (
            (await db.execute(select(AgentRunLog).where(AgentRunLog.agent_id == cron.agent_id)))
            .scalars()
            .all()
        )
        actions = (
            (
                await db.execute(
                    select(AuditEvent.action).where(
                        AuditEvent.organization_id == cron.access.org_id,
                        AuditEvent.action.like("agent.tool_call.%"),
                    )
                )
            )
            .scalars()
            .all()
        )
        folders = (
            (
                await db.execute(
                    select(Note.id).where(
                        Note.organization_id == cron.access.org_id, Note.title == FOLDER
                    )
                )
            )
            .scalars()
            .all()
        )
    assert task is not None
    return SimpleNamespace(task=task, logs=logs, actions=sorted(actions), folders=folders)


EXPECTED_AUDIT = ["agent.tool_call.notes.create_folder", "agent.tool_call.tasks.update_task"]


async def test_scheduled_run_with_a_failing_write_tool_completes_its_bookkeeping(cron) -> None:
    result = await execute_agent_cron_tasks(cron.ctx)

    found = await outcome(cron)
    assert result == {"executed": 1, "errors": 0}
    assert (found.task.last_run_status, found.task.run_count) == (AgentCronRunStatus.SUCCESS, 1)
    assert found.task.consecutive_failures == 0
    assert found.task.next_run_at is not None and found.task.next_run_at > datetime.now(UTC)
    assert [(log.kind, log.cron_task_id) for log in found.logs] == [
        (AgentRunKind.CRON, cron.task_id)
    ]
    # The folder committed before the failing write, and both tool calls kept their audit fact.
    assert len(found.folders) == 1
    assert found.actions == EXPECTED_AUDIT


async def test_run_now_with_a_failing_write_tool_replaces_its_placeholder(cron) -> None:
    async with open_session() as db:
        placeholder = AgentRunLog(
            agent_id=cron.agent_id,
            user_id=cron.access.member_id,
            organization_id=cron.access.org_id,
            model="",
            kind=AgentRunKind.CRON,
            cron_task_id=cron.task_id,
            status=AgentRunStatus.PENDING,
        )
        db.add(placeholder)
        await db.commit()
        placeholder_id = placeholder.id

    result = await execute_single_agent_cron_task(cron.ctx, str(cron.task_id), str(placeholder_id))

    found = await outcome(cron)
    assert result == {"status": "success", "task_id": str(cron.task_id)}
    assert placeholder_id not in {log.id for log in found.logs}
    assert [(log.kind, log.status) for log in found.logs] == [
        (AgentRunKind.CRON, AgentRunStatus.SUCCESS)
    ]
    assert (found.task.last_run_status, found.task.run_count) == (AgentCronRunStatus.SUCCESS, 1)
    assert len(found.folders) == 1
    assert found.actions == EXPECTED_AUDIT
