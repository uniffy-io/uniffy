"""Operators deleting, holding and following someone else's account on real rows."""

from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock, MagicMock
from uuid import UUID

import pyotp
import pytest
from sqlalchemy import delete, select, update
from uniffy_proto.superadmin.v1.system_directory_pb import (
    HoldUserDeletionRequest,
    ReleaseUserDeletionRequest,
)

from uniffy.core.audit.actions import Action
from uniffy.core.errors import (
    FailedPreconditionError,
    NotFoundError,
    PermissionDeniedError,
    ValidationError,
)
from uniffy.core.jobs import JobRef
from uniffy.core.models.audit.event import AuditEvent
from uniffy.core.models.login.account_deletion import (
    AccountDeletion,
    AccountDeletionOrigin,
    AccountDeletionStatus,
)
from uniffy.core.models.login.user import User
from uniffy.core.models.login.user_mfa import UserMfa
from uniffy.domains.auth.errors import (
    AuthenticationError,
    ReauthenticationFailedError,
    SecondFactorRequiredError,
)
from uniffy.domains.auth.mfa import operations as mfa_module
from uniffy.domains.auth.types import AccountDeletionPending
from uniffy.domains.calls.channels import CallsLifecycle
from uniffy.domains.platform.directory import handlers as directory_handlers
from uniffy.domains.platform.directory.converters import user_summary_to_proto
from uniffy.domains.platform.directory.deletions import PlatformAccountDeletionOperations
from uniffy.domains.platform.directory.operations import PlatformDirectoryOperations
from uniffy.domains.platform.directory.service import SystemUsersServiceImpl
from uniffy.domains.users.deletion.errors import (
    AccountDeletionNotCancellableError,
    AccountErasureStartedError,
)
from uniffy.domains.users.jobs.contracts import ERASE_DUE_ACCOUNTS
from uniffy.infrastructure.database import open_session
from uniffy.tests.integration.access.account_deletions import (
    _DEACTIVATED,
    _OPERATOR_REASON,
    _PASSWORD,
    _audit_count,
    _deletions,
    _email,
    _login,
    _ops,
    _request,
    _user,
)
from uniffy.tests.integration.access.account_deletions import accounts as accounts
from uniffy.tests.integration.access.calls import _make_system_admin

pytestmark = pytest.mark.asyncio(loop_scope="session")

_HOLD_REASON = "Court order 12-345"
_LAST_FAILURE = "audit: TimeoutError"


def _platform(session) -> PlatformAccountDeletionOperations:
    return PlatformAccountDeletionOperations(session, CallsLifecycle(open_session))


def _directory(session) -> PlatformDirectoryOperations:
    return PlatformDirectoryOperations(session, CallsLifecycle(open_session))


