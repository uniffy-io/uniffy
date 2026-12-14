"""Per-day file activity and the capped first-page count, on the live PostgreSQL."""

from datetime import UTC, datetime, timedelta

import pytest

from uniffy.core.errors import ValidationError
from uniffy.core.types import AccessMode, ContentRole, ParentSelection
from uniffy.domains.files import queries
from uniffy.domains.files.listing import FileListQuery
from uniffy.domains.files.operations import FileOperations
from uniffy.tests.integration.internal.database.files.conftest import file_row, insert_files

pytestmark = pytest.mark.asyncio(loop_scope="session")

DAY_ONE = datetime(2026, 11, 2, tzinfo=UTC)


def _days(count: int) -> list[datetime]:
    return [DAY_ONE + timedelta(days=index) for index in range(count)]


def _at(day: int, hour: int) -> datetime:
    return DAY_ONE + timedelta(days=day, hours=hour)


async def test_each_day_counts_the_live_files_the_caller_can_see(session, world) -> None:
    await insert_files(
        session,
        [
            file_row(world.org_id, world.owner_id, updated_at=_at(0, 1)),
            file_row(world.org_id, world.owner_id, updated_at=_at(0, 23)),
            file_row(world.org_id, world.owner_id, updated_at=_at(2, 12)),
            file_row(
                world.org_id,
                world.peer_id,
                updated_at=_at(2, 13),
                access_mode=AccessMode.OPEN_TO_ORG,
                baseline_role=ContentRole.VIEWER,
            ),
            # Another member's private file, a deleted file, one outside the days, another org.
            file_row(world.org_id, world.peer_id, updated_at=_at(1, 9)),
            file_row(world.org_id, world.owner_id, updated_at=_at(1, 9), is_deleted=True),
            file_row(world.org_id, world.owner_id, updated_at=_at(3, 0)),
            file_row(world.org_id, world.owner_id, updated_at=_at(-1, 23)),
            file_row(world.other_org_id, world.outsider_id, updated_at=_at(0, 5)),
        ],
    )
    operations = FileOperations(session)

    assert await operations.count_updates_by_day(world.owner_id, world.org_id, _days(3)) == [
        2,
        0,
        2,
    ]
    assert await operations.count_updates_by_day(world.peer_id, world.org_id, _days(3)) == [
        0,
        1,
        1,
    ]
    assert await operations.count_updates_by_day(world.ghost_id, world.org_id, _days(3)) == [
        0,
        0,
        0,
    ]


async def test_a_local_day_of_twenty_three_hours_keeps_its_own_length(session, world) -> None:
    short_day = [DAY_ONE, DAY_ONE + timedelta(hours=23), DAY_ONE + timedelta(hours=47)]
    await insert_files(
        session,
        [
            file_row(world.org_id, world.owner_id, updated_at=DAY_ONE + timedelta(hours=22)),
            file_row(
                world.org_id, world.owner_id, updated_at=DAY_ONE + timedelta(hours=23, minutes=30)
            ),
        ],
    )

    counts = await FileOperations(session).count_updates_by_day(
        world.owner_id, world.org_id, short_day
    )

    assert counts == [1, 1, 0]


@pytest.mark.parametrize(
    "day_starts",
    [
        [],
        _days(32),
        list(reversed(_days(2))),
        [DAY_ONE, DAY_ONE],
        [DAY_ONE, DAY_ONE + timedelta(days=5)],
    ],
)
async def test_day_starts_outside_one_run_of_days_are_refused(session, world, day_starts) -> None:
    with pytest.raises(ValidationError):
        await FileOperations(session).count_updates_by_day(world.owner_id, world.org_id, day_starts)


async def test_the_first_page_count_stops_at_the_cap(session, world, monkeypatch) -> None:
    monkeypatch.setattr(queries, "TOTAL_COUNT_CAP", 3)
    await insert_files(session, [file_row(world.org_id, world.owner_id) for _ in range(3)])
    operations = FileOperations(session)
    every_folder = FileListQuery(folder_id=ParentSelection.ALL)

    at_cap = await operations.list_files(world.owner_id, world.org_id, every_folder, page_size=1)
    assert (at_cap.total_count, at_cap.total_count_capped) == (3, False)

    await insert_files(session, [file_row(world.org_id, world.owner_id)])
    past_cap = await operations.list_files(world.owner_id, world.org_id, every_folder, page_size=1)
    assert (past_cap.total_count, past_cap.total_count_capped) == (3, True)
    assert len(past_cap.files) == 1

    uncounted = await operations.list_files(
        world.owner_id, world.org_id, every_folder, page_size=1, count_total=False
    )
    assert (uncounted.total_count, uncounted.total_count_capped) == (None, False)
    assert uncounted.next_cursor is not None
