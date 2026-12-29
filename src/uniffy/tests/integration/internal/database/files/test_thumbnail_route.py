"""The thumbnail route: one gated row read, then the bytes, which the browser never stores."""

from collections.abc import AsyncIterator
from unittest.mock import AsyncMock, MagicMock
from uuid import UUID

import httpx2 as httpx
import pytest
import pytest_asyncio
from fastapi import FastAPI
from sqlalchemy import event

from uniffy.core.auth.http import ASSET_CACHE_CONTROL, get_current_user_id
from uniffy.core.models.files.file import File
from uniffy.core.models.files.media_info import FileMediaInfo
from uniffy.core.storage import ObjectNotFoundError, ObjectStorage
from uniffy.core.types import AccessMode, ContentRole
from uniffy.domains.files.routes import create_file_routers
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
        **fields,
    )
    session.add(file)
    await session.flush()
    session.add(FileMediaInfo(file_id=file.id, thumbnail_key=f"thumbs/{file.id}.jpg"))
    await session.commit()
    return file


def _url(organization_id: UUID, file: File) -> str:
    return f"/api/thumbnails/{organization_id}/{file.id}"


async def test_the_owner_gets_the_bytes_and_the_browser_may_not_store_them(
    session, world, client, storage
) -> None:
    http, _ = client
    file = await _thumbnailed(session, world)

    response = await http.get(_url(world.org_id, file))

    assert response.status_code == 200
    assert response.content == THUMBNAIL_BYTES
    assert response.headers["content-type"] == "image/jpeg"
    assert response.headers["content-length"] == str(len(THUMBNAIL_BYTES))
    assert response.headers["cache-control"] == ASSET_CACHE_CONTROL
    storage.download_bytes.assert_awaited_once_with(f"thumbs/{file.id}.jpg")
    storage.get_object_info.assert_not_called()


async def test_nobody_without_access_reaches_the_storage(session, world, client, storage) -> None:
    http, viewer = client
    file = await _thumbnailed(session, world)

    viewer.user_id = world.peer_id
    unshared = await http.get(_url(world.org_id, file))
    viewer.user_id = world.ghost_id
    deactivated = await http.get(_url(world.org_id, file))
    viewer.user_id = world.outsider_id
    outsider = await http.get(_url(world.org_id, file))
    other_org = await http.get(_url(world.other_org_id, file))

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
    response = await http.get(_url(world.org_id, file))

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

    response = await http.get(_url(world.org_id, file))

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
    url = _url(world.org_id, file)

    served, statements = await _statements(session, http.get(url))

    assert served.status_code == 200
    assert statements == 2