class TestScheduling:
    async def test_an_operator_schedules_and_cancels_for_someone_else(
        self, session, access, accounts
    ) -> None:
        await _make_system_admin(session, access.admin_id)
        platform = _platform(session)

        scheduled = await platform.schedule_user_deletion(
            user_id=access.admin_id,
            target_user_id=access.member_id,
            reason=_OPERATOR_REASON,
            skip_grace=False,
            delete_authored_content=True,
        )

        (deletion,) = await _deletions(session, access.member_id)
        assert scheduled.summary.is_active is False
        assert scheduled.summary.deletion is not None
        assert scheduled.summary.deletion.scheduled_for == deletion.scheduled_for
        assert deletion.origin is AccountDeletionOrigin.OPERATOR
        assert deletion.requested_by_user_id == access.admin_id
        assert deletion.reason == _OPERATOR_REASON
        assert deletion.delete_authored_content is True

        cancelled = await platform.cancel_user_deletion(
            user_id=access.admin_id, target_user_id=access.member_id, reason="Changed their mind"
        )

        assert cancelled.summary.is_active is True
        assert cancelled.summary.deletion is None

    async def test_skipping_the_grace_period_makes_the_erasure_due_at_once(
        self, session, access, accounts
    ) -> None:
        await _make_system_admin(session, access.admin_id)

        await _platform(session).schedule_user_deletion(
            user_id=access.admin_id,
            target_user_id=access.member_id,
            reason=_OPERATOR_REASON,
            skip_grace=True,
            delete_authored_content=False,
            password=_PASSWORD,
        )

        (deletion,) = await _deletions(session, access.member_id)
        assert deletion.scheduled_for <= datetime.now(UTC)

    @pytest.mark.parametrize("password", [None, "", "not-the-operators-password"])
    async def test_skipping_the_grace_period_needs_the_operators_password(
        self, session, access, accounts, password
    ) -> None:
        await _make_system_admin(session, access.admin_id)

        with pytest.raises(ReauthenticationFailedError):
            await _platform(session).schedule_user_deletion(
                user_id=access.admin_id,
                target_user_id=access.member_id,
                reason=_OPERATOR_REASON,
                skip_grace=True,
                delete_authored_content=False,
                password=password,
            )
        await session.rollback()

        assert await _deletions(session, access.member_id) == []
        assert (await _user(session, access.member_id)).is_active is True

    async def test_an_operator_with_two_factor_skips_the_grace_period_only_with_a_code(
        self, session, access, accounts, monkeypatch
    ) -> None:
        await _make_system_admin(session, access.admin_id)
        secret = pyotp.random_base32()
        monkeypatch.setattr(mfa_module, "decrypt_totp_secret", AsyncMock(return_value=secret))
        session.add(
            UserMfa(user_id=access.admin_id, totp_secret_encrypted="test-secret", enabled=True)
        )
        await session.commit()
        platform = _platform(session)
        try:
            with pytest.raises(SecondFactorRequiredError):
                await platform.schedule_user_deletion(
                    user_id=access.admin_id,
                    target_user_id=access.member_id,
                    reason=_OPERATOR_REASON,
                    skip_grace=True,
                    delete_authored_content=False,
                    password=_PASSWORD,
                )
            await session.rollback()
            with pytest.raises(ReauthenticationFailedError):
                await platform.schedule_user_deletion(
                    user_id=access.admin_id,
                    target_user_id=access.member_id,
                    reason=_OPERATOR_REASON,
                    skip_grace=True,
                    delete_authored_content=False,
                    password=_PASSWORD,
                    second_factor_code="000000",
                )
            await session.rollback()
            assert await _deletions(session, access.member_id) == []

            await platform.schedule_user_deletion(
                user_id=access.admin_id,
                target_user_id=access.member_id,
                reason=_OPERATOR_REASON,
                skip_grace=True,
                delete_authored_content=False,
                password=_PASSWORD,
                second_factor_code=pyotp.TOTP(secret).now(),
            )

            (deletion,) = await _deletions(session, access.member_id)
            assert deletion.scheduled_for <= datetime.now(UTC)
        finally:
            await session.rollback()
            await session.execute(delete(UserMfa).where(UserMfa.user_id == access.admin_id))
            await session.commit()

    async def test_keeping_the_grace_period_asks_the_operator_for_nothing_more(
        self, session, access, accounts
    ) -> None:
        await _make_system_admin(session, access.admin_id)

        await _platform(session).schedule_user_deletion(
            user_id=access.admin_id,
            target_user_id=access.member_id,
            reason=_OPERATOR_REASON,
            skip_grace=False,
            delete_authored_content=False,
        )

        (deletion,) = await _deletions(session, access.member_id)
        assert deletion.scheduled_for > datetime.now(UTC)

    async def test_an_account_the_operator_had_deactivated_is_not_restored_by_signing_in(
        self, session, access, accounts
    ) -> None:
        await _make_system_admin(session, access.admin_id)
        await session.execute(
            update(User).where(User.id == access.member_id).values(is_active=False)
        )
        await session.commit()
        platform = _platform(session)
        await platform.schedule_user_deletion(
            user_id=access.admin_id,
            target_user_id=access.member_id,
            reason=_OPERATOR_REASON,
            skip_grace=False,
            delete_authored_content=False,
        )
        email = await _email(session, access.member_id)

        with pytest.raises(AuthenticationError) as refused:
            await _login(session).authenticate(email, _PASSWORD)
        assert str(refused.value) == _DEACTIVATED
        with pytest.raises(AccountDeletionNotCancellableError):
            await _ops(session).cancel(
                access.member_id, actor_user_id=access.member_id, by_operator=False
            )
        await session.rollback()

        await platform.cancel_user_deletion(
            user_id=access.admin_id, target_user_id=access.member_id, reason="Mistake"
        )

        assert (await _user(session, access.member_id)).is_active is False

    async def test_an_operator_cannot_reactivate_around_a_scheduled_deletion(
        self, session, access, accounts
    ) -> None:
        await _make_system_admin(session, access.admin_id)
        await _request(session, access.member_id)

        with pytest.raises(FailedPreconditionError):
            await _directory(session).update_user(
                user_id=access.admin_id,
                target_user_id=access.member_id,
                reason="Reactivate",
                is_active=True,
            )
        await session.rollback()

        assert (await _user(session, access.member_id)).is_active is False

    async def test_the_operator_role_cannot_be_given_to_an_account_awaiting_erasure(
        self, session, access, accounts
    ) -> None:
        await _make_system_admin(session, access.admin_id)
        await _request(session, access.member_id)

        with pytest.raises(FailedPreconditionError):
            await _directory(session).set_system_admin(
                user_id=access.admin_id,
                target_user_id=access.member_id,
                is_system_admin=True,
                reason=_OPERATOR_REASON,
            )
        await session.rollback()

        assert (await _user(session, access.member_id)).is_system_admin is False

    async def test_an_account_being_erased_cannot_be_reactivated(
        self, session, access, accounts
    ) -> None:
        await _make_system_admin(session, access.admin_id)
        deletion = await _request(session, access.member_id)
        await session.execute(
            update(AccountDeletion)
            .where(AccountDeletion.id == deletion.id)
            .values(status=AccountDeletionStatus.ERASING)
        )
        await session.commit()

        with pytest.raises(FailedPreconditionError):
            await _directory(session).update_user(
                user_id=access.admin_id,
                target_user_id=access.member_id,
                is_active=True,
                reason=_OPERATOR_REASON,
            )
        await session.rollback()

        assert (await _user(session, access.member_id)).is_active is False

    async def test_deactivating_a_scheduled_account_takes_away_the_restore_by_sign_in(
        self, session, access, accounts
    ) -> None:
        await _make_system_admin(session, access.admin_id)
        await _request(session, access.member_id)
        email = await _email(session, access.member_id)

        await _directory(session).update_user(
            user_id=access.admin_id,
            target_user_id=access.member_id,
            is_active=False,
            reason=_OPERATOR_REASON,
        )

        with pytest.raises(AuthenticationError) as refused:
            await _login(session).authenticate(email, _PASSWORD)
        assert str(refused.value) == _DEACTIVATED

    async def test_cancelling_without_a_scheduled_deletion_is_not_found(
        self, session, access, accounts
    ) -> None:
        with pytest.raises(NotFoundError):
            await _ops(session).cancel(
                access.member_id, actor_user_id=access.member_id, by_operator=False
            )


