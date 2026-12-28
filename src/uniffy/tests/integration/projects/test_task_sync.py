"""A client that applies every sync response holds exactly the project's live tasks.

Writes go through the real operations or through raw SQL, never through the marker itself, and the
assertions read what the client ends up with. Another transaction on the shared database can hold
the snapshot horizon back for a moment, which resends rows and never loses one, so no test counts
on a row arriving only once.
"""

import asyncio
import base64
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import delete, select, text, update

from uniffy.core.json_codec import dumps_bytes, loads
from uniffy.core.models.projects.task import Task
from uniffy.core.models.projects.task_removal import TaskRemoval
from uniffy.core.models.tags.tag import Tag, TagAssignment
from uniffy.core.search.indexer import build_content_urn
from uniffy.core.types import ContentType, generate_id
from uniffy.domains.projects.tasks import sync
from uniffy.domains.projects.time.worklogs import WorklogOperations
from uniffy.domains.tags.operations import TagOperations
from uniffy.infrastructure.database import open_session
from uniffy.tests.integration.projects.synced_project import SyncClient, create_synced_project

pytestmark = pytest.mark.asyncio(loop_scope="session")


def _position(cursor: str) -> dict:
    return loads(base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4)))


def _cursor(position: dict) -> str:
    return base64.urlsafe_b64encode(dumps_bytes(position)).decode().rstrip("=")


async def _quiet(client: SyncClient) -> None:
    """Sync until nothing is resent, which waits out transactions other sessions still hold."""
    for _ in range(100):
        pages = await client.sync()
        if not any(page.tasks or page.removed_task_ids for page in pages):
            return
        await asyncio.sleep(0.05)
    raise AssertionError("Unchanged tasks keep arriving")


async def test_a_snapshot_holds_every_live_task_and_no_trashed_one(project) -> None:
    kept = [await project.create(f"Task {number}") for number in range(5)]
    trashed = await project.create("Trashed")
    await project.delete(trashed)
    client = project.client()

    await client.sync()

    assert set(client.tasks) == {str(task_id) for task_id in kept}


async def test_small_pages_add_up_to_the_same_project(project) -> None:
    for number in range(7):
        await project.create(f"Task {number}")
    whole, paged = project.client(), project.client()

    await whole.sync()
    pages = await paged.sync(limit=2)

    assert all(len(page.tasks) + len(page.removed_task_ids) <= 2 for page in pages)
    assert len(pages) >= 4
    assert paged.tasks == whole.tasks
    assert len(whole.tasks) == 7


async def test_an_empty_project_still_gets_a_cursor(project) -> None:
    client = project.client()
    await client.sync()
    assert client.tasks == {} and client.cursor

    await project.create("First")
    await client.sync()
    assert client.titles == ["First"]


async def test_a_synced_task_leaves_out_what_the_client_derives(project) -> None:
    parent = await project.create("Parent")
    await project.create("Child", parent_id=parent)
    client = project.client()

    await client.sync()

    held = client.held(parent)
    assert (held.subtask_total, held.subtask_completed, held.user_role) == (0, 0, 0)


async def test_the_page_size_is_capped(project, monkeypatch) -> None:
    monkeypatch.setattr(sync, "MAX_SYNC_PAGE_SIZE", 3)
    for number in range(4):
        await project.create(f"Task {number}")

    first = await project.client().call(limit=10_000)
    assert len(first.tasks) == 3 and first.has_more


async def test_nothing_changed_sends_nothing(project) -> None:
    await project.create("Still")
    client = project.client()
    await client.sync()
    await _quiet(client)


async def test_a_delta_carries_only_what_changed(project) -> None:
    edited = await project.create("Edited")
    await project.create("Untouched")
    client = project.client()
    await client.sync()
    await _quiet(client)

    created = await project.create("Created")
    await project.update(edited, title="Renamed", status="status_in_progress")
    pages = await client.sync()

    sent = {task.id for page in pages for task in page.tasks}
    assert sent == {str(edited), str(created)}
    assert client.titles == ["Created", "Renamed", "Untouched"]
    assert client.held(edited).status == "status_in_progress"


