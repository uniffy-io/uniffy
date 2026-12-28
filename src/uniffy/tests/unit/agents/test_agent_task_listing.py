from unittest.mock import AsyncMock, MagicMock

import pytest
from uniffy_proto.projects.v1.projects_pb import (
    FilterLogic,
    SortDirection,
    TaskFilterOperator,
    TaskPseudoField,
)

from uniffy.core.realtime.buffer import UpdateBuffer
from uniffy.core.types import generate_id
from uniffy.domains.agents.tools.builtin.projects import _execute_list_tasks, _execute_read_task
from uniffy.domains.agents.tools.definitions import ToolContext
from uniffy.domains.projects.operations import TaskReader
from uniffy.domains.projects.tasks.listing import TaskListing, TaskPage

TOP_LEVEL = {
    "logic": "FILTER_LOGIC_AND",
    "nodes": [
        {
            "condition": {
                "field": {"pseudo": "TASK_PSEUDO_FIELD_DEPTH"},
                "operator": "TASK_FILTER_OPERATOR_IS",
                "value": {"number": 0},
            }
        }
    ],
}
BY_DUE = [{"field": {"field_id": "field_due_date"}, "direction": "SORT_DIRECTION_DESC"}]


@pytest.fixture
def reader(monkeypatch: pytest.MonkeyPatch) -> MagicMock:
    list_numbered = AsyncMock(return_value=TaskPage(tasks=[], total_count=0))
    monkeypatch.setattr(TaskReader, "list_numbered", list_numbered)
    return MagicMock(list_numbered=list_numbered)


def _listing(reader: MagicMock) -> TaskListing:
    return reader.list_numbered.await_args.args[2]


def _context() -> ToolContext:
    return ToolContext(
        session=MagicMock(),
        user_id=generate_id(),
        organization_id=generate_id(),
        buffer=UpdateBuffer(),
        user_timezone="Europe/Sofia",
    )


async def test_a_filter_tree_and_sort_reach_the_reader(reader: MagicMock) -> None:
    result = await _execute_list_tasks(
        _context(), {"project_id": str(generate_id()), "filter": TOP_LEVEL, "sort": BY_DUE}
    )

    assert result.success
    listing = _listing(reader)
    condition = listing.task_filter.nodes[0].node.value
    assert listing.task_filter.logic == FilterLogic.AND
    assert condition.field.ref.value == TaskPseudoField.DEPTH
    assert condition.operator == TaskFilterOperator.IS
    assert listing.sort[0].direction == SortDirection.DESC
    assert listing.time_zone == "Europe/Sofia"
    assert listing.view is None


async def test_a_view_leaves_unset_what_the_call_leaves_out(reader: MagicMock) -> None:
    await _execute_list_tasks(
        _context(), {"project_id": str(generate_id()), "view": "Board", "sort": BY_DUE}
    )

    listing = _listing(reader)
    assert listing.view == "Board"
    assert listing.task_filter is None
    assert listing.sort[0].direction == SortDirection.DESC


def _task() -> MagicMock:
    task = MagicMock(title="T", assignee_ids=[], blocked_by_task_ids=[], is_milestone=False)
    task.configure_mock(due_date=None, start_date=None, parent_id=None, sprint_id=None)
    return task


async def test_a_full_page_says_how_many_more_there_are(reader: MagicMock) -> None:
    reader.list_numbered.return_value = TaskPage(tasks=[_task(), _task()], total_count=5)

    result = await _execute_list_tasks(
        _context(), {"project_id": str(generate_id()), "limit": 2, "page": 2}
    )

    assert result.data.splitlines()[0] == "Found 5 tasks (showing 3-4):"
    assert result.data.splitlines()[-1].startswith("1 more not shown. Ask for page 3")
    assert reader.list_numbered.await_args.kwargs["page_size"] == 2


async def test_a_capped_count_never_reads_as_the_exact_number(reader: MagicMock) -> None:
    reader.list_numbered.return_value = TaskPage(
        tasks=[_task(), _task()], total_count=4, total_count_capped=True
    )

    result = await _execute_list_tasks(
        _context(), {"project_id": str(generate_id()), "limit": 2, "page": 2}
    )

    assert result.data.splitlines()[0] == "Found more than 4 tasks (showing 3-4):"
    assert result.data.splitlines()[-1].startswith("More not shown. Ask for page 3")


async def test_a_malformed_filter_is_reported_to_the_model(reader: MagicMock) -> None:
    result = await _execute_list_tasks(
        _context(),
        {"project_id": str(generate_id()), "filter": {"logic": "SOMETIMES", "nodes": []}},
    )

    assert not result.success
    assert "Invalid filter or sort" in (result.error or "")
    reader.list_numbered.assert_not_awaited()


async def test_read_task_returns_exact_description_for_later_merge(monkeypatch):
    ctx = _context()
    task = MagicMock(description=" original \n", title="Task", id=generate_id())
    reader = AsyncMock(return_value=task)
    monkeypatch.setattr(TaskReader, "get_by_id", reader)
    result = await _execute_read_task(ctx, {"task_id": str(task.id)})
    assert result.success
    assert result.data.endswith("Description:  original \n")
    reader.assert_awaited_once_with(ctx.user_id, ctx.organization_id, task.id)
