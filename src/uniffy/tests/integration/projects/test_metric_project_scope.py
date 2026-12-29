"""Dashboard metrics answer for a viewer who can read more projects than a statement has parameters.

asyncpg refuses a statement with more than 32,767 arguments, so an id list sent one argument per
project fails for the largest organizations.
"""

from dataclasses import replace

import pytest

from uniffy.core.models.projects.sprint import Sprint, SprintStatus
from uniffy.core.types import generate_id
from uniffy.domains.projects.metrics.queries import TaskMetricsReader
from uniffy.domains.projects.metrics.scope import MetricScope, ScopeResolver
from uniffy.infrastructure.database import open_session

pytestmark = pytest.mark.asyncio(loop_scope="session")

_ARGUMENT_LIMIT = 32_767


@pytest.fixture(scope="module")
def other_projects() -> tuple:
    return tuple(generate_id() for _ in range(_ARGUMENT_LIMIT))


async def _reader(db, project, other_projects) -> TaskMetricsReader:
    scope = await ScopeResolver(db, project.owner_id, project.organization_id).resolve(MetricScope())
    assert project.project_id in scope.project_ids
    return TaskMetricsReader(db, replace(scope, project_ids=(*other_projects, *scope.project_ids)))


async def test_running_sprints_are_found_among_every_readable_project(
    session, project, other_projects
) -> None:
    sprint = Sprint(
        project_id=project.project_id,
        organization_id=project.organization_id,
        name="Launch",
        status=SprintStatus.ACTIVE,
    )
    session.add(sprint)
    await session.commit()
    async with open_session() as db:
        running = await (await _reader(db, project, other_projects)).sprints(5)
    assert [(found.sprint_id, found.name) for found in running] == [(sprint.id, sprint.name)]


async def test_the_review_queue_knows_the_statuses_of_every_readable_project(
    project, other_projects
) -> None:
    waiting = await project.create("Waiting for review", status="status_review")
    await project.create("Not started")
    async with open_session() as db:
        queue = await (await _reader(db, project, other_projects)).review_queue(5)
    assert [item.task_id for item in queue.items] == [waiting]
