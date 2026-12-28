"""Task read-path dependency tests."""

from unittest.mock import AsyncMock, MagicMock

import pytest
from sqlalchemy.dialects import postgresql

from uniffy.core.auth.permissions.checker import PermissionChecker
from uniffy.core.types import ContentRole, generate_id
from uniffy.domains.projects.projects import ProjectOperations
from uniffy.domains.projects.tasks.listing import TaskListing
from uniffy.domains.projects.tasks.reader import TaskReader


@pytest.fixture
def session(monkeypatch: pytest.MonkeyPatch) -> MagicMock:
    rows = MagicMock()
    rows.all.return_value = []
    session = MagicMock()
    session.scalar = AsyncMock(return_value=0)
    session.execute = AsyncMock(return_value=rows)
    monkeypatch.setattr(ProjectOperations, "get_by_id", AsyncMock(return_value=MagicMock()))
    monkeypatch.setattr(
        PermissionChecker, "effective_role", AsyncMock(return_value=ContentRole.VIEWER)
    )
    return session


async def test_a_listing_needs_no_search_writer_and_passes_one_gate(session: MagicMock) -> None:
    page = await TaskReader(session).list_page(
        generate_id(), generate_id(), TaskListing(generate_id())
    )

    assert page.tasks == []
    assert page.total_count == 0
    assert page.user_role is ContentRole.VIEWER
    ProjectOperations.get_by_id.assert_awaited_once()


async def test_the_manual_order_ends_on_the_id(session: MagicMock) -> None:
    await TaskReader(session).list_page(
        generate_id(), generate_id(), TaskListing(generate_id()), limit=3
    )

    page_query = session.execute.await_args_list[0].args[0]
    sql = str(page_query.compile(dialect=postgresql.dialect()))
    order_by = sql.split("ORDER BY", 1)[1].split("LIMIT", 1)[0].split()
    assert [word for word in order_by if word.startswith("projects_tasks.")] == [
        "projects_tasks.sort_order",
        "projects_tasks.number",
        "projects_tasks.id",
    ]
