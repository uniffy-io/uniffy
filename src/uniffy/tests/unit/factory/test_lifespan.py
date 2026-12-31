"""The backend checks what `migrate` prepared before it opens anything."""

from unittest.mock import AsyncMock, patch

import pytest
from fastapi import FastAPI

from uniffy import factory
from uniffy.infrastructure.database.schema import SchemaNotReadyError


async def test_the_backend_opens_nothing_on_a_schema_that_is_not_ready() -> None:
    app = FastAPI()
    app.state.object_storage = storage = AsyncMock()
    app.state.workspace_search = search = AsyncMock()
    app.state.realtime = AsyncMock()
    refusal = SchemaNotReadyError("Run `python -m uniffy migrate`.")

    with (
        patch.object(factory, "require_schema", AsyncMock(side_effect=refusal)),
        patch.object(factory, "init_db", AsyncMock()) as init_db,
        pytest.raises(SchemaNotReadyError),
    ):
        async with factory.lifespan(app):
            pytest.fail("the backend started")

    init_db.assert_not_awaited()
    search.startup.assert_not_awaited()
    storage.startup.assert_not_awaited()