async def test_bulk_sql_reaches_the_delta(session, project) -> None:
    ids = [await project.create(f"Task {number}") for number in range(3)]
    client = project.client()
    await client.sync()

    await session.execute(
        text("UPDATE projects_tasks SET priority = 'priority_high' WHERE project_id = :id"),
        {"id": project.project_id},
    )
    await session.commit()
    await client.sync()

    assert {client.held(task_id).priority for task_id in ids} == {"priority_high"}


async def test_a_transaction_that_commits_late_is_not_skipped(project) -> None:
    early, late = await project.create("Early"), await project.create("Late")
    client = project.client()
    await client.sync()

    async with open_session() as slow:
        # Writes first and commits last, so its times lie before everything the client saw.
        await slow.execute(
            update(Task)
            .where(Task.id == late)
            .values(title="Late, renamed", updated_at=datetime.now(UTC))
        )
        await project.update(early, title="Early, renamed")
        await client.sync()
        assert client.titles == ["Early, renamed", "Late"]
        await slow.commit()
    await client.sync()

    assert client.titles == ["Early, renamed", "Late, renamed"]


async def test_a_late_commit_during_a_snapshot_is_not_skipped(project) -> None:
    ids = [await project.create(f"Task {number}") for number in range(5)]
    client = project.client()

    async with open_session() as slow:
        await slow.execute(update(Task).where(Task.id == ids[4]).values(title="Late"))
        await project.update(ids[0], title="Early")
        await client.page(limit=2)
        await slow.commit()
    while (await client.page(limit=2)).has_more:
        pass
    await client.sync()

    assert client.held(ids[4]).title == "Late"


async def test_changes_while_a_snapshot_is_paged_are_in_the_result(project) -> None:
    ids = [await project.create(f"Task {number}") for number in range(6)]
    client = project.client()
    first = await client.page(limit=2)
    sent = first.tasks[0].id
    waiting = next(task_id for task_id in ids if client.held(task_id) is None)

    await project.delete(next(i for i in ids if str(i) == sent), permanent=True)
    await project.update(waiting, title="Changed")
    created = await project.create("Added")
    while (await client.page(limit=2)).has_more:
        pass

    expected = {str(task_id) for task_id in [*ids, created]} - {sent}
    assert set(client.tasks) == expected
    assert client.held(waiting).title == "Changed"


async def test_a_trashed_task_is_removed_and_a_returning_one_comes_back(session, project) -> None:
    task_id = await project.create("Comes and goes")
    client = project.client()
    await client.sync()

    await project.delete(task_id)
    pages = await client.sync()
    assert str(task_id) in {removed for page in pages for removed in page.removed_task_ids}
    assert client.tasks == {}

    await session.execute(
        update(Task).where(Task.id == task_id).values(is_deleted=False, deleted_at=None)
    )
    await session.commit()
    await client.sync()
    assert client.titles == ["Comes and goes"]


async def test_a_permanent_delete_is_removed(project) -> None:
    gone, kept = await project.create("Gone"), await project.create("Kept")
    client = project.client()
    await client.sync()

    await project.delete(gone, permanent=True)
    await client.sync()

    assert set(client.tasks) == {str(kept)}


async def test_deletes_page_with_the_same_limit(session, project) -> None:
    ids = [await project.create(f"Task {number}") for number in range(7)]
    client = project.client()
    await client.sync()

    await session.execute(delete(Task).where(Task.id.in_(ids[:5])))
    await session.commit()
    pages = await client.sync(limit=2)

    assert max(len(page.tasks) + len(page.removed_task_ids) for page in pages) == 2
    assert set(client.tasks) == {str(task_id) for task_id in ids[5:]}


async def _tag(project, name: str) -> Tag:
    async with open_session() as session:
        return await TagOperations(session, project.indexer).create(
            actor_id=project.owner_id, organization_id=project.organization_id, name=name
        )


async def _on_tags(project, change) -> None:
    async with open_session() as session:
        await change(TagOperations(session, project.indexer))


