"""Skill jobs settle their result with one database connection per job.

A finalizer opens its own session. When the job still holds a connection at that point, enough jobs
finishing together wait for each other until the pool times out.
"""

from unittest.mock import AsyncMock

import pytest
from sqlalchemy.ext.asyncio import async_sessionmaker

from uniffy.core.errors import ValidationError
from uniffy.core.models.agents.skill_draft import (
    AgentSkillDraft,
    AgentSkillDraftStatus,
    SkillGenerationError,
)
from uniffy.core.models.agents.skill_evaluation_run import (
    SkillEvaluationError,
    SkillEvaluationStatus,
)
from uniffy.domains.agents.skills.evaluations import lifecycle
from uniffy.domains.agents.skills.evaluations.jobs import jobs as evaluation_jobs
from uniffy.domains.agents.skills.jobs import jobs as generation_jobs
from uniffy.infrastructure.database.session import create_database_engine
from uniffy.tests.integration.internal.migrations.test_skill_evaluations import (
    evaluation_db as evaluation_db,
)
from uniffy.tests.integration.internal.migrations.test_skill_evaluations import read, request
from uniffy.tests.integration.internal.migrations.test_skill_generation import (
    generation_db as generation_db,
)
from uniffy.tests.integration.internal.migrations.test_skill_generation import request_draft


@pytest.fixture
async def one_connection(generation_db):
    engine = create_database_engine(pool_size=1, max_overflow=0, pool_timeout=2)
    try:
        yield async_sessionmaker(engine, expire_on_commit=False)
    finally:
        await engine.dispose()


def no_provider(monkeypatch, jobs) -> None:
    monkeypatch.setattr(
        jobs,
        "resolve_provider_and_model",
        AsyncMock(side_effect=ValidationError("model", "Configure a provider")),
    )


async def generated(db) -> AgentSkillDraft:
    draft = await request_draft(db)
    await generation_jobs.generate_skill_draft({}, str(draft.id), 1)
    async with db.sessions() as session:
        return await session.get(AgentSkillDraft, draft.id)


async def test_a_generated_draft_is_saved_on_the_jobs_only_connection(
    generation_db, one_connection, monkeypatch
):
    monkeypatch.setattr(generation_jobs, "open_session", one_connection)
    draft = await generated(generation_db)
    assert (draft.status, draft.generation_error) == (AgentSkillDraftStatus.PENDING, None)


async def test_a_draft_without_a_provider_is_settled_on_the_jobs_only_connection(
    generation_db, one_connection, monkeypatch
):
    monkeypatch.setattr(generation_jobs, "open_session", one_connection)
    no_provider(monkeypatch, generation_jobs)
    draft = await generated(generation_db)
    assert draft.status == AgentSkillDraftStatus.GENERATION_FAILED
    assert draft.generation_error == SkillGenerationError.PROVIDER_REQUIRED


@pytest.fixture
def evaluate(evaluation_db, one_connection, monkeypatch):
    for module in (evaluation_jobs, lifecycle):
        monkeypatch.setattr(module, "open_session", one_connection)

    async def run():
        [queued] = await request(evaluation_db)
        await evaluation_jobs.run_skill_evaluation({}, str(queued.id))
        return await read(evaluation_db, queued.id)

    return run


async def test_an_evaluation_is_settled_on_the_jobs_only_connection(evaluate):
    run = await evaluate()
    assert (run.status, run.error) == (SkillEvaluationStatus.PASSED, None)
    assert run.input_tokens == 200
    assert run.cost is not None


async def test_an_evaluation_without_a_provider_is_settled_on_the_jobs_only_connection(
    evaluate, monkeypatch
):
    no_provider(monkeypatch, evaluation_jobs)
    run = await evaluate()
    assert run.error == SkillEvaluationError.PROVIDER_REQUIRED
