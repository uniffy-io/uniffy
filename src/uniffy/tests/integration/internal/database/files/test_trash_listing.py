"""The trash lists one level at a time, folders before files, on the live PostgreSQL."""

import re
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

import pytest
import pytest_asyncio
from sqlalchemy import event

from uniffy.core.errors import NotFoundError, ValidationError
from uniffy.core.models.files.folder import Folder
from uniffy.core.types import AccessMode, ContentRole
from uniffy.domains.files.operations import FileOperations
from uniffy.domains.files.trash_listing import TrashPage
from uniffy.tests.integration.internal.database.files.conftest import grant, make_file

pytestmark = pytest.mark.asyncio(loop_scope="session")

DELETED = datetime(2026, 12, 1, tzinfo=UTC)
_PAGE_READ = re.compile(r"\bFROM (files_files|files_folders)\b.*\bORDER BY\b", re.DOTALL)


def _ago(minutes: int) -> datetime:
    return DELETED - timedelta(minutes=minutes)


def _trashed_folder(
    world, name: str, minutes: int, parent: Folder | None = None, **fields
) -> Folder:
    return Folder(
        organization_id=world.org_id,
        owner_id=fields.pop("owner_id", world.owner_id),
        name=name,
        parent_id=parent.id if parent else None,
        is_deleted=True,
        deleted_at=_ago(minutes),
        **fields,
    )


def _trashed_file(world, name: str, minutes: int, folder: Folder | None = None, **fields):
    return make_file(
        world.org_id,
        fields.pop("owner_id", world.owner_id),
        name,
        folder_id=folder.id if folder else None,
        is_deleted=True,
        deleted_at=_ago(minutes),
        **fields,
    )


async def _walk(
    session, user_id: UUID, org_id: UUID, folder_id=None, page_size=200
) -> list[TrashPage]:
    operations = FileOperations(session)
    pages = [
        await operations.list_trash_page(user_id, org_id, folder_id=folder_id, page_size=page_size)
    ]
    while pages[-1].next_cursor is not None:
        pages.append(
            await operations.list_trash_page(
                user_id,
                org_id,
                folder_id=folder_id,
                cursor=pages[-1].next_cursor,
                page_size=page_size,
            )
        )
    return pages


def _names(pages: list[TrashPage]) -> list[str]:
    return [
        *(folder.name for page in pages for folder in page.folders),
        *(file.filename for page in pages for file in page.files),
    ]


@pytest_asyncio.fixture(loop_scope="session")
async def trash(session, world) -> dict[str, Folder]:
    """Two folders deleted on their own, one inside the other's subtree, and loose files."""
    projects = _trashed_folder(world, "Projects", 10)
    session.add(projects)
    await session.flush()
    drafts = _trashed_folder(world, "Drafts", 10, parent=projects)
    old = _trashed_folder(world, "Old", 50)
    live_parent = Folder(organization_id=world.org_id, owner_id=world.owner_id, name="Live")
    session.add_all([drafts, old, live_parent])
    await session.flush()
    session.add_all([
        _trashed_file(world, "plan.txt", 10, projects),
        _trashed_file(world, "draft.txt", 10, drafts, size_bytes=7),
        _trashed_file(world, "loose.txt", 5),
        _trashed_file(world, "from-live.txt", 30, live_parent),
        _trashed_file(world, "older.txt", 60),
        # Not the caller's trash: another member's file, a live file.
        _trashed_file(world, "theirs.txt", 1, owner_id=world.peer_id),
        make_file(world.org_id, world.owner_id, "live.txt"),
    ])
    await session.commit()
    return {"projects": projects, "drafts": drafts, "old": old}


async def test_the_top_level_holds_what_was_deleted_on_its_own(session, world, trash) -> None:
    pages = await _walk(session, world.owner_id, world.org_id)

    assert _names(pages) == ["Projects", "Old", "loose.txt", "from-live.txt", "older.txt"]
    summary = pages[0].summaries[trash["projects"].id]
    assert (summary.item_count, summary.size_bytes) == (2, 1)
    assert pages[0].path == []


