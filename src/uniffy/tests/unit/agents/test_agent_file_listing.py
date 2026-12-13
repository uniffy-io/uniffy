"""The files.list_files tool pages by cursor and tells the model how to continue."""

from unittest.mock import AsyncMock, MagicMock

import pytest

from uniffy.core.errors import ValidationError
from uniffy.core.models.files.file import File
from uniffy.core.realtime.buffer import UpdateBuffer
from uniffy.core.types import ParentSelection, generate_id
from uniffy.domains.agents.tools.builtin.files import _execute_list_files
from uniffy.domains.agents.tools.definitions import ToolContext
from uniffy.domains.files.listing import FileListPage
from uniffy.domains.files.operations import FileOperations


@pytest.fixture
def list_files(monkeypatch: pytest.MonkeyPatch) -> AsyncMock:
    listing = AsyncMock(return_value=FileListPage(files=[], next_cursor=None, total_count=0))
    monkeypatch.setattr(FileOperations, "list_files", listing)
    return listing


def _context() -> ToolContext:
    return ToolContext(
        session=MagicMock(),
        user_id=generate_id(),
        organization_id=generate_id(),
        buffer=UpdateBuffer(),
    )


def _file(name: str) -> File:
    return File(
        organization_id=generate_id(),
        owner_id=generate_id(),
        filename=name,
        original_filename=name,
        mime_type="text/plain",
        size_bytes=10,
        storage_key=f"key/{name}",
        storage_bucket="bucket",
    )


async def test_a_full_first_page_hands_the_model_the_next_cursor(list_files: AsyncMock) -> None:
    list_files.return_value = FileListPage(
        files=[_file("a.txt"), _file("b.txt")], next_cursor="next-token", total_count=7
    )

    result = await _execute_list_files(_context(), {"limit": 2})

    assert result.success
    assert result.data.splitlines()[0] == "Found 7 files in every folder (showing 2):"
    assert 'cursor="next-token"' in result.data
    call = list_files.await_args
    assert call.args[2].folder_id == ParentSelection.ALL
    assert call.kwargs == {"cursor": None, "page_size": 2}


async def test_a_cursor_reaches_the_listing_and_the_last_page_stops_hinting(
    list_files: AsyncMock,
) -> None:
    list_files.return_value = FileListPage(
        files=[_file("c.txt")], next_cursor=None, total_count=None
    )

    result = await _execute_list_files(_context(), {"cursor": "  next-token  "})

    assert result.success
    assert result.data.splitlines()[0] == "Next 1 files in every folder:"
    assert "cursor=" not in result.data
    assert list_files.await_args.kwargs["cursor"] == "next-token"


async def test_an_empty_page_after_a_cursor_says_there_is_no_more(list_files: AsyncMock) -> None:
    result = await _execute_list_files(_context(), {"cursor": "next-token", "folder_id": "root"})

    assert result.success
    assert result.data.startswith("No more files in the top level.")
    assert list_files.await_args.args[2].folder_id is None


async def test_a_cursor_from_another_listing_is_a_tool_error(list_files: AsyncMock) -> None:
    list_files.side_effect = ValidationError(
        "cursor", "Pagination cursor belongs to a different query"
    )

    result = await _execute_list_files(_context(), {"cursor": "stale-token"})

    assert not result.success
    assert result.error is not None
    assert "without a cursor" in result.error
