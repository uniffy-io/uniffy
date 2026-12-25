"""Run one scheduled account erasure in recorded steps, so an interrupted run resumes."""

import asyncio
from datetime import UTC, datetime
from functools import partial
from uuid import UUID

from loguru import logger
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.audit import write_audit_event
from uniffy.core.audit.actions import Action
from uniffy.core.cache.operations import cache_invalidate_by_tag
from uniffy.core.models.audit.event import AuditResourceType
from uniffy.core.models.login.account_deletion import (
    OPEN_DELETION_STATUSES,
    AccountDeletion,
    AccountDeletionStatus,
)
from uniffy.core.models.login.organization_member import OrganizationMember
from uniffy.core.models.login.user import User
from uniffy.core.realtime.buffer import UpdateBuffer
from uniffy.core.search import SearchIndexer
from uniffy.core.storage import ObjectStorage
from uniffy.core.users.cache import invalidate_user_profile
from uniffy.core.users.deletion import clear_hold
from uniffy.domains.agents.transcripts import TranscriptRedaction
from uniffy.domains.calls.lifecycle import CallRevocationLifecycle
from uniffy.domains.directory.projection import UserDirectoryProjection
from uniffy.domains.users.erasure.addresses import stage_address_removal
from uniffy.domains.users.erasure.audit import redact_audit_trail
from uniffy.domains.users.erasure.completion import (
    IDENTITY_STEP,
    send_completion_mail,
    stage_identity_removal,
)
from uniffy.domains.users.erasure.failures import failure_fields
from uniffy.domains.users.erasure.ledger import record_erasure, was_cancelled
from uniffy.domains.users.erasure.restore import repeat_cancellation
from uniffy.domains.users.erasure.rows import erase_personal_rows, personal_columns
from uniffy.domains.users.erasure.settlement import OrganizationSettlement
from uniffy.domains.users.erasure.steps import (
    EARLY_KEY_PREFIX,
    ROWS_KEY_PREFIX,
    ErasureRun,
    RecordedSteps,
    StepFailure,
    interrupted_organization,
    reset_session,
)
from uniffy.domains.users.erasure.titles import forget_destroyed_titles
from uniffy.domains.users.erasure.tombstone import (
    lock_account,
    remove_avatar,
    scrub_account,
    stage_credential_removal,
    stage_name_removal,
)

logger = logger.bind(component="users.erasure.pipeline")

_CANCELLATION_CHECK_STEP = "cancellation_check"
_CREDENTIALS_STEP = "credentials"
_TRANSCRIPTS_STEP = "transcripts"
_ADDRESSES_STEP = "addresses"
_AUDIT_STEP = "audit"
_TITLES_STEP = "destroyed_titles"
_NAME_STEP = "name"
_FINISH_STEP = "finish"
# The database may be what failed, and without a driver timeout nothing else ends the wait.
_FAILURE_RECORD_TIMEOUT_SECONDS = 30


