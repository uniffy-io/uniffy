"""Following ``next_cursor`` visits every file exactly once, in the order a plain ORDER BY gives."""

from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import insert, select, update
from sqlalchemy.exc import IntegrityError

from uniffy.core.models.files.file import File
from uniffy.core.types import AccessMode, ParentSelection, SortOrder, generate_id
from uniffy.domains.files.listing import (
    FileFilters,
    FileListQuery,
    FileSortField,
    FileViewScope,
    keyset_order,
    sort_key,
)
from uniffy.domains.files.operations import FileOperations
from uniffy.tests.integration.internal.database.files.conftest import (
    file_row,
    insert_files,
    list_all,
    walked_ids,
)

pytestmark = pytest.mark.asyncio(loop_scope="session")

ROWS = 2_000
PAGE_SIZE = 97
BASE = datetime(2026, 12, 1, 8, tzinfo=UTC)
# Few distinct values per key, so most of every page ties on the sort value and only
# the id keeps the walk from repeating or skipping rows. Names collide case-insensitively.
NAMES = (
    "Alpha.txt",
    "alpha.txt",
    "ALPHA.txt",
    "beta.pdf",
    "Beta.pdf",
    "Ärger.doc",
    "ärger.doc",
    "zeta 10.txt",
    "zeta 9.txt",
    "_under.md",
)
SIZES = (0, 1, 1024, 1024, 5_000_000_000, 7, 7)


async def _seed(session, world) -> None:
    rows = [
        {
            "id": generate_id(),
            "organization_id": world.org_id,
            "owner_id": world.owner_id,
            "access_mode": AccessMode.OWNER_ONLY,
            "filename": NAMES[index % len(NAMES)],
            "original_filename": NAMES[index % len(NAMES)],
            "mime_type": "text/plain",
            "size_bytes": SIZES[index % len(SIZES)],
            "storage_key": f"itfl/{index}",
            "storage_bucket": "itfl",
            "created_at": BASE + timedelta(seconds=index % 13, microseconds=(index % 3) * 123_457),
            "updated_at": BASE + timedelta(minutes=index % 5),
        }
        for index in range(ROWS)
    ]
    # Shuffle insert order against id order so heap order alone cannot pass.
    await session.execute(insert(File), rows[::2] + rows[1::2])
    await session.commit()


