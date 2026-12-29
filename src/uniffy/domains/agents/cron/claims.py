"""Takes a due task for exactly one run, because a second one would repeat what its tools did."""

from datetime import UTC, datetime, timedelta
from uuid import UUID

from sqlalchemy import Select, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.models.agents.agent import Agent
from uniffy.core.models.agents.cron_task import AgentCronRunStatus, AgentCronTask
from uniffy.domains.agents.cron.schedule import compute_next_run, identity_can_run

# Well past the egress job timeout, so a run this old has lost its worker.
RUN_LOST_AFTER = timedelta(minutes=30)
RUN_LOST = "Execution was lost before completing"


def due_tasks() -> Select[tuple[AgentCronTask]]:
    """Every task that may start now. A deleted agent cannot answer and a blocked person may not
    act, so neither costs a task a failed run. A task that still runs waits for its next time.
    """
    return (
        select(AgentCronTask)
        .join(Agent, Agent.id == AgentCronTask.agent_id)
        .where(
            AgentCronTask.is_enabled.is_(True),
            AgentCronTask.is_deleted.is_(False),
            AgentCronTask.next_run_at <= datetime.now(UTC),
            AgentCronTask.last_run_status.is_distinct_from(AgentCronRunStatus.PENDING),
            Agent.is_deleted.is_(False),
            identity_can_run(),
        )
    )


async def claim_due_task(session: AsyncSession, task_id: UUID) -> AgentCronTask | None:
    """Commits the start of a run, or returns None when the task is no longer due. The next time
    is set before the run, so a run that never ends cannot make the task due again.
    """
    task = await session.scalar(
        due_tasks()
        .where(AgentCronTask.id == task_id)
        .with_for_update(of=AgentCronTask, skip_locked=True)
        .execution_options(populate_existing=True)
    )
    if task is not None:
        task.last_run_at = datetime.now(UTC)
        task.last_run_status = AgentCronRunStatus.PENDING
        task.last_run_error = None
        task.next_run_at = compute_next_run(task.cron_expression, task.timezone)
    await session.commit()
    return task


async def close_lost_runs(session: AsyncSession) -> int:
    """Frees tasks whose worker died before it could close the run."""
    result = await session.execute(
        update(AgentCronTask)
        .where(
            AgentCronTask.last_run_status == AgentCronRunStatus.PENDING,
            AgentCronTask.last_run_at < datetime.now(UTC) - RUN_LOST_AFTER,
        )
        .values(last_run_status=AgentCronRunStatus.ERROR, last_run_error=RUN_LOST)
    )
    await session.commit()
    return int(result.rowcount or 0)
