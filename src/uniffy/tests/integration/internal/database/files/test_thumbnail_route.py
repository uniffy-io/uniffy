"""The thumbnail route: one gated row read, ETag revalidation, caching keyed to the URL version."""

from collections.abc import AsyncIterator
from unittest.mock import AsyncMock, MagicMock
from uuid import UUID

import httpx2 as httpx
import pytest
import pytest_asyncio
from fastapi import FastAPI
from sqlalchemy import event, update

from uniffy.core.auth.http import get_current_user_id
from uniffy.core.models.files.file import ExtractionStatus, File, ThumbnailStatus
from uniffy.core.models.files.media_info import FileMediaInfo
from uniffy.core.storage import ObjectNotFoundError, ObjectStorage
from uniffy.core.types import AccessMode, ContentRole
from uniffy.domains.files.routes import create_file_routers
from uniffy.domains.files.thumbnails import UNVERSIONED_CACHE_CONTROL, VERSIONED_CACHE_CONTROL
from uniffy.tests.integration.internal.database.files.conftest import make_file

pytestmark = pytest.mark.asyncio(loop_scope="session")

THUMBNAIL_BYTES = b"\xff\xd8thumbnail\xff\xd9"


class Viewer:
    """Stands in for the identity dependency, which resolves a credential the route never sees."""

    def __init__(self, user_id: UUID) -> None:
        self.user_id = user_id

    def __call__(self) -> UUID:
        return self.user_id


@pytest.fixture
def storage() -> MagicMock:
    fake = MagicMock(spec=ObjectStorage)
    fake.download_bytes = AsyncMock(return_value=THUMBNAIL_BYTES)
    return fake


@pytest_asyncio.fixture(loop_scope="session")
async def client(world, storage) -> AsyncIterator[tuple[httpx.AsyncClient, Viewer]]:
    thumbnails, _, _ = create_file_routers(storage)
    app = FastAPI()
    app.include_router(thumbnails, prefix="/api")
    viewer = Viewer(world.owner_id)
    app.dependency_overrides[get_current_user_id] = viewer
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as http:
        yield http, viewer


async def _thumbnailed(session, world, **fields) -> File:
    file = make_file(
        world.org_id,
        world.owner_id,
        "photo.png",
        mime_type="image/png",
        thumbnail_status=fields.pop("thumbnail_status", ThumbnailStatus.COMPLETED),
        extraction_status=fields.pop("extraction_status", ExtractionStatus.COMPLETED),
        **fields,
    )
    session.add(file)
    await session.flush()
    session.add(FileMediaInfo(file_id=file.id, thumbnail_key=f"thumbs/{file.id}.jpg"))
    await session.commit()
    return file


def _url(organization_id: UUID, file: File, version: object = None) -> str:
    path = f"/api/thumbnails/{organization_id}/{file.id}"
    return path if version is None else f"{path}?v={version}"


async def test_a_versioned_url_gets_the_bytes_and_a_day_of_private_caching(
    session, world, client, storage
) -> None:
    http, _ = client
    file = await _thumbnailed(session, world)

    response = await http.get(_url(world.org_id, file, file.version))

    assert response.status_code == 200
    assert response.content == THUMBNAIL_BYTES
    assert response.headers["content-type"] == "image/jpeg"
    assert response.headers["content-length"] == str(len(THUMBNAIL_BYTES))
    assert response.headers["cache-control"] == VERSIONED_CACHE_CONTROL
    assert response.headers["etag"] == f'"{file.id}.v{file.version}.COMPLETED.COMPLETED"'
    storage.download_bytes.assert_awaited_once_with(f"thumbs/{file.id}.jpg")
    storage.get_object_info.assert_not_called()


@pytest.mark.parametrize(
    ("version", "statuses"),
    [
        (None, {}),
        ("0", {}),
        ("not-a-version", {}),
        ("1", {"thumbnail_status": ThumbnailStatus.PENDING}),
        ("1", {"extraction_status": ExtractionStatus.PROCESSING}),
    ],
    ids=[
        "unversioned",
        "stale-version",
        "garbage-version",
        "thumbnail-pending",
        "album-art-pending",
    ],
)
async def test_other_urls_and_unfinished_thumbnails_keep_a_short_cache(
    session, world, client, version, statuses
) -> None:
    http, _ = client
    file = await _thumbnailed(session, world, **statuses)

    response = await http.get(_url(world.org_id, file, version))

    assert response.status_code == 200
    assert response.headers["cache-control"] == UNVERSIONED_CACHE_CONTROL


