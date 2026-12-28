"""Every committed change to a project's tasks sends one event, after the commit.

The recorder reads the project from its own connection when an event goes out, so an event sent
before the commit shows up as a client that would have synced too early.
"""

from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
import pytest_asyncio
from uniffy_proto.projects.v1.projects_pb import DeleteTasksRequest

from uniffy.core.errors import NotFoundError
from uniffy.core.events.realtime import ContentAccessAction
from uniffy.core.search.indexer import build_content_urn
from uniffy.core.storage import ObjectStorage
from uniffy.core.types import ContentType, generate_id
from uniffy.domains.projects import changes
from uniffy.domains.projects.fields.status_deletion import StatusDeletionOperations
from uniffy.domains.projects.recurrence import serialize_recurrence_config
from uniffy.domains.projects.sprints.operations import SprintOperations
from uniffy.domains.projects.tasks.handlers import TaskHandlers
from uniffy.domains.projects.tasks.realtime import TaskRealtimePersistence
from uniffy.domains.projects.time.worklogs import WorklogOperations
from uniffy.domains.tags.operations import TagOperations
from uniffy.infrastructure.database import open_session
from uniffy.tests.integration.access.rpc_calls import call_rpc

pytestmark = pytest.mark.asyncio(loop_scope="session")


@pytest_asyncio.fixture(loop_scope="session")
async def heard(project, monkeypatch):
    """Events since the last ``take``, each with the titles a client synced on it would hold."""
    events = []

    async def record(**event) -> None:
        client = project.client()
        await client.sync()
        events.append(SimpleNamespace(**event, client=client))

    monkeypatch.setattr(changes, "publish_content_access_changed", record)

    def take() -> list[SimpleNamespace]:
        taken = list(events)
        events.clear()
        return taken

    return take


def _one(events: list[SimpleNamespace], project) -> SimpleNamespace:
    assert [(event.action, event.content_id) for event in events] == [
        (ContentAccessAction.TASKS_CHANGED, project.project_id)
    ]
    assert events[0].organization_id == project.organization_id
    # Addressed to nobody in particular: the stream asks who may see it.
    assert not hasattr(events[0], "target_user_ids")
    return events[0].client


async def _tag(project, name: str):
    async with open_session() as session:
        return await TagOperations(session, project.indexer).create(
            actor_id=project.owner_id, organization_id=project.organization_id, name=name
        )


async def test_creating_a_task_with_tags_sends_one_event(project, heard) -> None:
    tag = await _tag(project, "urgent")
    task_id = await project.create("Written", tag_ids=[tag.id])

    client = _one(heard(), project)
    assert [tag.name for tag in client.held(task_id).tags] == ["urgent"]


async def test_an_update_that_commits_several_times_sends_one_event(project, heard) -> None:
    tag = await _tag(project, "done")
    parent = await project.create("Parent")
    weekly = serialize_recurrence_config({"pattern": "weekly", "interval": 1})
    child = await project.create("Child", parent_id=parent, recurrence_rule=weekly)
    heard()

    # The row, its tags, the completed parent and the next instance commit one after the other.
    await project.update(child, status="status_done", tag_ids=[tag.id])

    client = _one(heard(), project)
    assert client.held(parent).status == "status_done"
    assert [tag.name for tag in client.held(child).tags] == ["done"]
    assert len(client.tasks) == 3


async def test_a_bulk_update_sends_one_event(project, heard) -> None:
    ids = [await project.create(f"Task {number}") for number in range(3)]
    heard()

    async with project.operations() as ops:
        await ops.bulk_update(
            project.owner_id,
            project.organization_id,
            [str(task_id) for task_id in ids],
            priority="priority_high",
        )

    client = _one(heard(), project)
    assert {task.priority for task in client.tasks.values()} == {"priority_high"}


async def test_a_bulk_update_that_fails_half_way_still_reports_what_it_saved(
    project, heard
) -> None:
    saved = await project.create("Saved")
    heard()

    async with project.operations() as ops:
        with pytest.raises(NotFoundError):
            await ops.bulk_update(
                project.owner_id,
                project.organization_id,
                [str(saved), str(generate_id())],
                priority="priority_high",
            )

    assert _one(heard(), project).held(saved).priority == "priority_high"


async def test_a_refused_change_sends_nothing(project, heard) -> None:
    with pytest.raises(NotFoundError):
        await project.update(generate_id(), title="Nowhere")
    assert heard() == []


