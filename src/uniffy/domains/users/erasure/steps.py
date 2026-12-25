"""Recorded steps of one erasure: each runs once, and a failed one never stops the others."""

from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from loguru import logger
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.models.login.account_deletion import AccountDeletion
from uniffy.domains.organizations.purge import PurgeNotReadyError
from uniffy.domains.users.erasure.failures import failure_fields
from uniffy.domains.users.erasure.metrics import ERASURE_STEP_FAILURES

logger = logger.bind(component="users.erasure.steps")

ORGANIZATION_KEY_PREFIX = "organization:"
ROWS_KEY_PREFIX = "rows:"
# A pass over the personal rows made while an organization was still unsettled.
EARLY_KEY_PREFIX = "early:"
_STARTING = "start"


@dataclass(frozen=True, slots=True)
class StepFailure:
    step: str
    error: Exception

    @property
    def summary(self) -> str:
        """What an operator may read: the text of an error can quote the person's data."""
        return f"{self.step}: {type(self.error).__name__}"

    @property
    def only_waits(self) -> bool:
        return isinstance(self.error, PurgeNotReadyError)


async def reset_session(session: AsyncSession) -> None:
    try:
        await session.rollback()
    except Exception as exc:
        # A statement cancelled mid-flight can leave the connection unusable; the next one is new.
        logger.warning("erasure connection dropped after a failure", **failure_fields(exc))
        await session.invalidate()


def organization_key(organization_id: UUID) -> str:
    return f"{ORGANIZATION_KEY_PREFIX}{organization_id}"


def interrupted_organization(last_error: str | None) -> UUID | None:
    """The organization whose step used up the last run's time, read back from its summary."""
    step, _, error_type = (last_error or "").rpartition(": ")
    if error_type != TimeoutError.__name__ or not step.startswith(ORGANIZATION_KEY_PREFIX):
        return None
    return UUID(step.removeprefix(ORGANIZATION_KEY_PREFIX).partition(":")[0])


def step_label(step: str) -> str:
    """The step without the organization or table it worked on, which would flood the labels."""
    name = step.removeprefix(EARLY_KEY_PREFIX)
    if name.startswith(ORGANIZATION_KEY_PREFIX):
        return name.rpartition(":")[2]
    if name.startswith(ROWS_KEY_PREFIX):
        return ROWS_KEY_PREFIX.rstrip(":")
    return name


@dataclass(slots=True)
class ErasureRun:
    """Plain facts of the request being erased.

    Erasers share the session and may roll it back, which expires every loaded row, so nothing
    here is read from a live row after the claim.
    """

    id: UUID
    user_id: UUID
    delete_authored_content: bool
    progress: dict[str, Any]
    interrupted_organization_id: UUID | None = None
    failures: list[StepFailure] = field(default_factory=list)


class RecordedSteps:
    def __init__(self, session: AsyncSession, run: ErasureRun) -> None:
        self._session = session
        self._current = _STARTING
        self.run = run

    def is_done(self, key: str) -> bool:
        return key in self.run.progress

    def has_failed(self, key: str) -> bool:
        return any(failure.step == key for failure in self.run.failures)

    def facts(self, key: str) -> dict[str, Any] | None:
        """What a step left behind for the ones after it."""
        recorded = self.run.progress.get(key)
        return recorded if isinstance(recorded, dict) else None

    async def perform(
        self, key: str, work: Callable[[], Awaitable[object]], *, record: bool = True
    ) -> bool:
        """True once the step is done, by this run or an earlier one.

        A step's work is idempotent, so its mark commits after it and an interrupted step runs
        again from the start. Work that only stages commits together with the mark, and a dict it
        returns is recorded with it. Without ``record`` the step does what it can now and runs
        again later, because something before it is still unfinished.
        """
        if self.is_done(key):
            return True
        self.enter(key)
        try:
            outcome = await work()
            if not record:
                await self._session.commit()
                return False
            await self._mark(key, outcome if isinstance(outcome, dict) else None)
        except Exception as exc:
            self.note_failure(exc)
            await reset_session(self._session)
            return False
        return True

    def enter(self, key: str) -> None:
        """Whatever fails from here on is charged to this step."""
        self._current = key

    def note_failure(self, error: Exception) -> None:
        failure = StepFailure(self._current, error)
        self.run.failures.append(failure)
        if failure.only_waits:
            logger.info(
                "account erasure step waits for another system",
                deletion_id=str(self.run.id),
                step=failure.step,
            )
            return
        ERASURE_STEP_FAILURES.labels(step=step_label(failure.step)).inc()
        logger.error(
            "account erasure step failed",
            deletion_id=str(self.run.id),
            step=failure.step,
            **failure_fields(error),
        )

    async def _mark(self, key: str, facts: dict[str, Any] | None) -> None:
        row = (
            await self._session.execute(
                select(AccountDeletion)
                .where(AccountDeletion.id == self.run.id)
                .execution_options(populate_existing=True)
            )
        ).scalar_one()
        mark = datetime.now(UTC).isoformat() if facts is None else facts
        progress = {**row.progress, key: mark}
        row.progress = progress
        self._session.add(row)
        await self._session.commit()
        self.run.progress = progress
