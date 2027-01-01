"""A deployment that sets no pool variable must get the pool .env.example and the docs promise."""

import re
from pathlib import Path
from typing import Any

import pytest

from uniffy.infrastructure.database import session

ROOT = Path(__file__).resolve().parents[6]
_DOCS = ROOT / "src/landing/src/content/docs/docs/deployment/configure.md"
_ENV_LINE = re.compile(r"^(UNIFFY_POSTGRES_(?:POOL|STATEMENT|COMMAND)_\w+)=(\S+)$", re.M)
_DOCS_ROW = re.compile(r"^\| `(UNIFFY_POSTGRES_(?:POOL|STATEMENT|COMMAND)_\w+)` \| `([^`]+)` \|", re.M)
_POOL_VARIABLES = {
    "UNIFFY_POSTGRES_POOL_SIZE",
    "UNIFFY_POSTGRES_POOL_MAX_OVERFLOW",
    "UNIFFY_POSTGRES_POOL_TIMEOUT_SECONDS",
    "UNIFFY_POSTGRES_POOL_RECYCLE_SECONDS",
    "UNIFFY_POSTGRES_POOL_PRE_PING",
}


class _EngineRequested(Exception):
    pass


async def _engine_options(
    monkeypatch: pytest.MonkeyPatch, documented: dict[str, str], *, set_them: bool
) -> dict[str, Any]:
    requested: dict[str, Any] = {}

    def create_database_engine(**options: Any) -> None:
        requested.update(options)
        raise _EngineRequested

    with monkeypatch.context() as patch:
        patch.setattr(session, "create_database_engine", create_database_engine)
        for name, value in documented.items():
            if set_them:
                patch.setenv(name, value)
            else:
                patch.delenv(name, raising=False)
        with pytest.raises(_EngineRequested):
            await session.init_db()
    return requested


@pytest.mark.parametrize(
    ("source", "pattern"),
    [(ROOT / ".env.example", _ENV_LINE), (_DOCS, _DOCS_ROW)],
    ids=["env example", "docs"],
)
async def test_unset_variables_behave_like_the_documented_values(
    monkeypatch: pytest.MonkeyPatch, source: Path, pattern: re.Pattern[str]
) -> None:
    documented = dict(pattern.findall(source.read_text()))
    assert documented.keys() >= _POOL_VARIABLES

    configured = await _engine_options(monkeypatch, documented, set_them=True)
    assert configured["pool_size"] == int(documented["UNIFFY_POSTGRES_POOL_SIZE"])
    assert await _engine_options(monkeypatch, documented, set_them=False) == configured