async def _hold(session, access, *, operator_id: UUID | None = None, reason: str = _HOLD_REASON):
    return await _platform(session).hold_user_deletion(
        user_id=operator_id or access.admin_id, target_user_id=access.member_id, reason=reason
    )


async def _release(session, access):
    return await _platform(session).release_user_deletion(
        user_id=access.admin_id, target_user_id=access.member_id, reason="Order lifted"
    )


async def _set(session, deletion_id: UUID, **values: object) -> None:
    await session.execute(
        update(AccountDeletion).where(AccountDeletion.id == deletion_id).values(**values)
    )
    await session.commit()


@pytest.fixture
def queued_erasures(accounts, monkeypatch) -> list[JobRef]:
    queued: list[JobRef] = []

    async def record(ref: JobRef, *args: object, **kwargs: object) -> None:
        queued.append(ref)

    monkeypatch.setattr("uniffy.domains.users.deletion.operations.enqueue_job_reconnecting", record)
    return queued


class TestHold:
    async def test_a_hold_is_recorded_once_with_its_first_reason(
        self, session, access, accounts
    ) -> None:
        await _make_system_admin(session, access.admin_id)
        await _request(session, access.member_id)

        held = await _hold(session, access)
        again = await _hold(session, access, reason="Another reason")

        (deletion,) = await _deletions(session, access.member_id)
        assert deletion.status is AccountDeletionStatus.PENDING
        assert deletion.held_at is not None
        assert deletion.held_by_user_id == access.admin_id
        assert deletion.hold_reason == _HOLD_REASON
        assert held.summary.deletion is not None and again.summary.deletion is not None
        assert held.summary.deletion.held_at == again.summary.deletion.held_at == deletion.held_at
        assert again.summary.deletion.hold_reason == _HOLD_REASON
        (event,) = await session.scalars(
            select(AuditEvent).where(
                AuditEvent.resource_id == access.member_id,
                AuditEvent.action == Action.USER_DELETION_HELD,
            )
        )
        assert event.actor_user_id == access.admin_id
        assert event.organization_id is None
        assert event.details["reason"] == _HOLD_REASON

    async def test_only_a_system_admin_holds_and_never_their_own_deletion(
        self, session, access, accounts
    ) -> None:
        await _make_system_admin(session, access.admin_id)
        await _request(session, access.member_id)

        with pytest.raises(PermissionDeniedError):
            await _hold(session, access, operator_id=access.peer_id)
        await session.rollback()
        await _make_system_admin(session, access.member_id)
        with pytest.raises(PermissionDeniedError):
            await _hold(session, access, operator_id=access.member_id)
        with pytest.raises(PermissionDeniedError):
            await _platform(session).release_user_deletion(
                user_id=access.member_id, target_user_id=access.member_id, reason=_HOLD_REASON
            )
        await session.rollback()

        (deletion,) = await _deletions(session, access.member_id)
        assert deletion.held_at is None

    async def test_a_hold_and_a_release_need_a_reason(self, session, access, accounts) -> None:
        await _make_system_admin(session, access.admin_id)
        await _request(session, access.member_id)

        with pytest.raises(ValidationError):
            await _hold(session, access, reason="  ")
        with pytest.raises(ValidationError):
            await _platform(session).release_user_deletion(
                user_id=access.admin_id, target_user_id=access.member_id, reason=""
            )

    async def test_an_erasure_that_started_can_be_neither_held_nor_released(
        self, session, access, accounts
    ) -> None:
        await _make_system_admin(session, access.admin_id)
        deletion = await _request(session, access.member_id)
        await _set(session, deletion.id, status=AccountDeletionStatus.ERASING)

        with pytest.raises(AccountErasureStartedError):
            await _hold(session, access)
        await session.rollback()
        with pytest.raises(AccountErasureStartedError):
            await _release(session, access)
        await session.rollback()

        assert await _audit_count(session, access.member_id, Action.USER_DELETION_HELD) == 0

    async def test_there_is_nothing_to_hold_without_a_scheduled_deletion(
        self, session, access, accounts
    ) -> None:
        await _make_system_admin(session, access.admin_id)

        with pytest.raises(NotFoundError):
            await _hold(session, access)

    async def test_releasing_an_overdue_erasure_queues_it_once(
        self, session, access, queued_erasures
    ) -> None:
        await _make_system_admin(session, access.admin_id)
        deletion = await _request(session, access.member_id)
        await _hold(session, access)
        queued_erasures.clear()
        await _set(session, deletion.id, scheduled_for=datetime.now(UTC) - timedelta(days=3))

        released = await _release(session, access)
        await _release(session, access)

        assert queued_erasures == [ERASE_DUE_ACCOUNTS]
        assert released.summary.deletion is not None
        assert released.summary.deletion.held_at is None
        assert released.summary.deletion.hold_reason is None
        (row,) = await _deletions(session, access.member_id)
        assert (row.held_at, row.held_by_user_id, row.hold_reason) == (None, None, None)
        assert await _audit_count(session, access.member_id, Action.USER_DELETION_RELEASED) == 1

    async def test_releasing_before_the_date_leaves_the_erasure_to_the_schedule(
        self, session, access, queued_erasures
    ) -> None:
        await _make_system_admin(session, access.admin_id)
        await _request(session, access.member_id)
        await _hold(session, access)
        # The run a hold asks for writes it to the ledger.
        assert queued_erasures == [ERASE_DUE_ACCOUNTS]
        queued_erasures.clear()

        await _release(session, access)

        assert queued_erasures == []

    async def test_a_hold_outlives_the_owners_restore_and_applies_to_the_next_request(
        self, session, access, accounts
    ) -> None:
        await _make_system_admin(session, access.admin_id)
        await _request(session, access.member_id)
        await _hold(session, access)

        offered = await _login(session).authenticate(
            await _email(session, access.member_id), _PASSWORD
        )
        await _ops(session).cancel(
            access.member_id, actor_user_id=access.member_id, by_operator=False
        )

        assert isinstance(offered, AccountDeletionPending)
        assert (await _user(session, access.member_id)).is_active is True
        (row,) = await _deletions(session, access.member_id)
        assert row.status is AccountDeletionStatus.CANCELLED

        again = await _request(session, access.member_id)

        assert again.id != row.id
        assert again.held_at is not None
        assert (again.held_by_user_id, again.hold_reason) == (access.admin_id, _HOLD_REASON)
        assert await _audit_count(session, access.member_id, Action.USER_DELETION_HELD) == 2

    @pytest.mark.parametrize("ended_by", ["release", "cancel"])
    async def test_a_hold_an_operator_ended_does_not_come_back(
        self, session, access, accounts, ended_by: str
    ) -> None:
        await _make_system_admin(session, access.admin_id)
        await _request(session, access.member_id)
        await _hold(session, access)
        if ended_by == "release":
            await _release(session, access)
        await _ops(session).cancel(
            access.member_id, actor_user_id=access.admin_id, by_operator=ended_by == "cancel"
        )

        again = await _request(session, access.member_id)

        assert again.held_at is None

    async def test_the_operator_service_holds_and_releases(
        self, session, access, accounts, monkeypatch
    ) -> None:
        await _make_system_admin(session, access.admin_id)
        await _request(session, access.member_id)
        monkeypatch.setattr(directory_handlers, "current_user_id", lambda: access.admin_id)
        service = SystemUsersServiceImpl(MagicMock(), CallsLifecycle(open_session))
        user_id = str(access.member_id)

        held = await service.hold_user_deletion(
            HoldUserDeletionRequest(user_id=user_id, reason=_HOLD_REASON), MagicMock()
        )
        released = await service.release_user_deletion(
            ReleaseUserDeletionRequest(user_id=user_id, reason=_OPERATOR_REASON), MagicMock()
        )

        assert held.user.summary.deletion.has_field("held_at")
        assert held.user.summary.deletion.hold_reason == _HOLD_REASON
        assert not released.user.summary.deletion.has_field("held_at")