async def test_a_new_pipeline_state_changes_the_etag(session, world, client) -> None:
    http, _ = client
    file = await _thumbnailed(session, world, thumbnail_status=ThumbnailStatus.PENDING)
    pending = (await http.get(_url(world.org_id, file, 1))).headers["etag"]

    await session.execute(
        update(File).where(File.id == file.id).values(thumbnail_status=ThumbnailStatus.COMPLETED)
    )
    await session.commit()
    response = await http.get(_url(world.org_id, file, 1), headers={"If-None-Match": pending})

    assert response.status_code == 200
    assert response.headers["etag"] != pending
    assert response.headers["cache-control"] == VERSIONED_CACHE_CONTROL


@pytest.mark.parametrize(
    "header",
    ["{etag}", "W/{etag}", '"something-else", {etag}', "*"],
    ids=["strong", "weak", "list", "any"],
)
async def test_a_current_copy_is_answered_with_304_and_no_storage_read(
    session, world, client, storage, header
) -> None:
    http, _ = client
    file = await _thumbnailed(session, world)
    etag = (await http.get(_url(world.org_id, file, file.version))).headers["etag"]
    storage.download_bytes.reset_mock()

    response = await http.get(
        _url(world.org_id, file, file.version),
        headers={"If-None-Match": header.format(etag=etag)},
    )

    assert response.status_code == 304
    assert response.content == b""
    assert response.headers["etag"] == etag
    assert response.headers["cache-control"] == VERSIONED_CACHE_CONTROL
    storage.download_bytes.assert_not_called()


async def test_a_matching_etag_never_skips_the_access_check(session, world, client, storage) -> None:
    http, viewer = client
    file = await _thumbnailed(session, world)
    etag = (await http.get(_url(world.org_id, file))).headers["etag"]
    storage.download_bytes.reset_mock()
    revalidate = {"If-None-Match": etag}

    viewer.user_id = world.peer_id
    unshared = await http.get(_url(world.org_id, file), headers=revalidate)
    viewer.user_id = world.ghost_id
    deactivated = await http.get(_url(world.org_id, file), headers=revalidate)
    viewer.user_id = world.outsider_id
    outsider = await http.get(_url(world.org_id, file), headers=revalidate)
    other_org = await http.get(_url(world.other_org_id, file), headers=revalidate)

    assert unshared.status_code == 403
    assert deactivated.status_code == 403
    assert outsider.status_code == 403
    assert other_org.status_code == 404
    storage.download_bytes.assert_not_called()


async def test_an_org_wide_file_is_readable_by_a_member(session, world, client) -> None:
    http, viewer = client
    file = await _thumbnailed(
        session, world, access_mode=AccessMode.OPEN_TO_ORG, baseline_role=ContentRole.VIEWER
    )

    viewer.user_id = world.peer_id
    response = await http.get(_url(world.org_id, file, file.version))

    assert response.status_code == 200
    assert response.content == THUMBNAIL_BYTES


async def test_a_deleted_file_or_one_without_a_thumbnail_is_404(session, world, client) -> None:
    http, _ = client
    deleted = await _thumbnailed(session, world, is_deleted=True)
    bare = make_file(world.org_id, world.owner_id, "notes.txt")
    session.add(bare)
    await session.commit()

    assert (await http.get(_url(world.org_id, deleted))).status_code == 404
    missing = await http.get(_url(world.org_id, bare))
    assert missing.status_code == 404
    assert missing.json()["detail"] == "Thumbnail not available"


async def test_a_thumbnail_row_whose_object_is_gone_is_404(session, world, client, storage) -> None:
    http, _ = client
    file = await _thumbnailed(session, world)
    storage.download_bytes.side_effect = ObjectNotFoundError(f"thumbs/{file.id}.jpg")

    response = await http.get(_url(world.org_id, file, file.version))

    assert response.status_code == 404
    assert response.json()["detail"] == "Thumbnail not available"


async def _statements(session, request) -> tuple[httpx.Response, int]:
    count = 0
    engine = session.bind.sync_engine

    def before_cursor_execute(*_args) -> None:
        nonlocal count
        count += 1

    event.listen(engine, "before_cursor_execute", before_cursor_execute)
    try:
        response = await request
    finally:
        event.remove(engine, "before_cursor_execute", before_cursor_execute)
    return response, count


async def test_a_thumbnail_read_costs_two_statements_after_identity(session, world, client) -> None:
    http, _ = client
    file = await _thumbnailed(session, world)
    url = _url(world.org_id, file, file.version)

    served, served_count = await _statements(session, http.get(url))
    revalidated, revalidated_count = await _statements(
        session, http.get(url, headers={"If-None-Match": served.headers["etag"]})
    )

    assert (served.status_code, revalidated.status_code) == (200, 304)
    assert served_count == revalidated_count == 2