@pytest.mark.parametrize("permanent", [False, True])
async def test_deleting_several_tasks_sends_one_event(project, heard, permanent) -> None:
    ids = [await project.create(f"Task {number}") for number in range(3)]
    heard()
    handlers = TaskHandlers()
    handlers.storage = MagicMock(spec=ObjectStorage)
    handlers.search_indexer, handlers.buffer = project.indexer, project.buffer

    response = await call_rpc(
        handlers.delete_tasks,
        DeleteTasksRequest(
            organization_id=str(project.organization_id),
            task_ids=[str(task_id) for task_id in ids[:2]],
            permanent=permanent,
        ),
        user_id=project.owner_id,
        organization_id=project.organization_id,
    )

    assert response.deleted_count == 2
    assert set(_one(heard(), project).tasks) == {str(ids[2])}


async def test_tagging_from_outside_the_task_sends_one_event(project, heard) -> None:
    task_id = await project.create("Tagged")
    tag, merged = await _tag(project, "old"), await _tag(project, "kept")
    who = {"actor_id": project.owner_id, "organization_id": project.organization_id}
    urn = build_content_urn(ContentType.TASK, task_id)
    heard()

    async def names(change) -> list[str]:
        async with open_session() as session:
            await change(TagOperations(session, project.indexer))
        return [tag.name for tag in _one(heard(), project).held(task_id).tags]

    assert await names(lambda o: o.assign(**who, content_urn=urn, tag_ids=[tag.id])) == ["old"]
    assert await names(lambda o: o.update(**who, tag_id=tag.id, name="new")) == ["new"]
    assert await names(
        lambda o: o.merge_tags(**who, source_tag_id=tag.id, target_tag_id=merged.id)
    ) == ["kept"]
    assert await names(lambda o: o.unassign(**who, content_urn=urn, tag_ids=[merged.id])) == []
    await names(lambda o: o.assign(**who, content_urn=urn, tag_ids=[merged.id]))
    assert await names(lambda o: o.delete(**who, tag_id=merged.id)) == []


async def test_a_tag_on_something_else_sends_no_task_event(project, heard) -> None:
    tag = await _tag(project, "project tag")
    async with open_session() as session:
        await TagOperations(session, project.indexer).assign(
            actor_id=project.owner_id,
            organization_id=project.organization_id,
            content_urn=build_content_urn(ContentType.PROJECT, project.project_id),
            tag_ids=[tag.id],
        )
    assert heard() == []


async def test_logging_time_sends_one_event(session, project, heard) -> None:
    task_id = await project.create("Timed")
    heard()
    worklogs = WorklogOperations(session)
    who = (project.owner_id, project.organization_id)

    row, _ = await worklogs.create(
        *who, task_id, work_date=datetime.now(UTC).date(), duration_minutes=30
    )
    assert _one(heard(), project).held(task_id).time_spent_minutes == 30

    await worklogs.update(*who, row.worklog.id, duration_minutes=60)
    assert _one(heard(), project).held(task_id).time_spent_minutes == 60

    await worklogs.delete(*who, row.worklog.id)
    assert not _one(heard(), project).held(task_id).has_field("time_spent_minutes")


async def test_typing_wakes_clients_only_when_a_reference_changes(session, project, heard) -> None:
    task_id = await project.create("Described")
    heard()

    async def save(text: str) -> None:
        saved = await TaskRealtimePersistence(session, project.indexer).stage_save(
            project.organization_id, task_id, text, actor_id=project.owner_id
        )
        await session.commit()
        await saved[1]()

    await save("Plain text")
    assert heard() == []

    urn = build_content_urn(ContentType.PROJECT, project.project_id)
    await save(f"See [[[the project|{urn}]]]")
    assert list(_one(heard(), project).held(task_id).outgoing_references) == [urn]


async def test_deleting_a_sprint_sends_one_event(session, project, heard) -> None:
    sprints = SprintOperations(session)
    who = (project.owner_id, project.organization_id)
    sprint = await sprints.create(*who, project.project_id, "Sprint 1")
    ids = [await project.create(f"Task {n}", sprint_id=sprint.id) for n in range(2)]
    heard()

    await sprints.delete(*who, sprint.id)

    client = _one(heard(), project)
    assert not any(client.held(task_id).has_field("sprint_id") for task_id in ids)


async def test_deleting_a_status_sends_one_event(session, project, heard) -> None:
    ids = [await project.create(f"Task {n}", status="status_review") for n in range(2)]
    heard()

    await StatusDeletionOperations(session, project.indexer, project.buffer).delete(
        project.owner_id,
        project.organization_id,
        project.project_id,
        "status_review",
        move_to="status_todo",
    )

    client = _one(heard(), project)
    assert {client.held(task_id).status for task_id in ids} == {"status_todo"}