class TestErasureState:
    async def test_the_list_and_the_detail_show_a_stuck_erasure(
        self, session, access, accounts
    ) -> None:
        await _make_system_admin(session, access.admin_id)
        deletion = await _request(session, access.member_id)
        started_at = datetime.now(UTC) - timedelta(days=2)
        await _set(
            session,
            deletion.id,
            status=AccountDeletionStatus.ERASING,
            scheduled_for=started_at,
            started_at=started_at,
            attempts=7,
            last_error=_LAST_FAILURE,
        )

        page = await _directory(session).list_users(
            user_id=access.admin_id,
            page=0,
            page_size=50,
            search=await _email(session, access.member_id),
            include_inactive=True,
        )
        detail = await _directory(session).get_user(
            user_id=access.admin_id, target_user_id=access.member_id
        )

        (listed,) = page.rows
        for summary in (listed, detail.summary):
            shown = user_summary_to_proto(summary)
            assert shown.has_field("deletion_scheduled_for")
            assert shown.deletion.erasing is True
            assert shown.deletion.has_field("started_at")
            assert shown.deletion.attempts == 7
            assert shown.deletion.last_failure == _LAST_FAILURE
            assert shown.deletion.overdue is True
            assert not shown.deletion.has_field("held_at")

    @pytest.mark.parametrize(
        ("late_by", "held", "overdue"),
        [
            (timedelta(hours=23), False, False),
            (timedelta(hours=25), False, True),
            (timedelta(hours=25), True, False),
        ],
    )
    async def test_overdue_means_a_day_late_without_a_hold(
        self, session, access, accounts, late_by, held, overdue
    ) -> None:
        await _make_system_admin(session, access.admin_id)
        deletion = await _request(session, access.member_id)
        await _set(session, deletion.id, scheduled_for=datetime.now(UTC) - late_by)
        if held:
            await _hold(session, access)

        detail = await _directory(session).get_user(
            user_id=access.admin_id, target_user_id=access.member_id
        )

        assert detail.summary.deletion is not None
        assert detail.summary.deletion.overdue is overdue
        assert detail.summary.deletion.erasing is False

    async def test_an_account_without_a_deletion_shows_none(self, session, access, accounts) -> None:
        await _make_system_admin(session, access.admin_id)

        detail = await _directory(session).get_user(
            user_id=access.admin_id, target_user_id=access.peer_id
        )

        shown = user_summary_to_proto(detail.summary)
        assert not shown.has_field("deletion")
        assert not shown.has_field("deletion_scheduled_for")