async def test_every_change_to_a_tag_reaches_its_tasks(project) -> None:
    task_id = await project.create("Tagged")
    first, second = await _tag(project, "alpha"), await _tag(project, "beta")
    client = project.client()
    await client.sync()
    who = {"actor_id": project.owner_id, "organization_id": project.organization_id}
    urn = build_content_urn(ContentType.TASK, task_id)

    async def names() -> list[str]:
        await client.sync()
        return sorted(tag.name for tag in client.held(task_id).tags)

    await _on_tags(project, lambda ops: ops.assign(**who, content_urn=urn, tag_ids=[first.id]))
    assert await names() == ["alpha"]

    await _on_tags(project, lambda ops: ops.update(**who, tag_id=first.id, name="gamma"))
    assert await names() == ["gamma"]

    await _on_tags(project, lambda ops: ops.update(**who, tag_id=first.id, color="#112233"))
    await client.sync()
    assert client.held(task_id).tags[0].color == "#112233"

    await _on_tags(
        project,
        lambda ops: ops.merge_tags(**who, source_tag_id=first.id, target_tag_id=second.id),
    )
    assert await names() == ["beta"]

    await _on_tags(
        project, lambda ops: ops.unassign(**who, content_urn=urn, tag_ids=[second.id])
    )
    assert await names() == []

    await _on_tags(
        project, lambda ops: ops.replace_manual_tags(**who, content_urn=urn, tag_ids=[second.id])
    )
    assert await names() == ["beta"]

    await _on_tags(project, lambda ops: ops.delete(**who, tag_id=second.id))
    assert await names() == []


async def _marker(session, task_id) -> int:
    return await session.scalar(select(Task.change_xid).where(Task.id == task_id))


async def test_using_a_tag_elsewhere_leaves_its_tasks_unmarked(session, project) -> None:
    tagged, other = await project.create("Tagged"), await project.create("Other")
    tag = await _tag(project, "shared")
    who = {"actor_id": project.owner_id, "organization_id": project.organization_id}
    for task_id in (tagged, other):
        before = await _marker(session, tagged)
        await _on_tags(
            project,
            lambda ops, urn=build_content_urn(ContentType.TASK, task_id): ops.assign(
                **who, content_urn=urn, tag_ids=[tag.id]
            ),
        )
        await session.rollback()

    assert await _marker(session, tagged) == before


async def test_a_tag_change_keeps_the_time_the_task_was_edited(session, project) -> None:
    task_id = await project.create("Tagged")
    edited = await session.scalar(select(Task.updated_at).where(Task.id == task_id))
    await session.rollback()
    before = await _marker(session, task_id)
    await session.rollback()

    tag = await _tag(project, "quiet")
    session.add(
        TagAssignment(
            tag_id=tag.id,
            content_urn=build_content_urn(ContentType.TASK, task_id),
            content_type=ContentType.TASK.value,
            sources=["manual"],
        )
    )
    await session.commit()

    assert await _marker(session, task_id) > before
    assert await session.scalar(select(Task.updated_at).where(Task.id == task_id)) == edited


async def test_logged_time_reaches_the_delta(session, project) -> None:
    task_id = await project.create("Timed")
    client = project.client()
    await client.sync()

    row, _ = await WorklogOperations(session).create(
        project.owner_id,
        project.organization_id,
        task_id,
        work_date=datetime.now(UTC).date(),
        duration_minutes=45,
    )
    await client.sync()
    assert client.held(task_id).time_spent_minutes == 45

    await WorklogOperations(session).delete(
        project.owner_id, project.organization_id, row.worklog.id
    )
    await client.sync()
    assert not client.held(task_id).has_field("time_spent_minutes")


def _later(position: dict) -> dict:
    return position | {"x": position["x"] + 10**12}


def _later_snapshot(position: dict) -> dict:
    return position | {"m": "s", "n": [position["x"] + 10**12, position["t"]]}


def _old(position: dict) -> dict:
    age = int(sync.CURSOR_LIFETIME.total_seconds()) + 60
    return position | {"t": position["t"] - age}


