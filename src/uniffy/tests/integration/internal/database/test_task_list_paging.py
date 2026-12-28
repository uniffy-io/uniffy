"""ListTasks pages a project by keyset: bounded, bound to its request, and counted once."""

import base64
from datetime import UTC, datetime
from types import SimpleNamespace

import pytest
import pytest_asyncio
from connectrpc.code import Code
from connectrpc.errors import ConnectError
from protobuf import Oneof
from sqlalchemy import delete
from uniffy_proto.projects.v1.projects_pb import (
    ListTasksRequest,
    SortDirection,
    TaskFieldRef,
    TaskFilterCondition,
    TaskFilterGroup,
    TaskFilterNode,
    TaskFilterOperator,
    TaskFilterValue,
    TaskPseudoField,
    TaskSort,
)

from uniffy.core.converters.common_proto import content_role_to_proto
from uniffy.core.json_codec import dumps_bytes, loads
from uniffy.core.models.projects.project import Project
from uniffy.core.models.projects.task import Task
from uniffy.core.types import AccessMode, ContentRole, generate_id
from uniffy.domains.projects.projects import ProjectOperations
from uniffy.domains.projects.tasks import reader as reader_module
from uniffy.domains.projects.tasks.listing import TaskListing
from uniffy.domains.projects.tasks.read_handlers import TaskReadHandlers
from uniffy.domains.projects.tasks.reader import TaskReader
from uniffy.tests.integration.access.rpc_calls import call_rpc

pytestmark = pytest.mark.asyncio(loop_scope="session")

BY_NUMBER_DOWN = TaskSort(
    field=TaskFieldRef(ref=Oneof(field="pseudo", value=TaskPseudoField.NUMBER)),
    direction=SortDirection.DESC,
)


@pytest_asyncio.fixture(loop_scope="session")
async def seeded(session, env):
    """Seven tasks that tie on the manual order, the first with two subtasks."""
    project = Project(
        organization_id=env.org_id,
        owner_id=env.admin_id,
        access_mode=AccessMode.OPEN_TO_ORG,
        baseline_role=ContentRole.VIEWER,
        name=f"Paging {generate_id().hex[:10]}",
        slug=f"PG{generate_id().hex[:8].upper()}",
    )
    now = datetime.now(UTC)
    tasks = [
        Task(
            project_id=project.id,
            organization_id=env.org_id,
            owner_id=env.admin_id,
            title=f"Tied {number}",
            sort_order=0,
            number=number,
            created_at=now,
            updated_at=now,
        )
        for number in range(1, 8)
    ]
    tasks[1].parent_id = tasks[2].parent_id = tasks[0].id
    data = SimpleNamespace(project_id=project.id, ids=[task.id for task in tasks])
    session.add(project)
    await session.flush()
    session.add(tasks[0])
    await session.flush()
    # Insert against id order so heap order alone cannot produce the expected pages.
    session.add_all(reversed(tasks[1:]))
    await session.commit()
    try:
        yield data
    finally:
        await session.rollback()
        await session.execute(delete(Task).where(Task.project_id == data.project_id))
        await session.execute(delete(Project).where(Project.id == data.project_id))
        await session.commit()


async def _call(env, seeded, *, user_id=None, **fields):
    return await call_rpc(
        TaskReadHandlers().list_tasks,
        ListTasksRequest(
            organization_id=str(env.org_id), project_id=str(seeded.project_id), **fields
        ),
        user_id=user_id or env.member_id,
        organization_id=env.org_id,
    )


async def _walk(env, seeded, **fields) -> list:
    pages = [await _call(env, seeded, **fields)]
    while pages[-1].has_field("next_cursor"):
        pages.append(await _call(env, seeded, cursor=pages[-1].next_cursor, **fields))
    return pages


async def test_pages_partition_tasks_with_tied_sort_keys(env, seeded) -> None:
    pages = await _walk(env, seeded, limit=3)

    assert [len(page.tasks) for page in pages] == [3, 3, 1]
    assert [task.id for page in pages for task in page.tasks] == sorted(map(str, seeded.ids))


async def test_a_full_last_page_has_no_cursor(env, seeded) -> None:
    assert not (await _call(env, seeded, limit=7)).has_field("next_cursor")


async def test_a_task_added_before_the_cursor_shifts_no_page(session, env, seeded) -> None:
    first = await _call(env, seeded, limit=3)
    session.add(
        Task(
            project_id=seeded.project_id,
            organization_id=env.org_id,
            owner_id=env.admin_id,
            title="In front",
            sort_order=-1,
            number=8,
        )
    )
    await session.commit()

    second = await _call(env, seeded, limit=3, cursor=first.next_cursor)

    assert [task.id for task in second.tasks] == [str(task_id) for task_id in seeded.ids[3:6]]


