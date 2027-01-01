"""The hourly account deletion run: what it starts, what it leaves, and what it reports."""

from collections.abc import AsyncIterator, Callable
from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest
import pytest_asyncio
from sqlalchemy import text, update

from uniffy.core.models.login.account_deletion import AccountDeletion, AccountDeletionStatus
from uniffy.core.realtime.buffer import UPDATE_BUFFER_CTX_KEY, UpdateBuffer
from uniffy.core.search import SEARCH_INDEXER_CTX_KEY
from uniffy.core.storage import OBJECT_STORAGE_CTX_KEY
from uniffy.core.types import generate_id
from uniffy.core.users.erasure import register_organization_eraser
from uniffy.domains.calls.channels import CallsLifecycle
from uniffy.domains.calls.lifecycle import CALL_LIFECYCLE_CTX_KEY
from uniffy.domains.organizations import purge
from uniffy.domains.users.erasure.ledger import record_cancellation
from uniffy.domains.users.erasure.metrics import (
    ERASURE_STEP_FAILURES,
    ERASURES_OVERDUE,
    OLDEST_OVERDUE_ERASURE_AGE,
)
from uniffy.domains.users.jobs import jobs, reminders
from uniffy.infrastructure.database import close_db, init_db, open_session
from uniffy.infrastructure.database import session as database_module
from uniffy.infrastructure.database.session import allow_long_statements, open_maintenance_session
from uniffy.tests.integration.access.account_erasures import (
    GRACE_ENV,
    OUTAGE,
    SentMail,
    load_deletion,
    load_user,
    schedule,
)
from uniffy.tests.integration.access.account_erasures import account_mail as account_mail
from uniffy.tests.integration.access.account_erasures import accounts as accounts
from uniffy.tests.integration.access.account_erasures import domain_erasers as domain_erasers
from uniffy.tests.integration.access.recording_search import recording_indexer
from uniffy.tests.integration.access.recording_storage import RecordingStorage

pytestmark = pytest.mark.asyncio(loop_scope="session")

_PROBE = "probe"
_REMINDER_MAIL = "auth/account_deletion_reminder"
_LONG_AGO = datetime(2001, 1, 1, tzinfo=UTC)
# The driver gives up after this; the statements below take longer.
_COMMAND_TIMEOUT_SECONDS = 1
_SLOW_STATEMENT = "SELECT pg_sleep(1.5)"


class _LostStorage(RecordingStorage):
    async def download_bytes(self, key: str) -> bytes:
        raise ConnectionError(OUTAGE)

    async def iter_keys(self, prefix: str) -> AsyncIterator[str]:
        raise ConnectionError(OUTAGE)
        yield prefix


def _context(storage: RecordingStorage | None = None) -> dict[str, object]:
    return {
        OBJECT_STORAGE_CTX_KEY: storage or RecordingStorage(),
        SEARCH_INDEXER_CTX_KEY: recording_indexer(),
        CALL_LIFECYCLE_CTX_KEY: CallsLifecycle(open_session),
        UPDATE_BUFFER_CTX_KEY: UpdateBuffer(),
    }


@pytest.fixture
def own_requests(access, monkeypatch: pytest.MonkeyPatch) -> set[UUID]:
    """The run shares its database with other work, so it only gets to see these requests."""
    mine: set[UUID] = set()
    due_batch = jobs._due_batch

    async def only_mine(attempted: set[UUID], *, only_started: bool) -> list[UUID]:
        due = await due_batch(attempted, only_started=only_started)
        return [deletion_id for deletion_id in due if deletion_id in mine]

    async def none() -> int:
        return 0

    monkeypatch.setattr(jobs, "_due_batch", only_mine)
    monkeypatch.setattr(jobs, "send_reminders", none)
    monkeypatch.setattr(jobs, "_LOCK_KEY", f"test:{generate_id()}")
    return mine


