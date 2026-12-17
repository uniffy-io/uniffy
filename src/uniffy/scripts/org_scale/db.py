"""The seed transaction's connection, without the pool's client-side statement timeout."""

from typing import Any

import asyncpg

# The million-row inserts take minutes; the pool's asyncpg command timeout is 30 seconds.
_SEED_STATEMENT_TIMEOUT_S = 3_600


class SeedConnection:
    def __init__(self, conn: asyncpg.Connection) -> None:
        self._conn = conn

    async def execute(self, query: str, *args: Any) -> str:
        return await self._conn.execute(query, *args, timeout=_SEED_STATEMENT_TIMEOUT_S)

    async def fetch(self, query: str, *args: Any) -> list[asyncpg.Record]:
        return await self._conn.fetch(query, *args, timeout=_SEED_STATEMENT_TIMEOUT_S)
