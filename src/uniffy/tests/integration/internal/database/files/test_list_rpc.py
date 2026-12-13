"""ListFiles on the wire: paging fields, refusals, and scopes judged on the mode clients receive."""

import base64
from unittest.mock import AsyncMock, MagicMock

import pytest
from connectrpc.code import Code
from connectrpc.errors import ConnectError, ErrorDetail
from protobuf.wkt import Timestamp
from uniffy_proto.common.v1.common_pb import AccessMode as ProtoAccessMode
from uniffy_proto.files.v1.files_pb import (
    FileSortField as ProtoFileSortField,
)
from uniffy_proto.files.v1.files_pb import (
    FileViewScope as ProtoFileViewScope,
)
from uniffy_proto.files.v1.files_pb import (
    FilterCriteria,
    ListFilesRequest,
    ListFilesResponse,
)

from uniffy.core.json_codec import dumps_bytes
from uniffy.core.models.permissions.org_permission_defaults import OrganizationPermissionDefaults
from uniffy.core.realtime.buffer import UpdateBuffer
from uniffy.core.search import SearchIndexer
from uniffy.core.storage import ObjectStorage
from uniffy.core.types import AccessMode, ContentRole, ContentType, ParentSelection, generate_id
from uniffy.domains.files.converters import file_sort_field_from_proto
from uniffy.domains.files.listing import (
    DEFAULT_PAGE_SIZE,
    MAX_FILTER_TAGS,
    MAX_PAGE_SIZE,
    FileListQuery,
)
from uniffy.domains.files.service import FilesServiceImpl
from uniffy.tests.integration.access.rpc_calls import call_rpc
from uniffy.tests.integration.internal.database.files.conftest import (
    file_row,
    grant,
    insert_files,
    make_file,
)
from uniffy.transport.rpc import CURSOR_STALE_REASON, error_info_detail

pytestmark = pytest.mark.asyncio(loop_scope="session")

ALL = ParentSelection.ALL.value


def _details_of(*details: ErrorDetail) -> list[tuple[str, bytes]]:
    return [(detail.type_name, detail.message_bytes) for detail in details]


def _details(error: ConnectError) -> list[tuple[str, bytes]]:
    return _details_of(*error.details)


async def _list(world, viewer_id, **fields) -> ListFilesResponse:
    service = FilesServiceImpl(
        MagicMock(spec=ObjectStorage), AsyncMock(spec=SearchIndexer), MagicMock(spec=UpdateBuffer)
    )
    request = ListFilesRequest(organization_id=str(world.org_id), **fields)
    return await call_rpc(
        service.list_files, request, user_id=viewer_id, organization_id=world.org_id
    )


async def _walk(world, viewer_id, **fields) -> list[ListFilesResponse]:
    pages = [await _list(world, viewer_id, **fields)]
    while pages[-1].has_field("next_cursor"):
        pages.append(await _list(world, viewer_id, cursor=pages[-1].next_cursor, **fields))
    return pages


async def test_pages_report_the_total_once_and_a_cursor_until_the_last(session, world) -> None:
    ids = await insert_files(
        session,
        [file_row(world.org_id, world.owner_id, size_bytes=size) for size in range(5)],
    )

    pages = await _walk(world, world.owner_id, page_size=2)

    assert [len(page.files) for page in pages] == [2, 2, 1]
    assert pages[0].has_field("total_count")
    assert pages[0].total_count == len(ids)
    assert not any(page.has_field("total_count") for page in pages[1:])
    assert [page.has_field("next_cursor") for page in pages] == [True, True, False]
    assert sorted(file.id for page in pages for file in page.files) == sorted(map(str, ids))


async def test_page_size_defaults_when_unset_and_is_capped(session, world) -> None:
    stored = MAX_PAGE_SIZE + 5
    await insert_files(
        session,
        [file_row(world.org_id, world.owner_id, size_bytes=size) for size in range(stored)],
    )

    unset = await _list(world, world.owner_id)
    oversized = await _list(world, world.owner_id, page_size=10_000)

    assert len(unset.files) == DEFAULT_PAGE_SIZE
    assert len(oversized.files) == MAX_PAGE_SIZE
    assert oversized.has_field("next_cursor")
    assert unset.total_count == oversized.total_count == stored


@pytest.mark.parametrize(
    "fields",
    [
        {"cursor": "not-a-real-cursor"},
        {"sort_order": "sideways"},
        {"filter": FilterCriteria(owner_ids=["not-a-uuid"])},
        {"filter": FilterCriteria(tag_ids=["not-a-uuid"])},
        {"group_id": "not-a-uuid"},
        {"folder_id": "not-a-uuid"},
        {"sort_field": 99},
        {"view_scope": 77},
        {"filter": FilterCriteria(tag_ids=[str(generate_id()) for _ in range(MAX_FILTER_TAGS + 1)])},
        {"filter": FilterCriteria(access_mode=99)},
        {"filter": FilterCriteria(created_after=Timestamp(seconds=10**12))},
        {"filter": FilterCriteria(created_before=Timestamp(nanos=-5))},
    ],
    ids=[
        "garbage-cursor",
        "sort-order",
        "owner-id",
        "tag-id",
        "group-id",
        "folder-id",
        "unknown-sort-field",
        "unknown-view-scope",
        "too-many-tags",
        "unknown-access-mode",
        "created-after-past-year-9999",
        "created-before-negative-nanos",
    ],
)
async def test_malformed_requests_are_invalid_argument(session, world, fields) -> None:
    with pytest.raises(ConnectError) as refused:
        await _list(world, world.owner_id, **fields)

    assert refused.value.code == Code.INVALID_ARGUMENT
    # Only a cursor of another listing tells the client to restart from the first page.
    assert _details(refused.value) == []