async def _due(session, user_id: UUID, **values: object) -> UUID:
    """Older than anything else in the queue, so it is always in the first batch."""
    deletion = await schedule(session, user_id)
    await session.execute(
        update(AccountDeletion)
        .where(AccountDeletion.id == deletion.id)
        .values(scheduled_for=_LONG_AGO, **values)
    )
    await session.commit()
    return deletion.id


def _failing(name: str = _PROBE) -> None:
    async def fail(session, scope, services) -> None:
        raise RuntimeError(OUTAGE)

    register_organization_eraser(name, fail)


class TestRun:
    async def test_a_failure_shows_in_the_result_and_the_metrics(
        self, session, access, accounts, own_requests
    ) -> None:
        own_requests.add(await _due(session, access.member_id))
        _failing()
        failures = ERASURE_STEP_FAILURES.labels(step=_PROBE)
        before = failures._value.get()

        result = await jobs.process_account_deletions(_context())

        assert (result["status"], result["erased"], result["failed"]) == ("incomplete", 0, 1)
        assert result["overdue"] >= 1
        assert failures._value.get() == before + 1
        assert ERASURES_OVERDUE._value.get() == result["overdue"]
        years = (datetime.now(UTC) - _LONG_AGO).total_seconds()
        assert OLDEST_OVERDUE_ERASURE_AGE._value.get() == pytest.approx(years, abs=600)

    async def test_a_clean_run_reports_success(
        self, session, access, accounts, own_requests
    ) -> None:
        own_requests.add(await _due(session, access.member_id))

        result = await jobs.process_account_deletions(_context())

        assert (result["status"], result["erased"], result["failed"]) == ("success", 1, 0)
        assert (await load_user(session, access.member_id)).erased_at is not None

    async def test_a_withdrawn_request_from_a_backup_is_cancelled_before_anything_is_erased(
        self, session, access, accounts, own_requests
    ) -> None:
        deletion_id = await _due(session, access.member_id)
        own_requests.add(deletion_id)
        storage = RecordingStorage()
        await record_cancellation(storage, deletion_id, cancelled_at=None)

        result = await jobs.process_account_deletions(_context(storage))

        assert (result["cancelled"], result["erased"]) == (1, 0)
        account = await load_user(session, access.member_id)
        assert (account.erased_at, account.is_active) == (None, True)

    async def test_without_a_ledger_only_started_erasures_go_on(
        self, session, access, accounts, own_requests
    ) -> None:
        waiting = await _due(session, access.member_id)
        started = await _due(session, access.outsider_id, status=AccountDeletionStatus.ERASING)
        own_requests |= {waiting, started}

        result = await jobs.process_account_deletions(_context(_LostStorage()))

        assert (result["status"], result["ledger_read"]) == ("incomplete", False)
        # The waiting one was not even tried.
        assert (result["erased"], result["failed"]) == (1, 0)
        assert (await load_deletion(session, waiting)).status is AccountDeletionStatus.PENDING
        assert (await load_deletion(session, started)).status is AccountDeletionStatus.COMPLETED


