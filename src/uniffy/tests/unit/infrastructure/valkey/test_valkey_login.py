import pytest
from valkey.asyncio.connection import parse_url

from uniffy.infrastructure.valkey.config import ValkeyConfig

AWKWARD = "p@ss:w/rd#?% +ü"


@pytest.fixture(autouse=True)
def environment(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("UNIFFY_VALKEY_HOST", "cache.internal")
    monkeypatch.setenv("UNIFFY_VALKEY_PORT", "6379")
    monkeypatch.setenv("UNIFFY_VALKEY_DATABASE", "2")
    monkeypatch.setenv("UNIFFY_VALKEY_PASSWORD", "plain-secret")
    monkeypatch.delenv("UNIFFY_VALKEY_USERNAME", raising=False)


@pytest.mark.parametrize("name", [None, "", "  "])
def test_without_a_user_the_default_user_signs_in(
    monkeypatch: pytest.MonkeyPatch, name: str | None
) -> None:
    if name is not None:
        monkeypatch.setenv("UNIFFY_VALKEY_USERNAME", name)
    config = ValkeyConfig.from_env()

    assert config.to_url() == "valkey://:plain-secret@cache.internal:6379/2"
    assert config.to_arq_valkey_settings().username is None
    assert "username" not in parse_url(config.to_url())


def test_a_user_and_a_password_with_reserved_characters_reach_every_client(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("UNIFFY_VALKEY_USERNAME", "uniffy-core@eu")
    monkeypatch.setenv("UNIFFY_VALKEY_PASSWORD", AWKWARD)
    config = ValkeyConfig.from_env()

    client = parse_url(config.to_url())
    assert (client["username"], client["password"]) == ("uniffy-core@eu", AWKWARD)
    assert (client["host"], client["port"], client["db"]) == ("cache.internal", 6379, 2)
    queue = config.to_arq_valkey_settings()
    assert (queue.username, queue.password) == ("uniffy-core@eu", AWKWARD)


def test_an_empty_password_stays_empty(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("UNIFFY_VALKEY_PASSWORD", "")
    config = ValkeyConfig.from_env()

    assert config.password == ""
    assert "password" not in parse_url(config.to_url())