async def test_opening_a_trashed_folder_lists_its_trashed_children_with_the_path(
    session, world, trash
) -> None:
    inside = await _walk(session, world.owner_id, world.org_id, folder_id=trash["projects"].id)
    nested = await _walk(session, world.owner_id, world.org_id, folder_id=trash["drafts"].id)

    assert _names(inside) == ["Drafts", "plan.txt"]
    assert [folder.name for folder in inside[0].path] == ["Projects"]
    assert _names(nested) == ["draft.txt"]
    assert [folder.name for folder in nested[0].path] == ["Projects", "Drafts"]


@pytest.mark.parametrize("page_size", [1, 2, 3])
async def test_small_pages_walk_folders_then_files_without_gaps_or_repeats(
    session, world, trash, page_size: int
) -> None:
    pages = await _walk(session, world.owner_id, world.org_id, page_size=page_size)

    assert _names(pages) == ["Projects", "Old", "loose.txt", "from-live.txt", "older.txt"]
    assert all(len(page.folders) + len(page.files) <= page_size for page in pages)
    assert pages[-1].next_cursor is None


async def test_another_members_trash_and_folders_stay_out_of_reach(session, world, trash) -> None:
    assert _names(await _walk(session, world.peer_id, world.org_id)) == ["theirs.txt"]
    with pytest.raises(NotFoundError):
        await FileOperations(session).list_trash_page(
            world.peer_id, world.org_id, folder_id=trash["projects"].id
        )
    assert _names(await _walk(session, world.ghost_id, world.org_id)) == []


async def test_a_blocked_grant_hides_an_owned_trashed_file(session, world, trash) -> None:
    blocked = _trashed_file(
        world,
        "blocked.txt",
        2,
        access_mode=AccessMode.OPEN_TO_ORG,
        baseline_role=ContentRole.VIEWER,
    )
    session.add(blocked)
    await session.flush()
    session.add(
        grant(world.org_id, blocked.id, world.owner_id, ContentRole.BLOCKED, added_by=world.admin_id)
    )
    await session.commit()

    assert "blocked.txt" not in _names(await _walk(session, world.owner_id, world.org_id))


async def test_a_cursor_resumes_only_its_own_level(session, world, trash) -> None:
    operations = FileOperations(session)
    first = await operations.list_trash_page(world.owner_id, world.org_id, page_size=1)

    with pytest.raises(ValidationError):
        await operations.list_trash_page(
            world.owner_id,
            world.org_id,
            folder_id=trash["projects"].id,
            cursor=first.next_cursor,
        )


async def test_the_trash_pages_read_their_partial_indexes_in_order(session, world, trash) -> None:
    connection = await session.connection()
    page_reads: list[tuple[str, Any]] = []

    def record(_conn, _cursor, statement, parameters, _context, _executemany) -> None:
        if _PAGE_READ.search(statement):
            page_reads.append((statement, parameters))

    event.listen(connection.sync_connection, "before_cursor_execute", record)
    try:
        await FileOperations(session).list_trash_page(world.owner_id, world.org_id)
    finally:
        event.remove(connection.sync_connection, "before_cursor_execute", record)

    # Tables this small are read whole and sorted for free. With those plans off, only a trash
    # index the predicates match can give the page order; `is_deleted IS true` matches none.
    for setting in ("enable_seqscan", "enable_bitmapscan", "enable_sort"):
        await connection.exec_driver_sql(f"SET LOCAL {setting} = off")
    plans = []
    for statement, parameters in page_reads:
        result = await connection.exec_driver_sql(f"EXPLAIN {statement}", parameters)
        plans.append("\n".join(row[0] for row in result))

    folders_plan, files_plan = plans
    assert "ix_files_folders_trash" in folders_plan
    assert "ix_files_files_trash" in files_plan
    assert all("Sort" not in plan for plan in plans)
