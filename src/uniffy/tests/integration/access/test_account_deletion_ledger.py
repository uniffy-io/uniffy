"""What the deletion ledger brings back after a database backup was restored, on real rows."""

from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest
from sqlalchemy import delete, select, text, update

from uniffy.core.audit.actions import Action
from uniffy.core.json_codec import loads
from uniffy.core.models.audit.event import AuditEvent
from uniffy.core.models.login.account_deletion import (
    AccountDeletion,
    AccountDeletionOrigin,
    AccountDeletionStatus,
)
from uniffy.core.models.login.user import User
from uniffy.domains.calls.channels import CallsLifecycle
from uniffy.domains.users.deletion.holds import hold_account_deletion, release_account_deletion
from uniffy.domains.users.deletion.mail import CANCELLED_TEMPLATE
from uniffy.domains.users.deletion.operations import AccountDeletionOperations
from uniffy.domains.users.erasure.ledger import read_ledger
from uniffy.domains.users.erasure.restore import LedgerOutcome, reconcile_with_ledger
from uniffy.infrastructure.database import open_session
from uniffy.tests.integration.access.account_erasures import (
    GRACE_ENV,
    OUTAGE,
    SentMail,
    erasure,
    load_deletion,
    load_user,
    schedule,
)
from uniffy.tests.integration.access.account_erasures import account_mail as account_mail
from uniffy.tests.integration.access.account_erasures import accounts as accounts
from uniffy.tests.integration.access.account_erasures import domain_erasers as domain_erasers
from uniffy.tests.integration.access.recording_storage import RecordingStorage

pytestmark = pytest.mark.asyncio(loop_scope="session")

_NO_ANSWER = "cancellation_check: ConnectionError"
_IDENTITY_COLUMNS = ("email", "username", "full_name", "hashed_password", "email_verified")


class _LostStorage(RecordingStorage):
    async def download_bytes(self, key: str) -> bytes:
        raise ConnectionError(OUTAGE)

    async def iter_keys(self, prefix: str) -> AsyncIterator[str]:
        raise ConnectionError(OUTAGE)
        yield prefix


async def _reconcile(session, storage: RecordingStorage) -> LedgerOutcome:
    return await reconcile_with_ledger(session, storage, call_lifecycle=CallsLifecycle(open_session))


async def _cancel(session, user_id: UUID) -> None:
    await AccountDeletionOperations(session, CallsLifecycle(open_session)).cancel(
        user_id, actor_user_id=user_id, by_operator=False
    )


async def _deletions_of(session, user_id: UUID) -> list[AccountDeletion]:
    return list(
        (
            await session.execute(
                select(AccountDeletion)
                .where(AccountDeletion.user_id == user_id)
                .order_by(AccountDeletion.requested_at)
                .execution_options(populate_existing=True)
            )
        )
        .scalars()
        .all()
    )


async def _bring_back_request(session, deletion: AccountDeletion, *, due: bool = True) -> None:
    """The rows as a backup taken before the cancellation holds them."""
    scheduled_for = datetime.now(UTC) + timedelta(days=-1 if due else 5)
    await session.execute(
        update(AccountDeletion)
        .where(AccountDeletion.id == deletion.id)
        .values(
            status=AccountDeletionStatus.PENDING,
            cancelled_at=None,
            cancelled_by_user_id=None,
            scheduled_for=scheduled_for,
        )
    )
    await session.execute(update(User).where(User.id == deletion.user_id).values(is_active=False))
    await session.commit()


async def _identity(session, user_id: UUID) -> dict[str, object]:
    account = await load_user(session, user_id)
    return {column: getattr(account, column) for column in _IDENTITY_COLUMNS}


async def _bring_back_account(session, user_id: UUID, identity: dict[str, object]) -> None:
    await session.execute(
        update(User).where(User.id == user_id).values(**identity, is_active=True, erased_at=None)
    )
    await session.commit()


async def _forget_requests(session, user_id: UUID) -> None:
    await session.execute(delete(AccountDeletion).where(AccountDeletion.user_id == user_id))
    await session.commit()


