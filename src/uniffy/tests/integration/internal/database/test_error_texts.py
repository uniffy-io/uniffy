"""What people typed stays out of every text a failed statement leaves behind."""

import traceback
from collections.abc import Callable
from contextlib import AbstractAsyncContextManager

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DataError, DBAPIError, IntegrityError, ProgrammingError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.pool import NullPool

from uniffy.infrastructure.database.session import (
    create_database_engine,
    open_maintenance_session,
    open_session,
)

pytestmark = pytest.mark.asyncio(loop_scope="session")

_ADDRESS = "someone@example.com"
_TRICKY = f'a "quoted": word\n{_ADDRESS}" (x)'

type OpenSession = Callable[[], AbstractAsyncContextManager[AsyncSession]]


async def _refused(open_: OpenSession, sql: str, **values: object) -> DBAPIError:
    async with open_() as session:
        await session.execute(
            text(
                "CREATE TEMP TABLE people (email text CONSTRAINT people_email_key UNIQUE,"
                " age int CONSTRAINT people_age_check CHECK (age < 5)) ON COMMIT DROP"
            )
        )
        await session.execute(
            text("INSERT INTO people VALUES (:address, 1)"), {"address": _ADDRESS}
        )
        with pytest.raises(DBAPIError) as refused:
            await session.execute(text(sql), values)
        await session.rollback()
    return refused.value


def _everything_said(error: BaseException) -> str:
    """The traceback with every error underneath, also those a formatter would skip."""
    said = traceback.format_exception(error)
    cause: BaseException | None = error
    while cause is not None:
        said += [str(cause), repr(cause), str(getattr(cause, "detail", ""))]
        cause = cause.__cause__ or cause.__context__
    return "\n".join(said)


@pytest.mark.parametrize("open_", [open_session, open_maintenance_session])
class TestAFailedStatement:
    async def test_a_conflict_names_the_constraint_and_not_the_key(
        self, database, open_: OpenSession
    ) -> None:
        error = await _refused(open_, "INSERT INTO people VALUES (:address, 1)", address=_ADDRESS)

        assert isinstance(error, IntegrityError)
        assert "people_email_key" in str(error.orig)
        assert "INSERT INTO people" in str(error)
        assert _ADDRESS not in _everything_said(error)

    async def test_a_failed_check_does_not_quote_the_row(
        self, database, open_: OpenSession
    ) -> None:
        error = await _refused(
            open_, "INSERT INTO people VALUES (:address, 9)", address=f"other-{_ADDRESS}"
        )

        assert isinstance(error, IntegrityError)
        assert "people_age_check" in str(error.orig)
        assert _ADDRESS not in _everything_said(error)

    @pytest.mark.parametrize("value", [_ADDRESS, _TRICKY])
    async def test_a_value_the_server_cannot_read_is_not_quoted(
        self, database, open_: OpenSession, value: str
    ) -> None:
        error = await _refused(open_, "SELECT CAST(CAST(:value AS text) AS uuid)", value=value)

        assert isinstance(error, DataError)
        assert "invalid input syntax for type uuid" in str(error)
        assert _ADDRESS not in _everything_said(error)

    @pytest.mark.parametrize("value", [_ADDRESS, _TRICKY])
    async def test_a_value_the_driver_cannot_send_is_not_quoted(
        self, database, open_: OpenSession, value: str
    ) -> None:
        error = await _refused(
            open_, "SELECT * FROM people WHERE age = CAST(:value AS int)", value=value
        )

        assert isinstance(error, DataError)
        assert "invalid input for query argument $1" in str(error)
        assert _ADDRESS not in _everything_said(error)

    async def test_a_search_that_does_not_parse_is_not_quoted(
        self, database, open_: OpenSession
    ) -> None:
        error = await _refused(
            open_, "SELECT to_tsquery('simple', :words)", words=f"two words {_ADDRESS}"
        )

        assert isinstance(error, ProgrammingError)
        assert "syntax error in tsquery" in str(error)
        assert _ADDRESS not in _everything_said(error)


async def test_a_migration_does_not_quote_the_row_it_fails_on() -> None:
    engine = create_database_engine(poolclass=NullPool)
    try:
        error = await _refused(
            lambda: AsyncSession(engine),
            "INSERT INTO people VALUES (:address, 1)",
            address=_ADDRESS,
        )
    finally:
        await engine.dispose()

    assert "people_email_key" in str(error.orig)
    assert _ADDRESS not in _everything_said(error)