@pytest.mark.parametrize(
    "tamper",
    [
        pytest.param(lambda _: "not a cursor", id="malformed"),
        pytest.param(lambda _: _cursor({"f": "x"}), id="incomplete"),
        pytest.param(lambda _: _cursor([1, 2]), id="another shape"),
        pytest.param(lambda c: _cursor(_old(_position(c))), id="expired"),
        pytest.param(lambda c: _cursor(_later(_position(c))), id="ahead of the database"),
        pytest.param(lambda c: _cursor(_later_snapshot(_position(c))), id="snapshot ahead"),
        pytest.param(lambda c: _cursor(_position(c) | {"x": -1}), id="negative"),
        pytest.param(lambda c: _cursor(_position(c) | {"m": "z"}), id="unknown mode"),
        pytest.param(lambda c: _cursor(_position(c) | {"n": [1]}), id="half a start"),
    ],
)
async def test_a_cursor_that_cannot_continue_resets_without_data(project, tamper) -> None:
    await project.create("Secret plan")
    client = project.client()
    await client.sync()
    client.cursor = tamper(client.cursor)

    response = await client.page()

    assert response.reset and not response.has_more
    assert not response.tasks and not response.removed_task_ids and not response.next_cursor
    await client.sync()
    assert client.titles == ["Secret plan"]


async def test_a_cursor_belongs_to_one_user_project_and_organization(
    session, access, buffer, project
) -> None:
    await project.create("Mine")
    other = await create_synced_project(session, access.org_id, access.member_id, buffer)
    issued = project.client()
    await issued.sync()

    for stranger in (project.client(access.peer_id), other.client()):
        stranger.cursor = issued.cursor
        response = await stranger.call()
        assert response.reset and not response.tasks


async def test_a_cursor_from_another_database_resets(project, monkeypatch) -> None:
    """A dump restored next to the old tables keeps the server and the timeline, not the table."""
    await project.create("Restored")
    client = project.client()
    await client.sync()
    monkeypatch.setattr(
        sync, "_CLOCK", text(sync._CLOCK.text.replace("'projects_tasks'", "'projects_sprints'"))
    )

    assert (await client.call()).reset


async def _restore_from_dump(session, *task_ids) -> None:
    """A restore loads rows before it creates triggers, so they keep ids of the old server."""
    await session.execute(text("SET LOCAL session_replication_role = replica"))
    await session.execute(
        text(
            "UPDATE projects_tasks SET change_xid = "
            "(pg_current_xact_id()::text::bigint + 1000000000)::text::xid8 WHERE id = ANY(:ids)"
        ),
        {"ids": list(task_ids)},
    )
    await session.commit()


async def test_a_restored_project_pages_to_its_end(session, project) -> None:
    ids = [await project.create(f"Task {number}") for number in range(5)]
    await _restore_from_dump(session, *ids[:4])
    client = project.client()

    pages = await client.sync(limit=2)

    assert not any(page.reset for page in pages)
    assert set(client.tasks) == {str(task_id) for task_id in ids}


async def test_markers_from_a_restored_dump_are_sent_once_and_not_again(session, project) -> None:
    restored, normal = await project.create("Restored"), await project.create("Normal")
    await _restore_from_dump(session, restored)
    client = project.client()

    await client.sync()
    assert client.titles == ["Normal", "Restored"]
    await _quiet(client)

    await project.update(restored, title="Edited here")
    await client.sync()
    assert client.titles == ["Edited here", "Normal"]
    assert client.held(normal) is not None


async def test_removals_outlive_every_cursor_and_no_longer(session, project) -> None:
    now = datetime.now(UTC)
    ages = {
        "needed": sync.CURSOR_LIFETIME,
        "expired": sync.REMOVAL_RETENTION + timedelta(minutes=1),
    }
    ids = {name: generate_id() for name in ages}
    session.add_all([
        TaskRemoval(
            project_id=project.project_id,
            removed_xid=1,
            task_id=ids[name],
            organization_id=project.organization_id,
            removed_at=now - age,
        )
        for name, age in ages.items()
    ])
    await session.commit()

    while await sync.prune_removals(session, batch_size=1000) == 1000:
        await session.commit()
    await session.commit()

    left = await session.scalars(
        select(TaskRemoval.task_id).where(TaskRemoval.project_id == project.project_id)
    )
    assert set(left) == {ids["needed"]}
