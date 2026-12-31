"""The schema of this build: how `migrate` writes it and how every other process checks it."""

import asyncio
import os
import time
from functools import cache

import asyncpg
from alembic import command
from alembic.config import Config
from alembic.script import ScriptDirectory
from loguru import logger
from sqlalchemy import Connection
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine
from sqlalchemy.pool import NullPool
from sqlalchemy.sql import text

from uniffy.infrastructure.database.session import create_database_engine, startup_advisory_lock

logger = logger.bind(component="infrastructure.database.schema")

# Stable 64-bit advisory-lock id for the infrastructure-owned setup step.
MIGRATION_LOCK_ID = 0x756E_6966_6679_4D31  # "unifyM1"

ALEMBIC_INI_PATH = os.path.join(
    os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))), "alembic.ini"
)

_MIGRATE_COMMAND = "python -m uniffy migrate"

_POLL_SECONDS = 2.0
_CHECK_TIMEOUT_SECONDS = 5.0


class SchemaNotReadyError(RuntimeError):
    """This build cannot serve from the database yet. A worker that meets it tries again."""


async def create_extensions(engine: AsyncEngine) -> None:
    logger.info("Creating PostgreSQL extensions...")

    async with engine.begin() as conn:
        await conn.execute(text("CREATE EXTENSION IF NOT EXISTS pg_trgm"))
        logger.info("Extension pg_trgm enabled")

        await conn.execute(text('CREATE EXTENSION IF NOT EXISTS "uuid-ossp"'))
        logger.info("Extension uuid-ossp enabled")


async def run_migrations() -> None:
    """Extensions and migrations, one process at a time."""
    alembic_cfg = _alembic_config()

    def upgrade(connection: Connection) -> None:
        alembic_cfg.attributes["connection"] = connection
        command.upgrade(alembic_cfg, "head")

    engine = create_database_engine(
        poolclass=NullPool,
        connect_args={"server_settings": {"TimeZone": "UTC"}},
    )
    try:
        async with startup_advisory_lock(MIGRATION_LOCK_ID, "migrations"):
            await create_extensions(engine)
            logger.info("Running database migrations...")
            async with engine.connect() as connection:
                await connection.run_sync(upgrade)
    finally:
        await engine.dispose()

    logger.info("Migrations completed successfully")


async def require_schema() -> None:
    """Raise unless `migrate` has prepared the database for this build.

    A revision this build does not know comes from a newer release during a rolling update. Its
    schema still serves this build, so it passes.
    """
    try:
        stamped, has_deployment_key = await _read_state()
    except (OSError, SQLAlchemyError, asyncpg.PostgresError, asyncpg.InterfaceError) as exc:
        cause = str(exc).partition("\n")[0]
        raise SchemaNotReadyError(
            f"The database could not be checked. {type(exc).__name__}: {cause}"
        ) from exc

    known, heads = _build_revisions()
    if not stamped:
        raise SchemaNotReadyError(f"The database has no schema. Run `{_MIGRATE_COMMAND}`.")
    if unknown := stamped - known:
        logger.warning(
            "The database is at migration {}, which is newer than this build", _names(unknown)
        )
    elif stamped != heads:
        raise SchemaNotReadyError(
            f"The database is at migration {_names(stamped)} and this build needs "
            f"{_names(heads)}. Run `{_MIGRATE_COMMAND}`."
        )
    if not has_deployment_key:
        raise SchemaNotReadyError(
            "The database has no deployment key, so its first setup is not complete. "
            f"Run `{_MIGRATE_COMMAND}`."
        )


async def wait_for_schema(seconds: float) -> None:
    """Repeat the check for up to `seconds`, also while PostgreSQL is unreachable."""
    deadline = time.monotonic() + seconds
    reported = ""
    while True:
        try:
            return await require_schema()
        except SchemaNotReadyError as exc:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise
            if str(exc) != reported:
                reported = str(exc)
                logger.info("Waiting for the database. {}", reported)
        await asyncio.sleep(min(_POLL_SECONDS, remaining))


async def _read_state() -> tuple[frozenset[str], bool]:
    """The stamped revisions, and whether an active deployment key exists."""
    engine = create_database_engine(
        poolclass=NullPool,
        connect_args={
            "timeout": _CHECK_TIMEOUT_SECONDS,
            "command_timeout": _CHECK_TIMEOUT_SECONDS,
            "server_settings": {"application_name": "uniffy-check-schema"},
        },
    )
    try:
        async with engine.connect() as connection:
            if await _is_missing(connection, "alembic_version"):
                return frozenset(), False
            stamped = await connection.scalars(text("SELECT version_num FROM alembic_version"))
            # A schema on its way up has no such table yet.
            if await _is_missing(connection, "deployment_encryption_keys"):
                return frozenset(stamped), False
            has_key = await connection.scalar(
                text("SELECT EXISTS (SELECT 1 FROM deployment_encryption_keys WHERE is_active)")
            )
            return frozenset(stamped), bool(has_key)
    finally:
        await engine.dispose()


async def _is_missing(connection: AsyncConnection, table: str) -> bool:
    return await connection.scalar(text("SELECT to_regclass(:name)"), {"name": table}) is None


@cache
def _build_revisions() -> tuple[frozenset[str], frozenset[str]]:
    """Every migration this build ships, and the newest."""
    scripts = ScriptDirectory.from_config(_alembic_config())
    return (
        frozenset(script.revision for script in scripts.walk_revisions()),
        frozenset(scripts.get_heads()),
    )


def _alembic_config() -> Config:
    if not os.path.exists(ALEMBIC_INI_PATH):
        raise FileNotFoundError(f"alembic.ini not found at {ALEMBIC_INI_PATH}")
    config = Config(ALEMBIC_INI_PATH)
    # Skip fileConfig so loguru stays in charge.
    config.attributes["configure_logger"] = False
    return config


def _names(revisions: frozenset[str]) -> str:
    return ", ".join(sorted(revisions))