@pytest.mark.parametrize("sort_order", list(SortOrder))
@pytest.mark.parametrize("sort_field", list(FileSortField))
async def test_cursor_walk_matches_a_plain_order_by(
    session, world, sort_field: FileSortField, sort_order: SortOrder
) -> None:
    await _seed(session, world)
    listing = FileListQuery(sort_field=sort_field, sort_order=sort_order)
    key = sort_key(sort_field)
    baseline = list(
        (
            await session.execute(
                select(File.id)
                .where(File.organization_id == world.org_id)
                .order_by(*keyset_order(key, sort_order))
            )
        ).scalars()
    )

    pages = await list_all(session, world.owner_id, world.org_id, listing, PAGE_SIZE)

    walked = [file.id for page in pages for file in page.files]
    assert walked == baseline
    assert len(baseline) == ROWS
    assert len(pages) == -(-ROWS // PAGE_SIZE)
    assert pages[0].total_count == ROWS
    assert all(page.total_count is None for page in pages[1:])
    assert pages[-1].next_cursor is None


async def test_an_empty_listing_is_one_page_with_nothing_more(session, world) -> None:
    nothing_yet = await list_all(session, world.owner_id, world.org_id, FileListQuery(), 5)
    await insert_files(session, [file_row(world.org_id, world.owner_id, filename="kept.txt")])

    nothing_matches = [
        await list_all(session, world.owner_id, world.org_id, listing, 5)
        for listing in (
            FileListQuery(folder_id=ParentSelection.ALL, view_scope=FileViewScope.SHARED),
            FileListQuery(filters=FileFilters(extensions=("nothing",))),
        )
    ]

    for pages in (nothing_yet, *nothing_matches):
        assert len(pages) == 1
        assert pages[0].files == []
        assert pages[0].total_count == 0
        assert pages[0].next_cursor is None


@pytest.mark.parametrize("full_pages", [1, 3])
async def test_a_last_page_of_exactly_page_size_ends_the_walk(session, world, full_pages) -> None:
    page_size = 4
    ids = await insert_files(
        session,
        [
            file_row(world.org_id, world.owner_id, size_bytes=index)
            for index in range(page_size * full_pages)
        ],
    )

    pages = await list_all(
        session,
        world.owner_id,
        world.org_id,
        FileListQuery(sort_field=FileSortField.SIZE),
        page_size,
    )

    # No trailing empty page: the walk stops on the page that filled up last.
    assert [len(page.files) for page in pages] == [page_size] * full_pages
    assert pages[-1].next_cursor is None
    assert all(page.next_cursor is not None for page in pages[:-1])
    assert sorted(walked_ids(pages)) == sorted(ids)


@pytest.mark.parametrize("sort_order", list(SortOrder))
@pytest.mark.parametrize("sort_field", list(FileSortField))
async def test_a_run_of_equal_sort_values_crosses_page_boundaries_in_id_order(
    session, world, sort_field: FileSortField, sort_order: SortOrder
) -> None:
    # Every key ties (names only differ in case), so each boundary falls inside the run.
    ids = await insert_files(
        session,
        [
            file_row(
                world.org_id,
                world.owner_id,
                filename="Same.txt" if index % 2 else "same.TXT",
                size_bytes=7,
            )
            for index in range(11)
        ],
    )

    pages = await list_all(
        session,
        world.owner_id,
        world.org_id,
        FileListQuery(sort_field=sort_field, sort_order=sort_order),
        3,
    )

    assert walked_ids(pages) == sorted(ids, reverse=sort_order == SortOrder.DESCENDING)
    assert [len(page.files) for page in pages] == [3, 3, 3, 2]


# Names that sort the same under any collation once lowercased; sizes past int32.
ORACLE_ROWS = (
    ("alpha.txt", 10, 3, 0),
    ("Bravo.txt", 2, 1, 4),
    ("charlie.txt", 3_000_000_000, 5, 2),
    ("ALPHA.txt", 2, 1, 4),
    ("delta.txt", 100, 0, 1),
    ("Echo.txt", 9, 2, 3),
)


@pytest.mark.parametrize("sort_order", list(SortOrder))
@pytest.mark.parametrize("sort_field", list(FileSortField))
async def test_each_sort_field_orders_by_the_value_a_person_expects(
    session, world, sort_field: FileSortField, sort_order: SortOrder
) -> None:
    rows = [
        file_row(
            world.org_id,
            world.owner_id,
            filename=name,
            size_bytes=size,
            created_at=BASE + timedelta(days=created_day),
            updated_at=BASE + timedelta(hours=updated_hour),
        )
        for name, size, created_day, updated_hour in ORACLE_ROWS
    ]
    await insert_files(session, rows)
    value = {
        FileSortField.FILENAME: lambda row: row["filename"].lower(),
        FileSortField.SIZE: lambda row: row["size_bytes"],
        FileSortField.CREATED_AT: lambda row: row["created_at"],
        FileSortField.UPDATED_AT: lambda row: row["updated_at"],
    }[sort_field]
    expected = [
        row["id"]
        for row in sorted(
            rows,
            key=lambda row: (value(row), row["id"]),
            reverse=sort_order == SortOrder.DESCENDING,
        )
    ]

    pages = await list_all(
        session,
        world.owner_id,
        world.org_id,
        FileListQuery(sort_field=sort_field, sort_order=sort_order),
        2,
    )

    assert walked_ids(pages) == expected


async def test_a_cursor_resumes_past_its_row_after_the_listing_changes(session, world) -> None:
    rows = [file_row(world.org_id, world.owner_id, size_bytes=size) for size in range(1, 10)]
    await insert_files(session, rows)
    by_size = {row["size_bytes"]: row["id"] for row in rows}
    listing = FileListQuery(sort_field=FileSortField.SIZE)
    operations = FileOperations(session)
    first = await operations.list_files(world.owner_id, world.org_id, listing, page_size=3)
    assert [file.size_bytes for file in first.files] == [9, 8, 7]

    # The row the cursor names leaves the listing, one file lands before it and one after it.
    await session.execute(update(File).where(File.id == by_size[7]).values(is_deleted=True))
    await insert_files(
        session,
        [
            file_row(world.org_id, world.owner_id, size_bytes=50),
            file_row(world.org_id, world.owner_id, size_bytes=0),
        ],
    )

    sizes, cursor = [], first.next_cursor
    while cursor is not None:
        page = await operations.list_files(
            world.owner_id, world.org_id, listing, cursor=cursor, page_size=3
        )
        sizes.extend(file.size_bytes for file in page.files)
        cursor = page.next_cursor

    assert sizes == [6, 5, 4, 3, 2, 1, 0]


@pytest.mark.parametrize("sort_order", list(SortOrder))
async def test_files_without_an_update_time_are_listed_once(
    session, world, sort_order: SortOrder
) -> None:
    # A bulk insert skips the model's Python-side default; the column default stamps the row.
    ids = await insert_files(
        session,
        [
            file_row(
                world.org_id,
                world.owner_id,
                updated_at=None if index % 2 else BASE + timedelta(minutes=index),
            )
            for index in range(9)
        ],
    )

    pages = await list_all(
        session, world.owner_id, world.org_id, FileListQuery(sort_order=sort_order), 2
    )

    walked = walked_ids(pages)
    assert sorted(walked) == sorted(ids)
    assert pages[0].total_count == len(ids)


async def test_the_schema_refuses_a_file_without_an_update_time(session, world) -> None:
    # Listings sort and page on updated_at, so a row must never hold NULL there.
    row = file_row(world.org_id, world.owner_id, updated_at=None)

    with pytest.raises(IntegrityError):
        await session.execute(insert(File.__table__), [row])
    await session.rollback()