async def test_only_the_first_page_counts_and_the_count_stops_at_its_cap(
    env, seeded, monkeypatch
) -> None:
    first, second, _ = await _walk(env, seeded, limit=3)
    assert (first.total_count, first.total_count_capped) == (7, False)
    assert not second.has_field("total_count") and not second.total_count_capped

    monkeypatch.setattr(reader_module, "COUNT_CAP", 7)
    exact = await _call(env, seeded, limit=1)
    assert (exact.total_count, exact.total_count_capped) == (7, False)
    monkeypatch.setattr(reader_module, "COUNT_CAP", 6)
    capped = await _call(env, seeded, limit=1)
    assert (capped.total_count, capped.total_count_capped) == (6, True)


async def test_the_page_size_is_capped(env, seeded, monkeypatch) -> None:
    monkeypatch.setattr(reader_module, "MAX_PAGE_SIZE", 2)
    assert len((await _call(env, seeded, limit=10_000)).tasks) == 2


async def test_subtasks_page_and_carry_their_role(env, seeded) -> None:
    parent = str(seeded.ids[0])
    pages = await _walk(env, seeded, parent_id=parent, limit=1)

    tasks = [task for page in pages for task in page.tasks]
    assert [task.id for task in tasks] == [str(task_id) for task_id in seeded.ids[1:3]]
    assert {task.user_role for task in tasks} == {content_role_to_proto(ContentRole.VIEWER)}
    top = (await _call(env, seeded, limit=1)).tasks[0]
    assert (top.id, top.subtask_total, top.subtask_completed) == (parent, 2, 0)


def _numbered_above(number: int) -> TaskFilterGroup:
    condition = TaskFilterCondition(
        field=BY_NUMBER_DOWN.field,
        operator=TaskFilterOperator.GREATER_THAN,
        value=TaskFilterValue(value=Oneof(field="number", value=number)),
    )
    return TaskFilterGroup(nodes=[TaskFilterNode(node=Oneof(field="condition", value=condition))])


async def test_a_cursor_resumes_only_the_request_it_came_from(session, env, seeded) -> None:
    cursor = (await _call(env, seeded, limit=2)).next_cursor
    assert len((await _call(env, seeded, cursor=cursor)).tasks) == 5

    for other in (
        {"sort": [BY_NUMBER_DOWN]},
        {"parent_id": str(seeded.ids[0])},
        {"include_deleted": True},
        {"filter": _numbered_above(0)},
        {"time_zone": "Asia/Tokyo"},
        {"user_id": env.admin_id},
    ):
        await _call(env, seeded, **other)
        with pytest.raises(ConnectError) as refused:
            await _call(env, seeded, cursor=cursor, **other)
        assert refused.value.code == Code.INVALID_ARGUMENT, other


def _edited(cursor: str, **changes) -> str:
    position = loads(base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4)))
    return base64.urlsafe_b64encode(dumps_bytes(position | changes)).decode().rstrip("=")


@pytest.mark.parametrize(
    "changes",
    [{"k": ["text"]}, {"k": [2**40]}, {"k": 5}, {"k": []}, {"o": [0]}, {"o": [0, 1, "id"]}],
)
async def test_an_edited_cursor_is_the_callers_error(env, seeded, changes) -> None:
    by_number = {"sort": [BY_NUMBER_DOWN], "limit": 2}
    cursor = (await _call(env, seeded, **by_number)).next_cursor

    for broken in (_edited(cursor, **changes), "not a cursor"):
        with pytest.raises(ConnectError) as refused:
            await _call(env, seeded, cursor=broken, **by_number)
        assert refused.value.code == Code.INVALID_ARGUMENT


async def test_one_request_passes_the_project_gate_once(session, env, seeded, monkeypatch) -> None:
    passed = []
    gate = ProjectOperations.get_by_id

    async def counted(self, *args):
        passed.append(args)
        return await gate(self, *args)

    monkeypatch.setattr(ProjectOperations, "get_by_id", counted)
    await _call(env, seeded)
    assert len(passed) == 1


async def test_numbered_pages_read_the_same_order(session, env, seeded) -> None:
    reader = TaskReader(session)
    listing = TaskListing(seeded.project_id, sort=[BY_NUMBER_DOWN])

    second = await reader.list_numbered(env.member_id, env.org_id, listing, page=2, page_size=3)

    assert [task.number for task in second.tasks] == [4, 3, 2]
    assert second.total_count == 7