class AccountErasure:
    """The session comes from ``open_maintenance_session``, because some steps read whole tables."""

    def __init__(
        self,
        session: AsyncSession,
        *,
        storage: ObjectStorage,
        search_indexer: SearchIndexer,
        call_lifecycle: CallRevocationLifecycle,
        buffer: UpdateBuffer,
    ) -> None:
        self._session = session
        self._storage = storage
        self._search_indexer = search_indexer
        self._call_lifecycle = call_lifecycle
        self._buffer = buffer

    async def run(self, deletion_id: UUID, *, budget_seconds: float | None = None) -> bool:
        """True once the account is erased, False when there is nothing to do or it has to wait.

        A failed step raises after every step that does not depend on it had its turn. A run that
        outlasts its budget stops between two awaits; its recorded steps stay done and the next
        run continues after them.
        """
        try:
            if await self._cancelled_before_restore(deletion_id):
                return False
        except Exception as exc:
            await self._record_failure(deletion_id, StepFailure(_CANCELLATION_CHECK_STEP, exc))
            raise
        run = await self._claim(deletion_id)
        if run is None:
            return False
        steps = RecordedSteps(self._session, run)
        out_of_time = False
        try:
            async with asyncio.timeout(budget_seconds) as budget:
                await self._erase(steps)
        except Exception as exc:
            out_of_time = budget.expired()
            steps.note_failure(exc)
        await self._forget_cached(run.user_id)
        if run.failures:
            # The step that used up the time decides what the next run starts with.
            failure = run.failures[-1] if out_of_time else _most_telling(run.failures)
            await self._record_failure(deletion_id, failure)
            if failure.only_waits:
                return False
            raise failure.error
        try:
            await send_completion_mail(self._session, deletion_id)
        except Exception as exc:
            # The account is erased either way, and the sealed address is still there to retry.
            logger.warning(
                "completion mail left for the next run",
                deletion_id=str(deletion_id),
                **failure_fields(exc),
            )
        return True

    async def _cancelled_before_restore(self, deletion_id: UUID) -> bool:
        """The last look before anything irreversible: a restored backup brings back requests
        that were withdrawn since, and only the ledger remembers.
        """
        due = (
            await self._session.execute(
                select(AccountDeletion.user_id).where(
                    AccountDeletion.id == deletion_id,
                    AccountDeletion.status == AccountDeletionStatus.PENDING,
                    AccountDeletion.held_at.is_(None),
                    AccountDeletion.scheduled_for <= datetime.now(UTC),
                )
            )
        ).scalar_one_or_none()
        await self._session.commit()
        if due is None or not await was_cancelled(self._storage, deletion_id, user_id=due):
            return False
        await repeat_cancellation(self._session, due, call_lifecycle=self._call_lifecycle)
        return True

    async def _claim(self, deletion_id: UUID) -> ErasureRun | None:
        """Restore takes the same row lock, so whichever commits first decides the outcome."""
        deletion = (
            await self._session.execute(
                select(AccountDeletion)
                .where(AccountDeletion.id == deletion_id)
                .with_for_update(skip_locked=True)
                .execution_options(populate_existing=True)
            )
        ).scalar_one_or_none()
        now = datetime.now(UTC)
        due = (
            deletion is not None
            and deletion.status in OPEN_DELETION_STATUSES
            and deletion.held_at is None
            and deletion.scheduled_for <= now
        )
        if deletion is None or not due:
            await self._session.rollback()
            return None
        deletion.status = AccountDeletionStatus.ERASING
        deletion.started_at = deletion.started_at or now
        deletion.attempts += 1
        self._session.add(deletion)
        run = ErasureRun(
            id=deletion.id,
            user_id=deletion.user_id,
            delete_authored_content=deletion.delete_authored_content,
            progress=dict(deletion.progress),
            interrupted_organization_id=interrupted_organization(deletion.last_error),
        )
        await self._session.commit()
        return run

    async def _erase(self, steps: RecordedSteps) -> None:
        run = steps.run
        organizations = OrganizationSettlement(
            self._session,
            steps,
            storage=self._storage,
            search_indexer=self._search_indexer,
            call_lifecycle=self._call_lifecycle,
            buffer=self._buffer,
        )
        await steps.perform(
            _CREDENTIALS_STEP, partial(stage_credential_removal, self._session, run.user_id)
        )
        if run.interrupted_organization_id is not None:
            # An organization that uses up every run must not keep the rest waiting for good.
            await self._erase_person(steps, settled=False)
        settled = await organizations.settle_all(last=run.interrupted_organization_id)
        await self._erase_person(steps, settled=settled)
        if settled:
            # Some erasers recognize what mentions the person by the name on the account.
            await steps.perform(_NAME_STEP, partial(stage_name_removal, self._session, run.user_id))
            # The erasers write down what they destroyed, so this reads their rows.
            await steps.perform(
                _TITLES_STEP, partial(forget_destroyed_titles, self._session, run.user_id)
            )
        if not run.failures:
            steps.enter(_FINISH_STEP)
            await self._finish(run)

    async def _erase_person(self, steps: RecordedSteps, *, settled: bool) -> None:
        """What belongs to the account and no organization. Settling an organization can still add
        personal rows, so a pass made before that counts as an early one and is made again.
        """
        session, user_id = self._session, steps.run.user_id
        prefix = "" if settled else EARLY_KEY_PREFIX
        for table, column, disposition in personal_columns(settled=settled):
            await steps.perform(
                f"{prefix}{ROWS_KEY_PREFIX}{table}.{column}",
                partial(erase_personal_rows, session, user_id, table, column, disposition),
            )
        await steps.perform(
            "directory_search",
            partial(
                UserDirectoryProjection(session, self._search_indexer).remove_completely, user_id
            ),
        )
        await steps.perform("avatar", partial(remove_avatar, session, self._storage, user_id))
        # Written before the account row changes: a ledger entry for an account that is
        # still intact only makes the next run finish the job.
        await steps.perform(
            "ledger",
            partial(
                record_erasure,
                self._storage,
                user_id,
                delete_authored_content=steps.run.delete_authored_content,
            ),
        )
        await self._erase_identity(steps, settled=settled)

    async def _erase_identity(self, steps: RecordedSteps, *, settled: bool) -> None:
        """The address goes once every step that searches by it is done, whatever else is open."""
        session, user_id = self._session, steps.run.user_id
        if steps.is_done(IDENTITY_STEP):
            return
        # The agents eraser takes the address out of transcripts. Where it is still open, it could
        # not find the address any more once the account has lost it.
        if not settled and not await steps.perform(
            _TRANSCRIPTS_STEP, partial(self._redact_transcripts, user_id)
        ):
            return
        user = (
            await session.execute(select(User.email, User.email_verified).where(User.id == user_id))
        ).one()
        for key, erase in (
            (_ADDRESSES_STEP, stage_address_removal),
            (_AUDIT_STEP, redact_audit_trail),
        ):
            await steps.perform(
                key,
                partial(erase, session, user_id, user.email, address_verified=user.email_verified),
            )
        if steps.is_done(_ADDRESSES_STEP) and steps.is_done(_AUDIT_STEP):
            await steps.perform(
                IDENTITY_STEP, partial(stage_identity_removal, session, steps.run.id, user_id)
            )

    async def _redact_transcripts(self, user_id: UUID) -> None:
        organization_ids = (
            await self._session.scalars(
                select(OrganizationMember.organization_id).where(
                    OrganizationMember.user_id == user_id
                )
            )
        ).all()
        for organization_id in organization_ids:
            await TranscriptRedaction(self._session, organization_id, user_id).run()

    async def _finish(self, run: ErasureRun) -> None:
        deletion = (
            await self._session.execute(
                select(AccountDeletion)
                .where(AccountDeletion.id == run.id)
                .with_for_update()
                .execution_options(populate_existing=True)
            )
        ).scalar_one()
        user = await lock_account(self._session, run.user_id)
        if user.erased_at is None:
            scrub_account(user)
            self._session.add(user)
            await write_audit_event(
                self._session,
                organization_id=None,
                actor_user_id=deletion.requested_by_user_id,
                action=Action.USER_DELETED,
                resource_type=AuditResourceType.USER,
                resource_id=user.id,
                details={
                    "deletion_id": str(deletion.id),
                    "origin": deletion.origin.value,
                    "requested_at": deletion.requested_at.isoformat(),
                },
            )
        deletion.status = AccountDeletionStatus.COMPLETED
        deletion.completed_at = datetime.now(UTC)
        clear_hold(deletion)
        self._session.add(deletion)
        await self._session.flush()
        # The finished row outlives the person, so it keeps ids and timestamps only. Requests the
        # person or an operator cancelled earlier may carry a written reason too.
        await self._session.execute(
            update(AccountDeletion)
            .where(AccountDeletion.user_id == run.user_id)
            .values(
                reason=None,
                last_error=None,
                progress={},
                deleted_organization_ids=[],
                held_at=None,
                held_by_user_id=None,
                hold_reason=None,
            )
            .execution_options(synchronize_session=False)
        )
        await self._session.commit()

    async def _forget_cached(self, user_id: UUID) -> None:
        await invalidate_user_profile(user_id)
        await cache_invalidate_by_tag(f"user:{user_id}")

    async def _record_failure(self, deletion_id: UUID, failure: StepFailure) -> None:
        """Without this the row would not say why it is still open; the log says it either way."""
        try:
            async with asyncio.timeout(_FAILURE_RECORD_TIMEOUT_SECONDS):
                await reset_session(self._session)
                await self._session.execute(
                    update(AccountDeletion)
                    .where(AccountDeletion.id == deletion_id)
                    .values(last_error=failure.summary)
                    .execution_options(synchronize_session=False)
                )
                await self._session.commit()
        except Exception as exc:
            logger.warning(
                "could not record the erasure failure",
                deletion_id=str(deletion_id),
                **failure_fields(exc),
            )


def _most_telling(failures: list[StepFailure]) -> StepFailure:
    """A step that merely waits explains the state only when nothing really failed."""
    return next((failure for failure in failures if not failure.only_waits), failures[0])
