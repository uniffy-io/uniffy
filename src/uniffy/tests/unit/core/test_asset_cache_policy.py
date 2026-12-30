"""No route that serves user content bytes lets the browser write them to its disk cache."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import httpx2 as httpx
import pytest
from fastapi import FastAPI

from uniffy.core.auth.http import get_current_user_id
from uniffy.core.models.files.file import PlaybackStatus, TranscodeStatus
from uniffy.core.storage import ObjectStorage
from uniffy.core.types import generate_id
from uniffy.domains.agents.agents import routes as agent_routes
from uniffy.domains.files import routes as file_routes
from uniffy.domains.users import routes as user_routes

ORG, ITEM, READER = generate_id(), generate_id(), generate_id()
BYTES = b"private bytes"
FILES = f"/files/{ORG}/{ITEM}"
ROUTES = {
    "file": FILES,
    "thumbnail": f"/thumbnails/{ORG}/{ITEM}",
    "versioned thumbnail": f"/thumbnails/{ORG}/{ITEM}?v=3",
    "media": f"/media/{ORG}/{ITEM}",
    "playback": f"/media/{ORG}/{ITEM}/playback/3",
    "user avatar": f"/avatars/{ITEM}/md",
    "agent avatar": f"/agents/avatars/{ITEM}/md",
}


@pytest.fixture
def file() -> SimpleNamespace:
    return SimpleNamespace(
        storage_key="original",
        mime_type="image/png",
        filename="plan.png",
        version=3,
        playback_version=3,
        playback_key="copy",
        playback_status=PlaybackStatus.COMPLETED,
        transcode_status=TranscodeStatus.NOT_NEEDED,
    )


@pytest.fixture
async def client(
    file: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> AsyncIterator[httpx.AsyncClient]:
    pictured = MagicMock()
    pictured.scalar_one_or_none.return_value = SimpleNamespace(
        avatar_key=f"avatars/{ITEM}/hash", organization_id=ORG
    )

    @asynccontextmanager
    async def open_session():
        yield SimpleNamespace(execute=AsyncMock(return_value=pictured))

    for module in (file_routes, user_routes, agent_routes):
        monkeypatch.setattr(module, "open_session", open_session)
    monkeypatch.setattr(
        file_routes,
        "FileOperations",
        lambda *_: SimpleNamespace(
            get_by_id=AsyncMock(return_value=file),
            get_thumbnail_storage_key=AsyncMock(return_value="thumbs/key.jpg"),
        ),
    )
    monkeypatch.setattr(
        agent_routes,
        "OrganizationOperations",
        lambda _: SimpleNamespace(require_org_member=AsyncMock()),
    )

    async def whole(**_):
        yield BYTES, len(BYTES), len(BYTES)

    async def ranged(**_):
        yield BYTES, len(BYTES), 0, len(BYTES) - 1

    storage = MagicMock(spec=ObjectStorage)
    storage.get_object_info = AsyncMock(return_value={"ContentLength": len(BYTES)})
    storage.download_bytes = AsyncMock(return_value=BYTES)
    storage.download_stream = whole
    storage.download_range = ranged

    app = FastAPI()
    for router in (
        *file_routes.create_file_routers(storage),
        user_routes.create_avatars_router(storage),
        agent_routes.create_agent_avatars_router(storage),
    ):
        app.include_router(router)
    app.dependency_overrides[get_current_user_id] = lambda: READER
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as http:
        yield http


@pytest.mark.parametrize("path", ROUTES.values(), ids=ROUTES.keys())
async def test_the_bytes_are_served_and_never_stored(client: httpx.AsyncClient, path: str) -> None:
    response = await client.get(path, headers={"If-None-Match": "*"})

    assert response.status_code == 200
    assert response.content == BYTES
    assert response.headers["cache-control"] == "private, no-store"


async def test_a_file_still_being_converted_is_not_stored_either(
    client: httpx.AsyncClient, file: SimpleNamespace
) -> None:
    file.transcode_status = TranscodeStatus.PROCESSING

    response = await client.get(FILES)

    assert response.status_code == 425
    assert response.headers["cache-control"] == "private, no-store"
