"""A scheduled agent run starts once: its tools may act, so nothing may start it a second time."""

import asyncio
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any
from uuid import UUID

import pytest
import pytest_asyncio
from sqlalchemy import select, update

from uniffy.core.jobs.shutdown import WORKER_STOPPING_CTX_KEY
from uniffy.core.models.agents.cron_task import AgentCronRunStatus, AgentCronTask
from uniffy.core.models.agents.run_log import AgentRunKind, AgentRunLog, AgentRunStatus
from uniffy.domains.agents.cron.claims import RUN_LOST_AFTER, claim_due_task
from uniffy.domains.agents.cron.jobs.jobs import (
    RUN_INTERRUPTED,
    execute_agent_cron_tasks,
    execute_single_agent_cron_task,
)
from uniffy.domains.agents.cron.operations import CronTaskOperations
from uniffy.domains.agents.providers.base import CompletionResult
from uniffy.infrastructure.database import open_session
from uniffy.tests.integration.access.scripted_agents import (
    MODEL,
    ScriptedModel,
    scripted_cron_task,
)

pytestmark = pytest.mark.asyncio(loop_scope="session")

# Only stops a hung test.
HANG_SECONDS = 20


class HeldModel(ScriptedModel):
    """Counts the runs that reach it and answers none before the test releases it."""

    def __init__(self) -> None:
        super().__init__([])
        self.calls = 0
        self.started = asyncio.Event()
        self.released = asyncio.Event()

    async def chat_completion(self, messages: list[dict], model: str, **_: Any) -> CompletionResult:
        self.calls += 1
        self.started.set()
        await self.released.wait()
        return CompletionResult(content="Done", model=MODEL)


@pytest_asyncio.fixture(loop_scope="session")
async def cron(
    access: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> AsyncIterator[SimpleNamespace]:
    async with scripted_cron_task(access, HeldModel()) as task:

        async def only_ours(self: CronTaskOperations) -> list[AgentCronTask]:
            return [row for row in await due(self) if row.id == task.task_id]

        due = CronTaskOperations.get_due_tasks
        monkeypatch.setattr(CronTaskOperations, "get_due_tasks", only_ours)
        yield task


async def read(cron: SimpleNamespace) -> SimpleNamespace:
    async with open_session() as db:
        task = await db.get(AgentCronTask, cron.task_id)
        logs = list(
            await db.scalars(select(AgentRunLog).where(AgentRunLog.agent_id == cron.agent_id))
        )
    assert task is not None
    return SimpleNamespace(task=task, logs=logs)


async def started(cron: SimpleNamespace, run: Any) -> asyncio.Task[Any]:
    job = asyncio.create_task(run)
    async with asyncio.timeout(HANG_SECONDS):
        await cron.model.started.wait()
    return job


async def cut_off(job: asyncio.Task[Any]) -> None:
    """Cancel the job, as a worker does when its wait for running jobs is over."""
    job.cancel()
    with pytest.raises(asyncio.CancelledError):
        await job


async def placeholder(cron: SimpleNamespace) -> UUID:
    """The history row "Run now" shows until the run settles."""
    async with open_session() as db:
        row = AgentRunLog(
            agent_id=cron.agent_id,
            user_id=cron.access.member_id,
            organization_id=cron.access.org_id,
            model="",
            kind=AgentRunKind.CRON,
            cron_task_id=cron.task_id,
            status=AgentRunStatus.PENDING,
        )
        db.add(row)
        await db.commit()
        return row.id


async def edit(cron: SimpleNamespace, **values: Any) -> None:
    async with open_session() as db:
        await db.execute(
            update(AgentCronTask).where(AgentCronTask.id == cron.task_id).values(**values)
        )
        await db.commit()


async def test_the_next_tick_leaves_a_task_alone_while_it_still_runs(cron) -> None:
    running = await started(cron, execute_agent_cron_tasks(cron.ctx))
    # Its next time comes while the run is still going.
    await edit(cron, next_run_at=datetime.now(UTC) - timedelta(seconds=1))
    async with asyncio.timeout(HANG_SECONDS):
        await execute_agent_cron_tasks(cron.ctx)
    cron.model.released.set()
    await running

    assert cron.model.calls == 1
    found = await read(cron)
    assert (found.task.last_run_status, found.task.run_count) == (AgentCronRunStatus.SUCCESS, 1)


async def test_two_ticks_that_read_the_same_due_task_run_it_once(cron) -> None:
    cron.model.released.set()
    async with open_session() as one, open_session() as other:
        claims = await asyncio.gather(
            claim_due_task(one, cron.task_id), claim_due_task(other, cron.task_id)
        )
    assert len([claim for claim in claims if claim is not None]) == 1


async def test_a_run_cut_off_by_a_shutdown_is_not_started_again(cron) -> None:
    await cut_off(await started(cron, execute_agent_cron_tasks(cron.ctx)))
    cron.model.released.set()
    await execute_agent_cron_tasks(cron.ctx)

    assert cron.model.calls == 1
    found = await read(cron)
    assert found.task.next_run_at > datetime.now(UTC)
    assert (found.task.last_run_status, found.task.last_run_error) == (
        AgentCronRunStatus.ERROR,
        RUN_INTERRUPTED,
    )
    # A deploy is no reason to switch the task off.
    assert (found.task.is_enabled, found.task.consecutive_failures) == (True, 0)
    assert [(log.kind, log.status, log.error) for log in found.logs] == [
        (AgentRunKind.CRON, AgentRunStatus.ERROR, RUN_INTERRUPTED)
    ]


async def test_a_cut_off_run_now_settles_its_placeholder(cron) -> None:
    log_id = await placeholder(cron)
    run = execute_single_agent_cron_task(cron.ctx, str(cron.task_id), str(log_id))
    await cut_off(await started(cron, run))

    found = await read(cron)
    assert [(log.id, log.status, log.error) for log in found.logs] == [
        (log_id, AgentRunStatus.ERROR, RUN_INTERRUPTED)
    ]
    assert found.task.last_run_status == AgentCronRunStatus.ERROR
    assert found.task.consecutive_failures == 0


async def test_a_worker_that_stops_leaves_due_tasks_to_the_next_one(cron) -> None:
    stopping = {**cron.ctx, WORKER_STOPPING_CTX_KEY: lambda: True}
    await execute_agent_cron_tasks(stopping)

    assert cron.model.calls == 0
    cron.model.released.set()
    await execute_agent_cron_tasks(cron.ctx)
    assert cron.model.calls == 1


async def test_a_run_whose_worker_died_frees_the_task(cron) -> None:
    long_ago = datetime.now(UTC) - RUN_LOST_AFTER - timedelta(minutes=1)
    await edit(cron, last_run_status=AgentCronRunStatus.PENDING, last_run_at=long_ago)
    cron.model.released.set()
    await execute_agent_cron_tasks(cron.ctx)

    assert cron.model.calls == 1
    assert (await read(cron)).task.last_run_status == AgentCronRunStatus.SUCCESS


async def test_an_edit_made_during_the_run_decides_the_next_time(cron) -> None:
    running = await started(cron, execute_agent_cron_tasks(cron.ctx))
    await edit(cron, cron_expression="30 5 * * *")
    cron.model.released.set()
    await running

    next_run_at = (await read(cron)).task.next_run_at
    assert (next_run_at.hour, next_run_at.minute) == (5, 30)