async def _forget_holds(session, user_id: UUID) -> None:
    """The rows as a backup taken before the hold has them."""
    await session.execute(
        update(AccountDeletion)
        .where(AccountDeletion.user_id == user_id)
        .values(held_at=None, held_by_user_id=None, hold_reason=None)
    )
    await session.execute(text("SET LOCAL uniffy.audit_maintenance = 'on'"))
    await session.execute(
        delete(AuditEvent).where(
            AuditEvent.resource_id == user_id, AuditEvent.action == Action.USER_DELETION_HELD
        )
    )
    await session.commit()


class TestCancelledRequest:
    async def _cancelled(self, session, access, monkeypatch, storage) -> AccountDeletion:
        monkeypatch.setenv(GRACE_ENV, "7")
        deletion = await schedule(session, access.member_id)
        await _reconcile(session, storage)
        await _cancel(session, access.member_id)
        await _reconcile(session, storage)
        return deletion

    async def test_a_due_erasure_restores_the_account_instead(
        self, session, access, accounts, monkeypatch
    ) -> None:
        storage = RecordingStorage()
        deletion = await self._cancelled(session, access, monkeypatch, storage)
        await _bring_back_request(session, deletion)

        assert await erasure(session, storage).run(deletion.id) is False

        account = await load_user(session, access.member_id)
        assert account.erased_at is None
        assert account.is_active is True
        assert account.hashed_password is not None
        cancelled = await load_deletion(session, deletion.id)
        assert cancelled.status is AccountDeletionStatus.CANCELLED

    async def test_repeating_a_cancellation_tells_nobody_and_blames_no_operator(
        self, session, access, accounts, account_mail, monkeypatch
    ) -> None:
        storage = RecordingStorage()
        deletion = await self._cancelled(session, access, monkeypatch, storage)
        assert len(account_mail.to(CANCELLED_TEMPLATE)) == 1
        await _bring_back_request(session, deletion)

        await erasure(session, storage).run(deletion.id)

        assert len(account_mail.to(CANCELLED_TEMPLATE)) == 1
        records = (
            await session.scalars(
                select(AuditEvent.details).where(
                    AuditEvent.organization_id.is_(None),
                    AuditEvent.resource_id == access.member_id,
                    AuditEvent.action == Action.USER_DELETION_CANCELLED,
                )
            )
        ).all()
        assert sorted(record["repeated_after_restore"] for record in records) == [False, True]
        assert not any(record["by_operator"] for record in records)

    async def test_an_account_locked_again_does_not_wait_for_its_date(
        self, session, access, accounts, monkeypatch
    ) -> None:
        storage = RecordingStorage()
        deletion = await self._cancelled(session, access, monkeypatch, storage)
        await _bring_back_request(session, deletion, due=False)

        assert await _reconcile(session, storage) == LedgerOutcome(cancelled=1)

        assert (await load_user(session, access.member_id)).is_active is True
        assert await _reconcile(session, storage) == LedgerOutcome()

    async def test_a_later_request_that_was_carried_out_wins(
        self, session, access, accounts, account_mail: SentMail, monkeypatch
    ) -> None:
        storage = RecordingStorage()
        identity = await _identity(session, access.member_id)
        first = await self._cancelled(session, access, monkeypatch, storage)
        monkeypatch.setenv(GRACE_ENV, "0")
        second = await schedule(session, access.member_id)
        assert await erasure(session, storage).run(second.id) is True
        await session.execute(delete(AccountDeletion).where(AccountDeletion.id == second.id))
        await _bring_back_account(session, access.member_id, identity)
        await _bring_back_request(session, first)
        account_mail.messages.clear()

        assert await _reconcile(session, storage) == LedgerOutcome(reapplied=1)
        assert await erasure(session, storage).run(first.id) is True

        assert (await load_user(session, access.member_id)).erased_at is not None
        assert account_mail.to("auth/account_deletion_cancelled") == []


