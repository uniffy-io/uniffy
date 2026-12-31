"""Which login a process signs in to PostgreSQL with."""

import pytest
from sqlalchemy.engine import make_url

from uniffy.infrastructure.database.session import get_database_url, migration_login

AWKWARD = "p@ss:w/rd#?% +ü"


@pytest.fixture(autouse=True)
def environment(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("UNIFFY_POSTGRES_HOST", "db.internal")
    monkeypatch.setenv("UNIFFY_POSTGRES_PORT", "5433")
    monkeypatch.setenv("UNIFFY_POSTGRES_DATABASE", "work")
    monkeypatch.setenv("UNIFFY_POSTGRES_USER", "app")
    monkeypatch.setenv("UNIFFY_POSTGRES_PASSWORD", "app-secret")
    monkeypatch.delenv("UNIFFY_POSTGRES_MIGRATION_USER", raising=False)
    monkeypatch.delenv("UNIFFY_POSTGRES_MIGRATION_PASSWORD", raising=False)


def login() -> tuple[str | None, str | None]:
    url = make_url(get_database_url())
    assert (url.host, url.port, url.database) == ("db.internal", 5433, "work")
    return url.username, url.password


def test_a_plain_login_is_unchanged() -> None:
    assert get_database_url() == "postgresql+asyncpg://app:app-secret@db.internal:5433/work"


def test_reserved_characters_survive_the_url(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("UNIFFY_POSTGRES_USER", f"app{AWKWARD}")
    monkeypatch.setenv("UNIFFY_POSTGRES_PASSWORD", AWKWARD)
    assert login() == (f"app{AWKWARD}", AWKWARD)


def test_the_owner_login_applies_only_inside_the_block(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("UNIFFY_POSTGRES_MIGRATION_USER", "owner")
    monkeypatch.setenv("UNIFFY_POSTGRES_MIGRATION_PASSWORD", AWKWARD)

    with migration_login():
        assert login() == ("owner", AWKWARD)
    assert login() == ("app", "app-secret")


@pytest.mark.parametrize("name", [None, "", " "])
def test_without_an_owner_the_normal_login_applies(
    monkeypatch: pytest.MonkeyPatch, name: str | None
) -> None:
    if name is not None:
        monkeypatch.setenv("UNIFFY_POSTGRES_MIGRATION_USER", name)
    with migration_login():
        assert login() == ("app", "app-secret")
