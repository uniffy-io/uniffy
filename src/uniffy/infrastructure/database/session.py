"""PostgreSQL engine, migration, and session lifecycle."""

import asyncio
import os
import time
from collections.abc import AsyncGenerator, Callable
from contextlib import asynccontextmanager
from typing import Any

import asyncpg
from alembic import command
from alembic.config import Config
from loguru import logger
from sqlalchemy import Connection, event
from sqlalchemy import exc as sa_exc
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import AsyncAdaptedQueuePool, NullPool
from sqlalchemy.sql import text
from sqlalchemy.util import await_, greenlet_spawn

from uniffy.core.json_codec import dumps_str, loads
from uniffy.infrastructure.database.errors import withhold_values
from uniffy.infrastructure.database.metrics import DB_POOL_TIMEOUT_TOTAL

logger = logger.bind(component="infrastructure.database.session")

# Stable 64-bit advisory-lock id for the infrastructure-owned startup step.
MIGRATION_LOCK_ID = 0x756E_6966_6679_4D31  # "unifyM1"

ALEMBIC_INI_PATH = os.path.join(
    os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))), "alembic.ini"
)


@asynccontextmanager
async def startup_advisory_lock(lock_id: int, name: str) -> AsyncGenerator[None]:
    """Hold a dedicated session lock without blocking the event loop or concurrent DDL."""
    engine = create_database_engine(poolclass=NullPool, isolation_level="AUTOCOMMIT")
    try:
        async with engine.connect() as connection:
            attempt = 0
            while True:
                acquired = await connection.scalar(
                    text("SELECT pg_try_advisory_lock(:lock_id)"), {"lock_id": lock_id}
                )
                if acquired:
                    break
                attempt += 1
                if attempt == 1:
                    logger.info(
                        f"Another worker is running {name}, waiting for the lock",
                    )
                await asyncio.sleep(1)
            try:
                yield
            finally:
                await connection.execute(
                    text("SELECT pg_advisory_unlock(:lock_id)"), {"lock_id": lock_id}
                )
    finally:
        await engine.dispose()


_engine: AsyncEngine | None = None
_async_session_maker: async_sessionmaker[AsyncSession] | None = None

_CHECKED_IN_AT = "uniffy_checked_in_at"
_IDLE_PING_TIMEOUT_SECONDS = 5.0
_MAINTENANCE_APPLICATION_NAME = "uniffy-maintenance"


class PoolLiveness:
    """Checkout guard that replaces a ping on every checkout.

    A server restart closes every socket, which asyncpg sees locally, so only connections idle
    longer than `idle_ping_seconds` (NAT timeouts, failover) pay a round trip.
    """

    def __init__(
        self, idle_ping_seconds: float, clock: Callable[[], float] = time.monotonic
    ) -> None:
        self.idle_ping_seconds = idle_ping_seconds
        self.clock = clock

    def on_checkin(self, dbapi_connection: Any, connection_record: Any) -> None:
        if dbapi_connection is not None:
            connection_record.info[_CHECKED_IN_AT] = self.clock()

    def on_checkout(
        self, dbapi_connection: Any, connection_record: Any, connection_proxy: Any
    ) -> None:
        driver: asyncpg.Connection = dbapi_connection.driver_connection
        if driver.is_closed():
            raise sa_exc.InvalidatePoolError("pooled connection was closed")
        checked_in_at = connection_record.info.get(_CHECKED_IN_AT)
        if (
            not self.idle_ping_seconds
            or checked_in_at is None
            or self.clock() - checked_in_at <= self.idle_ping_seconds
        ):
            return
        try:
            # Simple query protocol: one round trip, safe behind a transaction-mode pooler. Not an
            # empty query: it returns no command status, which asyncpg fails to decode.
            await_(driver.execute("SELECT 1", timeout=_IDLE_PING_TIMEOUT_SECONDS))
        except Exception as exc:
            raise sa_exc.InvalidatePoolError("idle pooled connection failed a ping") from exc


