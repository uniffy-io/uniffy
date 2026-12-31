"""Only `prepare` changes the index, and only it signs in with the master key."""

from collections.abc import Iterator
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from httpx2 import Response
from meilisearch_python_sdk.errors import MeilisearchApiError, MeilisearchTimeoutError

from uniffy.core.search.engine import SearchEngineError
from uniffy.core.search.workspace import WORKSPACE_SEARCH_SCHEMA, WorkspaceSearch
from uniffy.infrastructure.search import MeiliConfig, MeiliSearchEngine, meili

CONFIG = MeiliConfig(
    url="http://search.invalid", api_key="limited", master_key="master", index_name="work"
)


def api_error(code: str) -> MeilisearchApiError:
    response = Response(404, json={"code": code, "message": "refused"})
    return MeilisearchApiError("refused", response)


@pytest.fixture
def client() -> Iterator[AsyncMock]:
    client = AsyncMock()
    client.__aenter__.return_value = client
    client.wait_for_task.return_value = SimpleNamespace(status="succeeded")
    with patch.object(meili, "AsyncClient", MagicMock(return_value=client)) as factory:
        client.factory = factory
        yield client


def used_key(client: AsyncMock) -> str:
    (_, key), _ = client.factory.call_args
    return key


async def test_prepare_updates_the_settings_and_waits_for_them(client: AsyncMock) -> None:
    index = client.get_index.return_value

    await WorkspaceSearch(MeiliSearchEngine(CONFIG)).prepare()

    assert used_key(client) == "master"
    client.create_index.assert_not_awaited()
    index.update_settings.assert_awaited_once()
    task = index.update_settings.return_value.task_uid
    assert client.wait_for_task.await_args.args == (task,)


async def test_prepare_creates_a_missing_index_with_its_settings(client: AsyncMock) -> None:
    client.get_index.side_effect = api_error("index_not_found")

    await MeiliSearchEngine(CONFIG).prepare(WORKSPACE_SEARCH_SCHEMA)

    client.create_index.assert_awaited_once_with(
        "work", primary_key=WORKSPACE_SEARCH_SCHEMA.primary_key
    )
    client.create_index.return_value.update_settings.assert_awaited_once()


async def test_prepare_goes_on_while_a_large_index_is_rebuilt(client: AsyncMock) -> None:
    client.wait_for_task.side_effect = MeilisearchTimeoutError("still running")

    await MeiliSearchEngine(CONFIG).prepare(WORKSPACE_SEARCH_SCHEMA)


async def test_prepare_fails_when_the_settings_are_refused(client: AsyncMock) -> None:
    client.wait_for_task.return_value = SimpleNamespace(status="failed")

    with pytest.raises(SearchEngineError, match="refused the settings of index work"):
        await MeiliSearchEngine(CONFIG).prepare(WORKSPACE_SEARCH_SCHEMA)


async def test_startup_only_reads_with_the_limited_key(client: AsyncMock) -> None:
    engine = MeiliSearchEngine(CONFIG)

    await engine.startup()

    assert used_key(client) == "limited"
    client.create_index.assert_not_awaited()
    client.get_index.return_value.update_settings.assert_not_awaited()
    assert engine.client is client


@pytest.mark.parametrize(
    ("error", "message"),
    [
        (api_error("index_not_found"), "index work does not exist. Run `python -m uniffy migrate`"),
        (api_error("invalid_api_key"), "Search engine request failed"),
    ],
    ids=["missing index", "wrong key"],
)
async def test_a_failed_startup_leaves_no_open_client(
    client: AsyncMock, error: Exception, message: str
) -> None:
    client.get_index.side_effect = error
    engine = MeiliSearchEngine(CONFIG)

    with pytest.raises(SearchEngineError, match=message):
        await engine.startup()

    client.aclose.assert_awaited_once_with()
    with pytest.raises(RuntimeError, match="not initialized"):
        _ = engine.client


@pytest.mark.parametrize(
    ("api_key", "master_key", "expected"),
    [
        (None, None, ("uniffy-dev-master-key", "uniffy-dev-master-key")),
        (None, "master", ("master", "master")),
        ("", "master", ("master", "master")),
        ("limited", "master", ("limited", "master")),
        (None, "", ("", "")),
    ],
)
def test_keys_come_from_the_environment(
    monkeypatch: pytest.MonkeyPatch,
    api_key: str | None,
    master_key: str | None,
    expected: tuple[str, str],
) -> None:
    for name, value in (
        ("UNIFFY_MEILISEARCH_API_KEY", api_key),
        ("UNIFFY_MEILISEARCH_MASTER_KEY", master_key),
    ):
        monkeypatch.delenv(name, raising=False)
        if value is not None:
            monkeypatch.setenv(name, value)

    config = MeiliConfig.from_env()

    assert (config.api_key, config.master_key) == expected