class TestErasedAccount:
    async def test_an_account_that_comes_back_intact_is_erased_again(
        self, session, access, accounts
    ) -> None:
        storage = RecordingStorage()
        identity = await _identity(session, access.member_id)
        deletion = await schedule(session, access.member_id, delete_authored_content=True)
        await erasure(session, storage).run(deletion.id)
        assert (await read_ledger(storage)).erased_accounts == {access.member_id}
        await _forget_requests(session, access.member_id)
        await _bring_back_account(session, access.member_id, identity)

        assert await _reconcile(session, storage) == LedgerOutcome(reapplied=1)

        (rescheduled,) = await _deletions_of(session, access.member_id)
        assert rescheduled.was_active is False
        assert rescheduled.delete_authored_content is True
        assert (await load_user(session, access.member_id)).is_active is False
        assert await erasure(session, storage).run(rescheduled.id) is True
        assert (await load_user(session, access.member_id)).erased_at is not None
        assert await _reconcile(session, storage) == LedgerOutcome()

    async def test_a_held_one_is_rescheduled_once(self, session, access, accounts) -> None:
        storage = RecordingStorage()
        identity = await _identity(session, access.member_id)
        deletion = await schedule(session, access.member_id)
        await erasure(session, storage).run(deletion.id)
        await _forget_requests(session, access.member_id)
        await _bring_back_account(session, access.member_id, identity)
        await _reconcile(session, storage)
        await session.execute(
            update(AccountDeletion)
            .where(AccountDeletion.user_id == access.member_id)
            .values(held_at=datetime.now(UTC))
        )
        await session.commit()

        assert await _reconcile(session, storage) == LedgerOutcome()


class TestLostRequest:
    async def test_it_comes_back_with_its_original_date(
        self, session, access, accounts, monkeypatch
    ) -> None:
        monkeypatch.setenv(GRACE_ENV, "7")
        storage = RecordingStorage()
        lost = await schedule(session, access.member_id, delete_authored_content=True)
        original = (lost.id, lost.requested_at, lost.scheduled_for)
        await _reconcile(session, storage)
        await _forget_requests(session, access.member_id)
        await session.execute(update(User).where(User.id == access.member_id).values(is_active=True))
        await session.commit()

        assert await _reconcile(session, storage) == LedgerOutcome(recreated=1)

        (request,) = await _deletions_of(session, access.member_id)
        assert (request.id, request.requested_at, request.scheduled_for) == original
        assert request.status is AccountDeletionStatus.PENDING
        assert request.origin is AccountDeletionOrigin.SELF
        assert request.was_active is True
        assert request.delete_authored_content is True
        assert (await load_user(session, access.member_id)).is_active is False
        assert await _reconcile(session, storage) == LedgerOutcome()

    async def test_a_date_that_passed_meanwhile_becomes_today(
        self, session, access, accounts
    ) -> None:
        storage = RecordingStorage()
        await schedule(session, access.member_id)
        await session.execute(
            update(AccountDeletion)
            .where(AccountDeletion.user_id == access.member_id)
            .values(scheduled_for=datetime.now(UTC) - timedelta(days=3))
        )
        await session.commit()
        await _reconcile(session, storage)
        await _forget_requests(session, access.member_id)
        before = datetime.now(UTC)

        assert await _reconcile(session, storage) == LedgerOutcome(recreated=1)

        (request,) = await _deletions_of(session, access.member_id)
        assert request.scheduled_for >= before

    async def test_a_newer_request_stands(self, session, access, accounts, monkeypatch) -> None:
        monkeypatch.setenv(GRACE_ENV, "7")
        storage = RecordingStorage()
        await schedule(session, access.member_id)
        await _reconcile(session, storage)
        await _forget_requests(session, access.member_id)
        await session.execute(update(User).where(User.id == access.member_id).values(is_active=True))
        await session.commit()
        newer = await schedule(session, access.member_id)

        assert await _reconcile(session, storage) == LedgerOutcome()

        assert [request.id for request in await _deletions_of(session, access.member_id)] == [
            newer.id
        ]