def get_database_url() -> str:
    db_host = os.getenv("POSTGRES_HOST", "localhost")
    db_port = os.getenv("POSTGRES_PORT", "5432")
    db_user = os.getenv("POSTGRES_USER", "uniffy")
    db_password = os.getenv("POSTGRES_PASSWORD", "uniffy")
    db_name = os.getenv("POSTGRES_DB", "uniffy")

    return f"postgresql+asyncpg://{db_user}:{db_password}@{db_host}:{db_port}/{db_name}"


async def create_extensions(engine: AsyncEngine) -> None:
    logger.info("Creating PostgreSQL extensions...")

    async with engine.begin() as conn:
        await conn.execute(text("CREATE EXTENSION IF NOT EXISTS pg_trgm"))
        logger.info("Extension pg_trgm enabled")

        await conn.execute(text('CREATE EXTENSION IF NOT EXISTS "uuid-ossp"'))
        logger.info("Extension uuid-ossp enabled")


async def run_migrations() -> None:
    logger.info("Running database migrations...")

    if not os.path.exists(ALEMBIC_INI_PATH):
        raise FileNotFoundError(f"alembic.ini not found at {ALEMBIC_INI_PATH}")

    alembic_cfg = Config(ALEMBIC_INI_PATH)

    # Skip fileConfig so loguru stays in charge.
    alembic_cfg.attributes["configure_logger"] = False

    def upgrade(connection: Connection) -> None:
        alembic_cfg.attributes["connection"] = connection
        command.upgrade(alembic_cfg, "head")

    engine = create_database_engine(
        poolclass=NullPool,
        connect_args={"server_settings": {"TimeZone": "UTC"}},
    )
    try:
        async with (
            startup_advisory_lock(MIGRATION_LOCK_ID, "migrations"),
            engine.connect() as connection,
        ):
            await connection.run_sync(upgrade)
    finally:
        await engine.dispose()

    logger.info("Migrations completed successfully")


def create_database_engine(**options: Any) -> AsyncEngine:
    """Every engine comes from here, so that no database error quotes what people typed."""
    engine = create_async_engine(get_database_url(), hide_parameters=True, **options)
    event.listen(engine.sync_engine, "handle_error", withhold_values)
    return engine


def _create_engine(
    *, application_name: str, command_timeout_seconds: int | None, **options: Any
) -> AsyncEngine:
    statement_timeout_ms = int(os.getenv("DB_STATEMENT_TIMEOUT_MS", "30000"))
    return create_database_engine(
        echo=os.getenv("SQL_ECHO", "false").lower() == "true",  # noqa: PLR2004
        json_serializer=dumps_str,
        json_deserializer=loads,
        poolclass=AsyncAdaptedQueuePool,
        connect_args={
            "command_timeout": command_timeout_seconds,
            # TCP keepalive catches dead connections through firewalls/LBs.
            "server_settings": {
                "application_name": application_name,
                # Bare date/timestamp literals and date_trunc() resolve in the
                # session TimeZone; pin it so a non-UTC server default cannot
                # shift bucketing or partition bounds.
                "TimeZone": "UTC",
                "statement_timeout": str(statement_timeout_ms),
                # Short OLTP queries never recoup JIT compile time; a plan that
                # crosses jit_above_cost would pay a random compile spike.
                "jit": "off",
                "tcp_keepalives_idle": "60",
                "tcp_keepalives_interval": "10",
                "tcp_keepalives_count": "3",
            },
        },
        **options,
    )


