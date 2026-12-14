"""A cursor is a position in one listing shape, never a grant: misuse is refused or shows nothing."""

from dataclasses import replace

import pytest

from uniffy.core.errors import ValidationError
from uniffy.core.pagination import encode_keyset_cursor
from uniffy.core.types import AccessMode, ContentRole, ParentSelection, SortOrder
from uniffy.domains.files.listing import FileFilters, FileListQuery, FileSortField, FileViewScope
from uniffy.domains.files.operations import FileOperations
from uniffy.tests.integration.internal.database.files.conftest import grant, make_file

pytestmark = pytest.mark.asyncio(loop_scope="session")

BY_SIZE = FileListQuery(folder_id=ParentSelection.ALL, sort_field=FileSortField.SIZE)


async def _seed(session, world) -> dict:
    """Distinct sizes give every file its own position in a size-ordered listing."""

    def at(size, owner_id, mode, organization_id=None):
        baseline = ContentRole.VIEWER if mode == AccessMode.OPEN_TO_ORG else None
        return make_file(
            organization_id or world.org_id,
            owner_id,
            access_mode=mode,
            baseline_role=baseline,
            size_bytes=size,
        )

    files = {
        "own_private": at(90, world.owner_id, AccessMode.OWNER_ONLY),
        "own_open": at(80, world.owner_id, AccessMode.OPEN_TO_ORG),
        "own_shared": at(70, world.owner_id, AccessMode.EXPLICIT_MEMBERS),
        "own_hidden": at(60, world.owner_id, AccessMode.OWNER_ONLY),
        "peer_own": at(50, world.peer_id, AccessMode.OWNER_ONLY),
        "own_open_small": at(40, world.owner_id, AccessMode.OPEN_TO_ORG),
        "own_hidden_small": at(30, world.owner_id, AccessMode.OWNER_ONLY),
        "elsewhere_big": at(85, world.outsider_id, AccessMode.OPEN_TO_ORG, world.other_org_id),
        "elsewhere_small": at(20, world.outsider_id, AccessMode.OPEN_TO_ORG, world.other_org_id),
    }
    session.add_all(files.values())
    await session.flush()
    session.add(
        grant(
            world.org_id,
            files["own_shared"].id,
            world.peer_id,
            ContentRole.VIEWER,
            added_by=world.owner_id,
        )
    )
    await session.commit()
    return files


async def _sizes_from(session, viewer_id, organization_id, cursor, listing=BY_SIZE) -> list[int]:
    operations = FileOperations(session)
    sizes = []
    while cursor is not None:
        page = await operations.list_files(
            viewer_id, organization_id, listing, cursor=cursor, page_size=2
        )
        sizes.extend(file.size_bytes for file in page.files)
        cursor = page.next_cursor
    return sizes


async def _owner_cursor(session, world) -> str:
    first = await FileOperations(session).list_files(
        world.owner_id, world.org_id, BY_SIZE, page_size=2
    )
    assert [file.size_bytes for file in first.files] == [90, 80]
    assert first.next_cursor is not None
    return first.next_cursor


@pytest.mark.parametrize(
    "other",
    [
        replace(BY_SIZE, sort_field=FileSortField.FILENAME),
        replace(BY_SIZE, sort_field=FileSortField.UPDATED_AT),
        replace(BY_SIZE, sort_order=SortOrder.ASCENDING),
        replace(BY_SIZE, folder_id=None),
        replace(BY_SIZE, view_scope=FileViewScope.PERSONAL),
        replace(BY_SIZE, include_deleted=True),
        replace(BY_SIZE, filters=FileFilters(extensions=("txt",))),
        replace(BY_SIZE, filters=FileFilters(access_mode=AccessMode.OPEN_TO_ORG)),
    ],
    ids=[
        "name-sort",
        "time-sort",
        "ascending",
        "root-folder",
        "personal-scope",
        "with-deleted",
        "extension-filter",
        "access-mode-filter",
    ],
)
async def test_a_cursor_from_another_listing_shape_is_refused(
    session, world, other: FileListQuery
) -> None:
    await _seed(session, world)
    cursor = await _owner_cursor(session, world)

    with pytest.raises(ValidationError):
        await FileOperations(session).list_files(world.owner_id, world.org_id, other, cursor=cursor)


async def test_another_members_cursor_shows_only_what_the_caller_may_open(session, world) -> None:
    await _seed(session, world)
    cursor = await _owner_cursor(session, world)

    sizes = await _sizes_from(session, world.peer_id, world.org_id, cursor)

    # Past size 80 the peer may open the shared, own and org-wide files, nothing hidden.
    assert sizes == [70, 50, 40]


async def test_a_cursor_from_another_organization_reads_only_the_callers_own(session, world) -> None:
    await _seed(session, world)
    cursor = await _owner_cursor(session, world)

    sizes = await _sizes_from(session, world.outsider_id, world.other_org_id, cursor)

    assert sizes == [20]


async def test_a_forged_cursor_at_a_hidden_file_reveals_nothing(session, world) -> None:
    files = await _seed(session, world)
    hidden = files["own_hidden"]
    forged = encode_keyset_cursor(hidden.size_bytes, hidden.id, BY_SIZE.fingerprint())

    sizes = await _sizes_from(session, world.peer_id, world.org_id, forged)

    assert sizes == [50, 40]


async def test_a_deactivated_member_resuming_a_cursor_gets_nothing(session, world) -> None:
    await _seed(session, world)
    cursor = await _owner_cursor(session, world)

    assert await _sizes_from(session, world.ghost_id, world.org_id, cursor) == []