@pytest.mark.parametrize(
    ("sort_field", "position"),
    [
        (ProtoFileSortField.SIZE, {"n": 2**63}),
        (ProtoFileSortField.FILENAME, {"s": "a\x00b"}),
        (ProtoFileSortField.CREATED_AT, {"t": "2026-12-13T09:30:15"}),
        (ProtoFileSortField.CREATED_AT, {"t": "0001-01-01T00:00:00+05:00"}),
        (ProtoFileSortField.UPDATED_AT, {"t": "9999-12-31T23:00:00-05:00"}),
    ],
    ids=[
        "size-past-int64",
        "nul-in-name",
        "time-without-offset",
        "early-offset",
        "late-offset",
    ],
)
async def test_a_hand_edited_position_under_a_valid_fingerprint_is_invalid_argument(
    session, world, sort_field, position
) -> None:
    # The fingerprint is a plain digest of a shape the client knows, so it can be forged.
    listing = FileListQuery(sort_field=file_sort_field_from_proto(sort_field))
    payload = position | {"i": str(generate_id()), "f": listing.fingerprint()}
    cursor = base64.urlsafe_b64encode(dumps_bytes(payload)).decode("ascii").rstrip("=")

    with pytest.raises(ConnectError) as refused:
        await _list(world, world.owner_id, sort_field=sort_field, cursor=cursor)

    assert refused.value.code == Code.INVALID_ARGUMENT


@pytest.mark.parametrize(
    "changed",
    [
        {"sort_field": ProtoFileSortField.FILENAME},
        {"sort_order": "asc"},
        {"folder_id": ALL},
        {"view_scope": ProtoFileViewScope.PERSONAL},
        {"filter": FilterCriteria(extensions=["txt"])},
    ],
    ids=["sort-field", "sort-order", "folder", "scope", "filter"],
)
async def test_a_cursor_reused_on_another_listing_is_refused_as_stale(
    session, world, changed
) -> None:
    await insert_files(
        session,
        [file_row(world.org_id, world.owner_id, size_bytes=size) for size in range(3)],
    )
    first = await _list(world, world.owner_id, page_size=1, sort_field=ProtoFileSortField.SIZE)
    shape = {"sort_field": ProtoFileSortField.SIZE} | changed

    with pytest.raises(ConnectError) as refused:
        await _list(world, world.owner_id, page_size=1, cursor=first.next_cursor, **shape)

    assert refused.value.code == Code.INVALID_ARGUMENT
    assert _details(refused.value) == _details_of(error_info_detail(CURSOR_STALE_REASON))


def _client_bucket(file, viewer_id) -> ProtoFileViewScope:
    """``bucketForContent`` from the web client, on the proto fields it reads."""
    if file.access_mode == ProtoAccessMode.OPEN_TO_ORG:
        return ProtoFileViewScope.ORGANIZATION
    if file.owner_id == str(viewer_id):
        return ProtoFileViewScope.PERSONAL
    return ProtoFileViewScope.SHARED


@pytest.mark.parametrize(
    "org_default",
    [None, (AccessMode.OWNER_ONLY, None), (AccessMode.OPEN_TO_ORG, ContentRole.VIEWER)],
    ids=["coded-default", "owner-only", "open-viewer"],
)
async def test_each_scope_returns_what_the_client_would_bucket_there(
    session, world, org_default
) -> None:
    if org_default is not None:
        session.add(
            OrganizationPermissionDefaults(
                organization_id=world.org_id,
                content_type=ContentType.FILE,
                default_access_mode=org_default[0],
                default_baseline_role=org_default[1],
                updated_by_user_id=world.owner_id,
            )
        )
    files = [
        make_file(world.org_id, owner_id, access_mode=mode, baseline_role=baseline)
        for owner_id in (world.owner_id, world.peer_id)
        for mode, baseline in (
            (AccessMode.OWNER_ONLY, None),
            (AccessMode.EXPLICIT_MEMBERS, None),
            (AccessMode.OPEN_TO_ORG, ContentRole.VIEWER),
            (None, None),
        )
    ]
    session.add_all(files)
    await session.flush()
    session.add_all(
        grant(
            world.org_id,
            file.id,
            world.peer_id if file.owner_id == world.owner_id else world.owner_id,
            ContentRole.VIEWER,
            added_by=file.owner_id,
        )
        for file in files
        if file.access_mode == AccessMode.EXPLICIT_MEMBERS
    )
    await session.commit()

    for viewer_id in (world.owner_id, world.peer_id):
        everything = {
            file.id
            for page in await _walk(world, viewer_id, folder_id=ALL, page_size=3)
            for file in page.files
        }
        by_scope = {}
        for scope in (
            ProtoFileViewScope.PERSONAL,
            ProtoFileViewScope.SHARED,
            ProtoFileViewScope.ORGANIZATION,
        ):
            pages = await _walk(world, viewer_id, folder_id=ALL, view_scope=scope, page_size=3)
            listed = [file for page in pages for file in page.files]
            assert all(_client_bucket(file, viewer_id) == scope for file in listed), scope
            assert pages[0].total_count == len(listed)
            by_scope[scope] = {file.id for file in listed}

        assert set().union(*by_scope.values()) == everything
        assert sum(len(ids) for ids in by_scope.values()) == len(everything)