async def init_db(*, skip_migrations: bool = False, application_name: str = "uniffy") -> None:
    """Initialize database resources; workers skip migrations owned by backend startup."""
    global _engine, _async_session_maker

    logger.info("Initializing database...")

    database_url = get_database_url()
    logger.info(f"Connecting to database: {database_url.split('@')[1]}")

    pool_size = int(os.getenv("DB_POOL_SIZE", "10"))
    max_overflow = int(os.getenv("DB_MAX_OVERFLOW", "20"))
    pool_recycle_seconds = int(os.getenv("DB_POOL_RECYCLE", "1800"))
    pool_timeout_seconds = int(os.getenv("DB_POOL_TIMEOUT", "30"))
    pre_ping = os.getenv("DB_POOL_PRE_PING", "false").lower() == "true"  # noqa: PLR2004
    idle_ping_seconds = float(os.getenv("DB_POOL_PING_IDLE_SECONDS", "30"))

    _engine = _create_engine(
        application_name=application_name,
        command_timeout_seconds=int(os.getenv("DB_COMMAND_TIMEOUT", "30")),
        pool_pre_ping=pre_ping,
        pool_size=pool_size,
        max_overflow=max_overflow,
        pool_recycle=pool_recycle_seconds,
        pool_timeout=pool_timeout_seconds,
    )

    if not pre_ping:
        liveness = PoolLiveness(idle_ping_seconds)
        event.listen(_engine.sync_engine.pool, "checkin", liveness.on_checkin)
        event.listen(_engine.sync_engine.pool, "checkout", liveness.on_checkout)

    from uniffy.infrastructure.database.metrics import register_db_pool

    register_db_pool(_engine.pool)

    await create_extensions(_engine)

    if not skip_migrations:
        await run_migrations()

    _async_session_maker = async_sessionmaker(
        _engine,
        class_=AsyncSession,
        expire_on_commit=False,
    )

    logger.info("Database initialized successfully")


@asynccontextmanager
async def open_session() -> AsyncGenerator[AsyncSession]:
    """Yield an `AsyncSession` and guarantee deterministic checkin on exit."""
    if _async_session_maker is None:
        raise RuntimeError("Database not initialized. Call init_db() first.")

    try:
        async with _async_session_maker() as session:
            yield session
    except sa_exc.TimeoutError:
        # Surface pool exhaustion on /metrics so alerts fire on first occurrence.
        DB_POOL_TIMEOUT_TOTAL.inc()
        raise


@asynccontextmanager
async def open_driver_connection() -> AsyncGenerator[asyncpg.Connection]:
    """Lend a pooled asyncpg connection for single statements on hot paths, outside any transaction.

    The ORM session and `AsyncConnection` layers cost several times the round trip for a
    one-row read. Callers must not open a transaction or change session state.
    """
    if _engine is None:
        raise RuntimeError("Database not initialized. Call init_db() first.")

    try:
        pooled = await _engine.raw_connection()
    except sa_exc.TimeoutError:
        DB_POOL_TIMEOUT_TOTAL.inc()
        raise

    connection: asyncpg.Connection = pooled.driver_connection
    try:
        yield connection
    except BaseException as exc:
        # A statement error the server reported leaves an open connection reusable; anything
        # else (socket loss, timeout, cancellation mid-statement) may leave it mid-protocol.
        if (
            isinstance(exc, asyncpg.PostgresError)
            and not connection.is_closed()
            and not connection.is_in_transaction()
        ):
            await greenlet_spawn(pooled.close)
        else:
            pooled.invalidate(exc)
        raise
    # The pool's reset does not see driver-level transactions, so never lend one onward.
    if connection.is_in_transaction():
        pooled.invalidate()
    else:
        await greenlet_spawn(pooled.close)


async def close_db() -> None:
    global _engine, _async_session_maker

    if _engine:
        logger.info("Closing database connection...")
        await _engine.dispose()
        _engine = None
        _async_session_maker = None
        logger.info("Database connection closed")


@asynccontextmanager
async def open_maintenance_session() -> AsyncGenerator[AsyncSession]:
    """A session on a connection of its own, for worker jobs that read whole tables by design.

    A pooled connection gives up after `DB_COMMAND_TIMEOUT` whatever the server allows. This one
    leaves that to the server, whose statement timeout still applies until `allow_long_statements`
    lifts it, so the caller must bound the work with a time budget of its own.
    """
    engine = _create_engine(
        application_name=_MAINTENANCE_APPLICATION_NAME,
        command_timeout_seconds=None,
        pool_pre_ping=True,
        pool_size=1,
        max_overflow=0,
    )
    try:
        async with AsyncSession(engine, expire_on_commit=False) as session:
            yield session
    finally:
        await engine.dispose()


async def allow_long_statements(session: AsyncSession) -> None:
    """Lift the server's statement timeout for the rest of this transaction.

    Only a session from `open_maintenance_session` gains from it: on any other the driver still
    ends the statement after `DB_COMMAND_TIMEOUT`.
    """
    await session.execute(text("SET LOCAL statement_timeout = 0"))