class TestLostHold:
    async def _held(self, session, access, monkeypatch, storage) -> AccountDeletion:
        monkeypatch.setenv(GRACE_ENV, "7")
        deletion = await schedule(session, access.member_id)
        await hold_account_deletion(
            session, access.member_id, operator_user_id=access.admin_id, reason="Case 4711"
        )
        await _reconcile(session, storage)
        return deletion

    async def test_a_request_from_before_the_backup_is_recreated_on_hold(
        self, session, access, accounts, monkeypatch
    ) -> None:
        storage = RecordingStorage()
        deletion = await self._held(session, access, monkeypatch, storage)
        assert "Case 4711" not in repr(storage.objects)
        await _forget_holds(session, access.member_id)
        await _forget_requests(session, access.member_id)

        assert await _reconcile(session, storage) == LedgerOutcome(recreated=1, held=1)

        (row,) = await _deletions_of(session, access.member_id)
        assert row.id == deletion.id
        assert row.held_at is not None

    async def test_a_hold_placed_after_the_backup_comes_back(
        self, session, access, accounts, monkeypatch
    ) -> None:
        storage = RecordingStorage()
        deletion = await self._held(session, access, monkeypatch, storage)
        await _forget_holds(session, access.member_id)
        await _bring_back_request(session, deletion)

        assert await _reconcile(session, storage) == LedgerOutcome(held=1)
        assert await erasure(session, storage).run(deletion.id) is False

    async def test_a_released_hold_stays_released(
        self, session, access, accounts, monkeypatch
    ) -> None:
        storage = RecordingStorage()
        deletion = await self._held(session, access, monkeypatch, storage)
        await release_account_deletion(
            session, access.member_id, operator_user_id=access.admin_id, reason="Case closed"
        )

        assert await _reconcile(session, storage) == LedgerOutcome()

        assert (await load_deletion(session, deletion.id)).held_at is None
        assert (await read_ledger(storage)).held_requests == frozenset()


class TestRecords:
    async def test_they_name_nobody_and_leave_with_the_request(
        self, session, access, accounts, monkeypatch
    ) -> None:
        monkeypatch.setenv(GRACE_ENV, "7")
        storage = RecordingStorage()
        account = await load_user(session, access.member_id)
        private = (account.email, account.username, account.full_name)
        deletion = await schedule(session, access.member_id)

        await _reconcile(session, storage)

        assert deletion.id in (await read_ledger(storage)).open_requests
        mine = [
            entry for entry in storage.objects.values() if str(access.member_id).encode() in entry
        ]
        assert mine
        assert all(value.encode() not in entry for entry in mine for value in private)
        await _cancel(session, access.member_id)
        await _reconcile(session, storage)
        ledger = await read_ledger(storage)
        assert deletion.id in ledger.cancelled_requests
        assert deletion.id not in ledger.open_requests

    async def test_a_replaced_store_learns_of_past_erasures_again(
        self, session, access, accounts
    ) -> None:
        deletion = await schedule(session, access.member_id)
        await erasure(session).run(deletion.id)
        completed_at = (await load_deletion(session, deletion.id)).completed_at
        storage = RecordingStorage()

        await _reconcile(session, storage)

        assert access.member_id in (await read_ledger(storage)).erased_accounts
        (entry,) = [
            loads(value)
            for key, value in storage.objects.items()
            if key.endswith(f"{access.member_id}.json")
        ]
        assert datetime.fromisoformat(entry["erased_at"]) == completed_at


class TestUnreachableStore:
    async def test_no_erasure_starts_without_an_answer(self, session, access, accounts) -> None:
        deletion = await schedule(session, access.member_id)

        with pytest.raises(ConnectionError):
            await erasure(session, _LostStorage()).run(deletion.id)

        account = await load_user(session, access.member_id)
        assert account.erased_at is None
        assert account.hashed_password is not None
        waiting = await load_deletion(session, deletion.id)
        assert waiting.status is AccountDeletionStatus.PENDING
        assert waiting.last_error == _NO_ANSWER

    async def test_a_ledger_that_cannot_be_listed_changes_nothing(
        self, session, access, accounts
    ) -> None:
        deletion = await schedule(session, access.member_id)

        with pytest.raises(ConnectionError):
            await _reconcile(session, _LostStorage())

        assert (await load_deletion(session, deletion.id)).status is AccountDeletionStatus.PENDING