class TestHeldRequest:
    async def test_the_worker_never_starts_it(self, session, access, accounts, own_requests) -> None:
        held = await _due(session, access.member_id, held_at=datetime.now(UTC))
        own_requests.add(held)

        assert held not in await jobs._due_batch(set(), only_started=False)
        assert await jobs._erase_one(_context(), held) is False

        assert (await load_deletion(session, held)).status is AccountDeletionStatus.PENDING
        assert (await load_user(session, access.member_id)).hashed_password is not None

    async def test_it_is_not_overdue(self, session, access, accounts) -> None:
        deletion_id = await _due(session, access.member_id)
        overdue = await jobs._publish_overdue()
        assert OLDEST_OVERDUE_ERASURE_AGE._value.get() > timedelta(days=365).total_seconds()

        await session.execute(
            update(AccountDeletion)
            .where(AccountDeletion.id == deletion_id)
            .values(held_at=datetime.now(UTC))
        )
        await session.commit()

        assert overdue >= 1
        await jobs._publish_overdue()
        assert OLDEST_OVERDUE_ERASURE_AGE._value.get() < timedelta(days=365).total_seconds()

    async def test_nobody_is_reminded_of_a_date_that_does_not_apply(
        self, session, access, accounts, account_mail: SentMail, monkeypatch
    ) -> None:
        monkeypatch.setenv(GRACE_ENV, "7")
        emails = {}
        for user_id, held_at in ((access.member_id, None), (access.peer_id, datetime.now(UTC))):
            emails[user_id] = (await load_user(session, user_id)).email
            deletion = await schedule(session, user_id)
            await session.execute(
                update(AccountDeletion)
                .where(AccountDeletion.id == deletion.id)
                .values(
                    requested_at=datetime.now(UTC) - timedelta(days=5),
                    scheduled_for=datetime.now(UTC) + timedelta(days=2),
                    held_at=held_at,
                )
            )
        await session.commit()

        await reminders.send_reminders()

        reminded = account_mail.to(_REMINDER_MAIL)
        assert emails[access.member_id] in reminded
        assert emails[access.peer_id] not in reminded


@pytest_asyncio.fixture(loop_scope="session")
async def impatient_driver(accounts, monkeypatch: pytest.MonkeyPatch) -> AsyncIterator[None]:
    """The whole process on a driver that `UNIFFY_POSTGRES_COMMAND_TIMEOUT_SECONDS` makes give up after a second."""
    with monkeypatch.context() as patch:
        patch.setenv("UNIFFY_POSTGRES_COMMAND_TIMEOUT_SECONDS", str(_COMMAND_TIMEOUT_SECONDS))
        patch.setattr(database_module, "_engine", None)
        patch.setattr(database_module, "_async_session_maker", None)
        await init_db()
        try:
            yield
        finally:
            await close_db()


class TestLongStatements:
    async def test_the_pooled_driver_gives_up_whatever_the_server_allows(
        self, impatient_driver
    ) -> None:
        async with open_session() as pooled:
            await allow_long_statements(pooled)
            with pytest.raises(TimeoutError):
                await pooled.execute(text(_SLOW_STATEMENT))

    async def test_an_erasure_step_outlasts_the_driver_timeout(
        self, session, access, accounts, impatient_driver
    ) -> None:
        async def slow(own_session, scope, services) -> None:
            await allow_long_statements(own_session)
            await own_session.execute(text(_SLOW_STATEMENT))

        register_organization_eraser(_PROBE, slow)
        deletion_id = await _due(session, access.member_id)

        assert await jobs._erase_one(_context(), deletion_id) is True

    async def test_a_purge_of_a_large_table_outlasts_the_driver_timeout(
        self, session, access, accounts, impatient_driver, monkeypatch
    ) -> None:
        plan: Callable[[], list[purge.PurgeStep]] = purge.build_purge_plan
        monkeypatch.setattr(
            purge,
            "build_purge_plan",
            lambda: [
                purge.PurgeStep(
                    table="login_organizations",
                    statement=(
                        f"UPDATE login_organizations SET name = name FROM ({_SLOW_STATEMENT})"
                        " AS slow WHERE id = :organization_id"
                    ),
                ),
                *plan(),
            ],
        )
        deletion_id = await _due(session, access.outsider_id)

        assert await jobs._erase_one(_context(), deletion_id) is True

    async def test_an_ordinary_statement_is_still_bounded_by_the_server(
        self, accounts, monkeypatch
    ) -> None:
        monkeypatch.setenv("UNIFFY_POSTGRES_STATEMENT_TIMEOUT_MS", "200")
        async with open_maintenance_session() as own_session:
            with pytest.raises(Exception, match="statement timeout"):
                await own_session.execute(text(_SLOW_STATEMENT))
