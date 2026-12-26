"""An automation waits while the person it runs as cannot act, and goes on when they are back."""

from collections.abc import Awaitable, Callable
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace as NS
from uuid import UUID

import pytest
import pytest_asyncio
from sqlalchemy import delete, select, update

from uniffy.core.models.agents.agent import Agent
from uniffy.core.models.agents.cron_task import AgentCronTask
from uniffy.core.models.login.organization import Organization
from uniffy.core.models.login.organization_member import OrganizationMember
from uniffy.core.models.login.user import User
from uniffy.core.types import generate_id
from uniffy.domains.agents.cron.jobs import jobs as cron_jobs
from uniffy.domains.agents.cron.operations import CronTaskOperations
from uniffy.domains.agents.cron.schedule import postpone_blocked_tasks
from uniffy.infrastructure.database import open_session
from uniffy.tests.integration.access.recording_search import recording_indexer

pytestmark = pytest.mark.asyncio(loop_scope="session")

SetActive = Callable[[NS, bool], Awaitable[None]]


async def _account(world: NS, active: bool) -> None:
    await world.session.execute(
        update(User).where(User.id == world.user_id).values(is_active=active)
    )


async def _membership(world: NS, active: bool) -> None:
    await world.session.execute(
        update(OrganizationMember)
        .where(
            OrganizationMember.user_id == world.user_id,
            OrganizationMember.organization_id == world.org_id,
        )
        .values(is_active=active)
    )


async def _organization(world: NS, active: bool) -> None:
    await world.session.execute(
        update(Organization).where(Organization.id == world.org_id).values(is_suspended=not active)
    )


@pytest_asyncio.fixture(loop_scope="session")
async def world(session, access) -> NS:
    """Two overdue tasks, one run as the member and one as the admin."""
    agent = Agent(
        organization_id=access.org_id,
        owner_id=access.admin_id,
        name=f"Scheduler {generate_id().hex[:8]}",
        soul_prompt="",
    )
    session.add(agent)
    await session.flush()
    agent_id = agent.id
    overdue = datetime.now(UTC) - timedelta(minutes=2)

    def task(user_id: UUID) -> AgentCronTask:
        return AgentCronTask(
            organization_id=access.org_id,
            owner_id=user_id,
            agent_id=agent_id,
            execution_user_id=user_id,
            name="Daily digest",
            prompt="Summarize",
            cron_expression="0 3 * * *",
            timezone="UTC",
            next_run_at=overdue,
        )

    mine, theirs = task(access.member_id), task(access.admin_id)
    session.add_all([mine, theirs])
    await session.commit()
    yield NS(
        session=session,
        org_id=access.org_id,
        user_id=access.member_id,
        mine=mine.id,
        theirs=theirs.id,
    )
    await session.rollback()
    await session.execute(delete(AgentCronTask).where(AgentCronTask.agent_id == agent_id))
    await session.execute(delete(Agent).where(Agent.id == agent_id))
    await session.commit()


async def _due(world: NS) -> set[UUID]:
    tasks = await CronTaskOperations(world.session, recording_indexer()).get_due_tasks()
    return {task.id for task in tasks} & {world.mine, world.theirs}


async def _read(world: NS, task_id: UUID) -> AgentCronTask:
    return await world.session.scalar(
        select(AgentCronTask)
        .where(AgentCronTask.id == task_id)
        .execution_options(populate_existing=True)
    )


@pytest.mark.parametrize("set_active", [_account, _membership], ids=["account", "membership"])
async def test_only_the_person_who_cannot_act_is_skipped(world, set_active: SetActive) -> None:
    assert await _due(world) == {world.mine, world.theirs}

    await set_active(world, False)
    await world.session.commit()

    assert await _due(world) == {world.theirs}


@pytest.mark.parametrize(
    "set_active",
    [_account, _membership, _organization],
    ids=["account", "membership", "organization"],
)
async def test_a_return_waits_for_the_next_scheduled_time(world, set_active: SetActive) -> None:
    await set_active(world, False)
    await world.session.commit()

    await postpone_blocked_tasks(world.session)
    await set_active(world, True)
    await world.session.commit()

    task = await _read(world, world.mine)
    assert world.mine not in await _due(world)
    assert task.next_run_at > datetime.now(UTC)
    assert (task.next_run_at.hour, task.next_run_at.minute) == (3, 0)
    assert task.is_enabled
    assert (task.run_count, task.consecutive_failures, task.last_run_at) == (0, 0, None)


async def test_a_task_that_can_run_is_never_postponed(world) -> None:
    before = (await _read(world, world.theirs)).next_run_at

    await _account(world, False)
    await world.session.commit()
    await postpone_blocked_tasks(world.session)

    assert (await _read(world, world.theirs)).next_run_at == before
    assert await _due(world) == {world.theirs}


async def test_a_long_absence_costs_no_failures_and_leaves_no_burst(
    world, monkeypatch: pytest.MonkeyPatch
) -> None:
    ran: list[UUID] = []

    async def execute(ctx: dict, session: object, run: cron_jobs.CronRun) -> None:
        ran.append(run.task_id)

    async def only_ours(self: CronTaskOperations) -> list[AgentCronTask]:
        return [task for task in await due(self) if task.id in {world.mine, world.theirs}]

    due = CronTaskOperations.get_due_tasks
    monkeypatch.setattr(CronTaskOperations, "get_due_tasks", only_ours)
    monkeypatch.setattr(cron_jobs, "_execute_single_cron_task", execute)
    ctx = {
        cron_jobs.SESSION_FACTORY_CTX_KEY: open_session,
        cron_jobs.SEARCH_INDEXER_CTX_KEY: recording_indexer(),
    }
    await _account(world, False)
    await world.session.commit()

    # More missed times than the failures that switch a task off.
    for _ in range(5):
        await cron_jobs.execute_agent_cron_tasks(ctx)
        await world.session.execute(
            update(AgentCronTask)
            .where(AgentCronTask.id == world.mine)
            .values(next_run_at=datetime.now(UTC) - timedelta(minutes=1))
        )
        await world.session.commit()
    await cron_jobs.execute_agent_cron_tasks(ctx)
    await _account(world, True)
    await world.session.commit()
    await cron_jobs.execute_agent_cron_tasks(ctx)

    task = await _read(world, world.mine)
    assert ran == [world.theirs]
    assert task.is_enabled
    assert task.consecutive_failures == 0
