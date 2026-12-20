"""Scheduling, restoring and cancelling an account deletion on real rows."""

from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock
from uuid import UUID

import pyotp
import pytest
import pytest_asyncio
from sqlalchemy import delete, func, select, text, update

from uniffy.core.audit.actions import Action
from uniffy.core.auth.passwords.crypto import hash_password
from uniffy.core.auth.revocation import TokenRevocation, token_revocation
from uniffy.core.config.account_deletion import DEFAULT_ACCOUNT_DELETION_GRACE_DAYS
from uniffy.core.errors import AuthenticationError as StaleCredentialError
from uniffy.core.errors import FailedPreconditionError, NotFoundError
from uniffy.core.jobs import JobRef
from uniffy.core.models.audit.event import AuditEvent
from uniffy.core.models.login.account_deletion import (
    AccountDeletion,
    AccountDeletionOrigin,
    AccountDeletionStatus,
)
from uniffy.core.models.login.organization import Organization
from uniffy.core.models.login.organization_member import OrganizationMember, OrganizationRole
from uniffy.core.models.login.user import User
from uniffy.core.models.login.user_mfa import UserMfa
from uniffy.core.models.login.user_session import UserSession
from uniffy.core.models.people.identity import IdentityLink, IdentitySource, IdentitySourceKind
from uniffy.core.types import SubjectType
from uniffy.domains.auth.errors import (
    AuthenticationError,
    ReauthenticationFailedError,
    SecondFactorRequiredError,
)
from uniffy.domains.auth.mfa import operations as mfa_module
from uniffy.domains.auth.operations import AuthOperations
from uniffy.domains.auth.passwords.reset import PasswordResetOperations
from uniffy.domains.auth.restore import decode_account_restore_token
from uniffy.domains.auth.types import AccountDeletionPending, AuthResult
from uniffy.domains.calls.channels import CallsLifecycle
from uniffy.domains.organizations.lifecycle import transfer_ownership
from uniffy.domains.platform.directory.operations import PlatformDirectoryOperations
from uniffy.domains.users.deletion.errors import (
    AccountDeletionNotCancellableError,
    DirectoryManagedAccountError,
    LastSystemAdminError,
    OrganizationOwnershipBlocksDeletionError,
)
from uniffy.domains.users.deletion.operations import (
    ACCOUNT_DELETION_ORGANIZATION_REASON,
    AccountDeletionOperations,
)
from uniffy.domains.users.deletion.preview import (
    OrganizationOutcome,
    is_last_active_system_admin,
)
from uniffy.domains.users.jobs.contracts import ERASE_DUE_ACCOUNTS
from uniffy.infrastructure.database import open_session
from uniffy.tests.integration.access.calls import _make_system_admin

pytestmark = pytest.mark.asyncio(loop_scope="session")

_PASSWORD = "integration-test-password-1"
_GRACE_ENV = "ACCOUNT_DELETION_GRACE_DAYS"
_SCHEDULE_TOLERANCE = timedelta(minutes=1)
_INVALID_CREDENTIALS = "Invalid email or password"
_DEACTIVATED = "User account is deactivated"
_OPERATOR_REASON = "Requested by mail"


@pytest_asyncio.fixture(loop_scope="session")
async def accounts(session, access, monkeypatch, default_deletion_grace) -> AsyncIterator[None]:
    """Give the seeded users a real password and remove what a deletion adds beside them."""
    monkeypatch.setenv("JWT_SECRET_KEY", "account-deletion-test-secret-at-least-32-bytes")
    monkeypatch.delenv(_GRACE_ENV, raising=False)
    # A request without grace queues the erasure; no worker may run it under these tests.
    monkeypatch.setattr(
        "uniffy.domains.users.deletion.operations.enqueue_job_reconnecting", _not_queued
    )
    await session.execute(
        update(User)
        .where(User.id.in_(access.user_ids))
        .values(hashed_password=await hash_password(_PASSWORD))
    )
    await session.commit()
    try:
        yield
    finally:
        await session.rollback()
        await session.execute(
            delete(AccountDeletion).where(AccountDeletion.user_id.in_(access.user_ids))
        )
        await session.execute(delete(UserSession).where(UserSession.user_id.in_(access.user_ids)))
        await session.execute(text("SET LOCAL uniffy.audit_maintenance = 'on'"))
        await session.execute(
            delete(AuditEvent).where(
                AuditEvent.organization_id.is_(None),
                AuditEvent.resource_id.in_(access.user_ids),
            )
        )
        await session.commit()


async def _not_queued(*args: object, **kwargs: object) -> None:
    return None


def _ops(session) -> AccountDeletionOperations:
    return AccountDeletionOperations(session, CallsLifecycle(open_session))


async def _request(session, user_id: UUID, *, password: str = _PASSWORD) -> AccountDeletion:
    return await _ops(session).request_own_deletion(
        user_id,
        password=password,
        second_factor_code=None,
        second_factor_method=None,
        delete_authored_content=False,
    )


async def _user(session, user_id: UUID) -> User:
    return (
        await session.execute(
            select(User).where(User.id == user_id).execution_options(populate_existing=True)
        )
    ).scalar_one()


async def _organization(session, org_id: UUID) -> Organization:
    return (
        await session.execute(
            select(Organization)
            .where(Organization.id == org_id)
            .execution_options(populate_existing=True)
        )
    ).scalar_one()


async def _deletions(session, user_id: UUID) -> list[AccountDeletion]:
    return list(
        (
            await session.execute(
                select(AccountDeletion)
                .where(AccountDeletion.user_id == user_id)
                .execution_options(populate_existing=True)
            )
        )
        .scalars()
        .all()
    )


async def _audit_count(session, user_id: UUID, action: str) -> int:
    return (
        await session.execute(
            select(func.count())
            .select_from(AuditEvent)
            .where(AuditEvent.resource_id == user_id, AuditEvent.action == action)
        )
    ).scalar_one()


async def _email(session, user_id: UUID) -> str:
    return (await _user(session, user_id)).email


def _login(session) -> AuthOperations:
    return AuthOperations(session, CallsLifecycle(open_session))


class TestPreview:
    async def test_each_organization_gets_the_outcome_its_role_and_members_imply(
        self, session, access, accounts
    ) -> None:
        owner = await _ops(session).preview(access.owner_id)
        member = await _ops(session).preview(access.member_id)
        sole_owner = await _ops(session).preview(access.outsider_id)

        assert [item.outcome for item in owner.organizations] == [
            OrganizationOutcome.TRANSFER_REQUIRED
        ]
        assert [item.outcome for item in member.organizations] == [OrganizationOutcome.LEFT]
        assert [item.outcome for item in sole_owner.organizations] == [OrganizationOutcome.DELETED]
        assert sole_owner.organizations[0].other_active_member_count == 0
        assert owner.grace_days == DEFAULT_ACCOUNT_DELETION_GRACE_DAYS
        assert owner.password_set is True
        assert owner.second_factor_required is False

    async def test_a_deactivated_membership_is_not_previewed(
        self, session, access, accounts
    ) -> None:
        ghost = await _ops(session).preview(access.ghost_id)

        assert ghost.organizations == []


class TestRequest:
    async def test_the_account_is_locked_and_every_credential_dies(
        self, session, access, accounts
    ) -> None:
        before = await _user(session, access.member_id)
        old_version, old_seed = before.token_version, before.cache_key_seed
        live_session = UserSession(user_id=access.member_id, organization_id=access.org_id)
        session.add(live_session)
        await session.commit()

        deletion = await _request(session, access.member_id)

        after = await _user(session, access.member_id)
        assert after.is_active is False
        assert after.token_version == old_version + 1
        assert after.cache_key_seed != old_seed
        assert deletion.status is AccountDeletionStatus.PENDING
        assert deletion.origin is AccountDeletionOrigin.SELF
        assert deletion.was_active is True
        expected = datetime.now(UTC) + timedelta(days=DEFAULT_ACCOUNT_DELETION_GRACE_DAYS)
        assert abs(deletion.scheduled_for - expected) < _SCHEDULE_TOLERANCE
        assert (
            await token_revocation(access.member_id, old_version, live_session.id)
            is TokenRevocation.TOKEN
        )
        assert await _audit_count(session, access.member_id, Action.USER_DELETION_REQUESTED) == 1

    async def test_the_membership_stays_so_a_restore_loses_nothing(
        self, session, access, accounts
    ) -> None:
        await _request(session, access.member_id)

        membership = (
            await session.execute(
                select(OrganizationMember)
                .where(
                    OrganizationMember.user_id == access.member_id,
                    OrganizationMember.organization_id == access.org_id,
                )
                .execution_options(populate_existing=True)
            )
        ).scalar_one()
        assert membership.is_active is True
        assert (await _organization(session, access.org_id)).deleted_at is None

    async def test_a_wrong_password_changes_nothing(self, session, access, accounts) -> None:
        with pytest.raises(ReauthenticationFailedError):
            await _request(session, access.member_id, password="not-the-password")
        await session.rollback()

        assert (await _user(session, access.member_id)).is_active is True
        assert await _deletions(session, access.member_id) == []

    async def test_a_second_request_returns_the_first(self, session, access, accounts) -> None:
        first = await _request(session, access.member_id)

        second = await _request(session, access.member_id, password="irrelevant-once-pending")

        assert second.id == first.id
        assert len(await _deletions(session, access.member_id)) == 1

    async def test_the_grace_period_follows_the_environment(
        self, session, access, accounts, monkeypatch
    ) -> None:
        monkeypatch.setenv(_GRACE_ENV, "3")

        deletion = await _request(session, access.member_id)

        expected = datetime.now(UTC) + timedelta(days=3)
        assert abs(deletion.scheduled_for - expected) < _SCHEDULE_TOLERANCE


class TestLastSystemAdmin:
    async def test_the_only_active_operator_cannot_delete_their_account(
        self, session, access, accounts, monkeypatch
    ) -> None:
        async def last_one(*args: object) -> bool:
            return True

        monkeypatch.setattr(
            "uniffy.domains.users.deletion.operations.is_last_active_system_admin", last_one
        )

        with pytest.raises(LastSystemAdminError):
            await _request(session, access.member_id)
        await session.rollback()

        assert (await _user(session, access.member_id)).is_active is True
        assert await _deletions(session, access.member_id) == []

    async def test_an_operator_is_the_last_only_while_no_other_one_is_active(
        self, session, access, accounts
    ) -> None:
        await _make_system_admin(session, access.member_id)
        await _make_system_admin(session, access.admin_id)
        member = await _user(session, access.member_id)
        peer = await _user(session, access.peer_id)

        assert await is_last_active_system_admin(session, peer) is False
        assert await is_last_active_system_admin(session, member) is False

        # Never committed: every other operator in this database is inactive for one read.
        await session.execute(
            update(User)
            .where(User.is_system_admin.is_(True), User.id != access.member_id)
            .values(is_active=False)
        )
        try:
            assert await is_last_active_system_admin(session, member) is True
        finally:
            await session.rollback()


class TestOrganizationOwnership:
    async def test_an_owner_with_other_members_is_refused_until_ownership_moves(
        self, session, access, accounts
    ) -> None:
        with pytest.raises(OrganizationOwnershipBlocksDeletionError) as refused:
            await _request(session, access.owner_id)
        await session.rollback()
        assert len(refused.value.organization_names) == 1
        assert (await _user(session, access.owner_id)).is_active is True

        await transfer_ownership(
            session,
            owner_user_id=access.owner_id,
            org_id=access.org_id,
            new_owner_user_id=access.admin_id,
        )
        deletion = await _request(session, access.owner_id)

        assert deletion.deleted_organization_ids == []
        assert (await _organization(session, access.org_id)).deleted_at is None
        new_owner = (
            await session.execute(
                select(OrganizationMember.role).where(
                    OrganizationMember.user_id == access.admin_id,
                    OrganizationMember.organization_id == access.org_id,
                )
            )
        ).scalar_one()
        assert new_owner is OrganizationRole.OWNER

    async def test_a_sole_member_organization_is_deleted_with_the_account(
        self, session, access, accounts
    ) -> None:
        deletion = await _request(session, access.outsider_id)

        org = await _organization(session, access.other_org_id)
        assert deletion.deleted_organization_ids == [str(access.other_org_id)]
        assert org.deleted_at is not None
        assert org.deletion_reason == ACCOUNT_DELETION_ORGANIZATION_REASON

    async def test_restoring_the_account_brings_that_organization_back(
        self, session, access, accounts
    ) -> None:
        await _request(session, access.outsider_id)

        await _ops(session).cancel(
            access.outsider_id, actor_user_id=access.outsider_id, by_operator=False
        )

        org = await _organization(session, access.other_org_id)
        assert org.deleted_at is None
        assert org.deletion_reason is None
        assert (await _user(session, access.outsider_id)).is_active is True

    async def test_an_organization_deleted_again_by_someone_else_is_left_alone(
        self, session, access, accounts
    ) -> None:
        await _request(session, access.outsider_id)
        await session.execute(
            update(Organization)
            .where(Organization.id == access.other_org_id)
            .values(deletion_reason="Deleted by a platform operator")
        )
        await session.commit()

        await _ops(session).cancel(
            access.outsider_id, actor_user_id=access.outsider_id, by_operator=False
        )

        assert (await _organization(session, access.other_org_id)).deleted_at is not None


async def _identity_source(
    session, org_id: UUID, *, kind: IdentitySourceKind, active: bool, linked: list[UUID] = ()
) -> UUID:
    source = IdentitySource(organization_id=org_id, kind=kind, name=f"{kind.value} source", is_active=active)
    session.add(source)
    await session.flush()
    for index, user_id in enumerate(linked):
        session.add(
            IdentityLink(
                organization_id=org_id,
                source_id=source.id,
                subject_type=SubjectType.USER,
                subject_id=user_id,
                external_id=f"ext-{index}",
            )
        )
    await session.commit()
    return source.id


@pytest_asyncio.fixture(loop_scope="session")
async def identity_sources(session, access) -> AsyncIterator[None]:
    try:
        yield
    finally:
        await session.rollback()
        await session.execute(
            delete(IdentitySource).where(IdentitySource.organization_id.in_(access.org_ids))
        )
        await session.commit()


async def _outcomes(session, user_id: UUID) -> list[OrganizationOutcome]:
    return [item.outcome for item in (await _ops(session).preview(user_id)).organizations]


class TestDirectoryManagedAccounts:
    async def test_a_live_directory_holds_every_member_even_one_it_never_linked(
        self, session, access, accounts, identity_sources
    ) -> None:
        await _identity_source(session, access.org_id, kind=IdentitySourceKind.SCIM, active=True)

        assert await _outcomes(session, access.member_id) == [OrganizationOutcome.DIRECTORY_MANAGED]
        with pytest.raises(DirectoryManagedAccountError) as refused:
            await _request(session, access.member_id)
        await session.rollback()

        assert refused.value.organization_names == [
            (await _organization(session, access.org_id)).name
        ]
        assert (await _user(session, access.member_id)).is_active is True
        assert await _deletions(session, access.member_id) == []

    async def test_an_operator_cannot_schedule_around_the_directory(
        self, session, access, accounts, identity_sources
    ) -> None:
        await _identity_source(session, access.org_id, kind=IdentitySourceKind.LDAP, active=True)
        await _make_system_admin(session, access.admin_id)
        platform = PlatformDirectoryOperations(session, CallsLifecycle(open_session))

        with pytest.raises(DirectoryManagedAccountError):
            await platform.schedule_user_deletion(
                user_id=access.admin_id,
                target_user_id=access.member_id,
                reason=_OPERATOR_REASON,
                skip_grace=False,
                delete_authored_content=False,
            )
        await session.rollback()

        assert await _deletions(session, access.member_id) == []

    async def test_a_paused_directory_holds_only_the_people_it_linked(
        self, session, access, accounts, identity_sources
    ) -> None:
        await _identity_source(
            session,
            access.org_id,
            kind=IdentitySourceKind.OIDC,
            active=False,
            linked=[access.member_id],
        )

        assert await _outcomes(session, access.member_id) == [OrganizationOutcome.DIRECTORY_MANAGED]
        assert await _outcomes(session, access.peer_id) == [OrganizationOutcome.LEFT]

    async def test_a_draft_source_and_the_local_source_manage_no_one(
        self, session, access, accounts, identity_sources
    ) -> None:
        await _identity_source(session, access.org_id, kind=IdentitySourceKind.SCIM, active=False)
        await _identity_source(
            session,
            access.org_id,
            kind=IdentitySourceKind.LOCAL,
            active=True,
            linked=[access.member_id],
        )

        assert await _outcomes(session, access.member_id) == [OrganizationOutcome.LEFT]
        deletion = await _request(session, access.member_id)
        assert deletion.status is AccountDeletionStatus.PENDING

    async def test_the_gate_lifts_once_the_membership_ends(
        self, session, access, accounts, identity_sources
    ) -> None:
        await _identity_source(session, access.org_id, kind=IdentitySourceKind.SCIM, active=True)
        await session.execute(
            update(OrganizationMember)
            .where(
                OrganizationMember.user_id == access.member_id,
                OrganizationMember.organization_id == access.org_id,
            )
            .values(is_active=False)
        )
        await session.commit()
        try:
            assert await _outcomes(session, access.member_id) == []
            deletion = await _request(session, access.member_id)
            assert deletion.status is AccountDeletionStatus.PENDING
        finally:
            await session.rollback()
            await session.execute(
                update(OrganizationMember)
                .where(
                    OrganizationMember.user_id == access.member_id,
                    OrganizationMember.organization_id == access.org_id,
                )
                .values(is_active=True)
            )
            await session.commit()

    async def test_a_directory_in_another_organization_holds_nobody_here(
        self, session, access, accounts, identity_sources
    ) -> None:
        await _identity_source(
            session, access.other_org_id, kind=IdentitySourceKind.SCIM, active=True
        )

        assert await _outcomes(session, access.member_id) == [OrganizationOutcome.LEFT]
        assert await _outcomes(session, access.outsider_id) == [
            OrganizationOutcome.DIRECTORY_MANAGED
        ]


class TestCoOwners:
    async def test_a_co_owner_leaves_without_naming_a_new_owner(
        self, session, access, accounts
    ) -> None:
        await session.execute(
            update(OrganizationMember)
            .where(
                OrganizationMember.user_id == access.admin_id,
                OrganizationMember.organization_id == access.org_id,
            )
            .values(role=OrganizationRole.OWNER)
        )
        await session.commit()
        try:
            assert await _outcomes(session, access.owner_id) == [OrganizationOutcome.LEFT]
            deletion = await _request(session, access.owner_id)
            assert deletion.deleted_organization_ids == []
        finally:
            await session.rollback()
            await session.execute(
                update(OrganizationMember)
                .where(
                    OrganizationMember.user_id == access.admin_id,
                    OrganizationMember.organization_id == access.org_id,
                )
                .values(role=OrganizationRole.ADMIN)
            )
            await session.commit()

    async def test_a_locked_co_owner_does_not_count_as_staying(
        self, session, access, accounts
    ) -> None:
        await session.execute(
            update(OrganizationMember)
            .where(
                OrganizationMember.user_id == access.admin_id,
                OrganizationMember.organization_id == access.org_id,
            )
            .values(role=OrganizationRole.OWNER)
        )
        await session.execute(update(User).where(User.id == access.admin_id).values(is_active=False))
        await session.commit()
        try:
            assert await _outcomes(session, access.owner_id) == [
                OrganizationOutcome.TRANSFER_REQUIRED
            ]
        finally:
            await session.rollback()
            await session.execute(
                update(OrganizationMember)
                .where(
                    OrganizationMember.user_id == access.admin_id,
                    OrganizationMember.organization_id == access.org_id,
                )
                .values(role=OrganizationRole.ADMIN)
            )
            await session.execute(
                update(User).where(User.id == access.admin_id).values(is_active=True)
            )
            await session.commit()


class TestSignInDuringTheGracePeriod:
    async def test_the_right_password_offers_restore_instead_of_a_session(
        self, session, access, accounts
    ) -> None:
        deletion = await _request(session, access.member_id)
        email = await _email(session, access.member_id)

        outcome = await _login(session).authenticate(email, _PASSWORD)

        assert isinstance(outcome, AccountDeletionPending)
        assert outcome.scheduled_for == deletion.scheduled_for
        claims = decode_account_restore_token(outcome.restore_token)
        assert claims["sub"] == str(access.member_id)

    async def test_a_wrong_password_learns_nothing_about_the_account(
        self, session, access, accounts
    ) -> None:
        await _request(session, access.member_id)
        email = await _email(session, access.member_id)

        with pytest.raises(AuthenticationError) as refused:
            await _login(session).authenticate(email, "not-the-password")

        assert str(refused.value) == _INVALID_CREDENTIALS

    async def test_the_restore_token_reactivates_the_account_and_sign_in_works_again(
        self, session, access, accounts
    ) -> None:
        await _request(session, access.member_id)
        email = await _email(session, access.member_id)
        pending = await _login(session).authenticate(email, _PASSWORD)
        claims = decode_account_restore_token(pending.restore_token)

        await _ops(session).restore_by_owner(
            access.member_id,
            token_version=claims["tkv"],
            second_factor_code=None,
            second_factor_method=None,
        )

        restored = await _login(session).authenticate(email, _PASSWORD)
        assert isinstance(restored, AuthResult)
        (deletion,) = await _deletions(session, access.member_id)
        assert deletion.status is AccountDeletionStatus.CANCELLED
        assert deletion.cancelled_by_user_id == access.member_id
        assert await _audit_count(session, access.member_id, Action.USER_DELETION_CANCELLED) == 1

    async def test_a_restore_token_from_before_a_later_revocation_is_refused(
        self, session, access, accounts
    ) -> None:
        await _request(session, access.member_id)
        email = await _email(session, access.member_id)
        pending = await _login(session).authenticate(email, _PASSWORD)
        claims = decode_account_restore_token(pending.restore_token)
        await session.execute(
            update(User)
            .where(User.id == access.member_id)
            .values(token_version=User.token_version + 1)
        )
        await session.commit()

        with pytest.raises(StaleCredentialError):
            await _ops(session).restore_by_owner(
                access.member_id,
                token_version=claims["tkv"],
                second_factor_code=None,
                second_factor_method=None,
            )

        assert (await _user(session, access.member_id)).is_active is False

    async def test_an_account_with_two_factor_restores_only_with_a_code(
        self, session, access, accounts, monkeypatch
    ) -> None:
        await _request(session, access.member_id)
        secret = pyotp.random_base32()
        monkeypatch.setattr(mfa_module, "decrypt_totp_secret", AsyncMock(return_value=secret))
        session.add(
            UserMfa(user_id=access.member_id, totp_secret_encrypted="test-secret", enabled=True)
        )
        await session.commit()
        email = await _email(session, access.member_id)
        try:
            pending = await _login(session).authenticate(email, _PASSWORD)
            assert isinstance(pending, AccountDeletionPending)
            assert pending.second_factor_required is True
            version = int(decode_account_restore_token(pending.restore_token)["tkv"])

            # The password alone, which is all the token proves, does not undo the deletion.
            with pytest.raises(SecondFactorRequiredError):
                await _ops(session).restore_by_owner(
                    access.member_id,
                    token_version=version,
                    second_factor_code=None,
                    second_factor_method=None,
                )
            with pytest.raises(ReauthenticationFailedError):
                await _ops(session).restore_by_owner(
                    access.member_id,
                    token_version=version,
                    second_factor_code="000000",
                    second_factor_method=None,
                )
            assert (await _user(session, access.member_id)).is_active is False

            await _ops(session).restore_by_owner(
                access.member_id,
                token_version=version,
                second_factor_code=pyotp.TOTP(secret).now(),
                second_factor_method=None,
            )

            assert (await _user(session, access.member_id)).is_active is True
        finally:
            await session.rollback()
            await session.execute(delete(UserMfa).where(UserMfa.user_id == access.member_id))
            await session.commit()

    async def test_an_account_without_two_factor_is_not_asked_for_a_code(
        self, session, access, accounts
    ) -> None:
        await _request(session, access.member_id)

        pending = await _login(session).authenticate(
            await _email(session, access.member_id), _PASSWORD
        )

        assert isinstance(pending, AccountDeletionPending)
        assert pending.second_factor_required is False

    async def test_a_forgotten_password_can_still_be_reset(self, session, access, accounts) -> None:
        await _request(session, access.member_id)
        user = await _user(session, access.member_id)

        assert await PasswordResetOperations(session)._may_reset(user) is True

    async def test_a_new_request_can_follow_a_restore(self, session, access, accounts) -> None:
        await _request(session, access.member_id)
        await _ops(session).cancel(
            access.member_id, actor_user_id=access.member_id, by_operator=False
        )

        again = await _request(session, access.member_id)

        statuses = sorted(item.status.value for item in await _deletions(session, access.member_id))
        assert again.status is AccountDeletionStatus.PENDING
        assert statuses == ["CANCELLED", "PENDING"]


class TestPastTheScheduledDate:
    """Zero days of grace, or a worker that has not run yet: the announced date is over."""

    async def test_signing_in_no_longer_offers_restore(
        self, session, access, accounts, monkeypatch
    ) -> None:
        monkeypatch.setenv(_GRACE_ENV, "0")
        await _request(session, access.member_id)
        email = await _email(session, access.member_id)

        with pytest.raises(AuthenticationError) as refused:
            await _login(session).authenticate(email, _PASSWORD)

        assert str(refused.value) == _DEACTIVATED

    async def test_a_restore_token_issued_before_the_date_stops_working_after_it(
        self, session, access, accounts
    ) -> None:
        deletion = await _request(session, access.member_id)
        email = await _email(session, access.member_id)
        outcome = await _login(session).authenticate(email, _PASSWORD)
        assert isinstance(outcome, AccountDeletionPending)
        claims = decode_account_restore_token(outcome.restore_token)
        await session.execute(
            update(AccountDeletion)
            .where(AccountDeletion.id == deletion.id)
            .values(scheduled_for=datetime.now(UTC) - timedelta(seconds=1))
        )
        await session.commit()

        with pytest.raises(AccountDeletionNotCancellableError):
            await _ops(session).restore_by_owner(
                access.member_id,
                token_version=int(claims["tkv"]),
                second_factor_code=None,
                second_factor_method=None,
            )

        assert (await _user(session, access.member_id)).is_active is False

    async def test_an_operator_can_still_cancel_until_the_erasure_starts(
        self, session, access, accounts, monkeypatch
    ) -> None:
        monkeypatch.setenv(_GRACE_ENV, "0")
        await _request(session, access.member_id)

        await _ops(session).cancel(access.member_id, actor_user_id=access.admin_id, by_operator=True)

        assert (await _user(session, access.member_id)).is_active is True

    async def test_a_request_without_grace_queues_the_erasure_at_once(
        self, session, access, accounts, monkeypatch
    ) -> None:
        queued: list[JobRef] = []

        async def record(ref: JobRef, *args: object, **kwargs: object) -> None:
            queued.append(ref)

        monkeypatch.setattr(
            "uniffy.domains.users.deletion.operations.enqueue_job_reconnecting", record
        )
        monkeypatch.setenv(_GRACE_ENV, "0")

        await _request(session, access.member_id)

        assert queued == [ERASE_DUE_ACCOUNTS]

    async def test_a_request_with_grace_leaves_the_erasure_to_the_schedule(
        self, session, access, accounts, monkeypatch
    ) -> None:
        queued: list[JobRef] = []

        async def record(ref: JobRef, *args: object, **kwargs: object) -> None:
            queued.append(ref)

        monkeypatch.setattr(
            "uniffy.domains.users.deletion.operations.enqueue_job_reconnecting", record
        )

        await _request(session, access.member_id)

        assert queued == []


class TestOperator:
    async def test_an_operator_schedules_and_cancels_for_someone_else(
        self, session, access, accounts
    ) -> None:
        await _make_system_admin(session, access.admin_id)
        platform = PlatformDirectoryOperations(session, CallsLifecycle(open_session))

        scheduled = await platform.schedule_user_deletion(
            user_id=access.admin_id,
            target_user_id=access.member_id,
            reason=_OPERATOR_REASON,
            skip_grace=False,
            delete_authored_content=True,
        )

        (deletion,) = await _deletions(session, access.member_id)
        assert scheduled.summary.is_active is False
        assert scheduled.summary.deletion_scheduled_for == deletion.scheduled_for
        assert deletion.origin is AccountDeletionOrigin.OPERATOR
        assert deletion.requested_by_user_id == access.admin_id
        assert deletion.reason == _OPERATOR_REASON
        assert deletion.delete_authored_content is True

        cancelled = await platform.cancel_user_deletion(
            user_id=access.admin_id, target_user_id=access.member_id, reason="Changed their mind"
        )

        assert cancelled.summary.is_active is True
        assert cancelled.summary.deletion_scheduled_for is None

    async def test_skipping_the_grace_period_makes_the_erasure_due_at_once(
        self, session, access, accounts
    ) -> None:
        await _make_system_admin(session, access.admin_id)

        await PlatformDirectoryOperations(
            session, CallsLifecycle(open_session)
        ).schedule_user_deletion(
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
            await PlatformDirectoryOperations(
                session, CallsLifecycle(open_session)
            ).schedule_user_deletion(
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
        platform = PlatformDirectoryOperations(session, CallsLifecycle(open_session))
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

        await PlatformDirectoryOperations(
            session, CallsLifecycle(open_session)
        ).schedule_user_deletion(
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
        platform = PlatformDirectoryOperations(session, CallsLifecycle(open_session))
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
            await PlatformDirectoryOperations(session, CallsLifecycle(open_session)).update_user(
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
            await PlatformDirectoryOperations(
                session, CallsLifecycle(open_session)
            ).set_system_admin(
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
            await PlatformDirectoryOperations(session, CallsLifecycle(open_session)).update_user(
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

        await PlatformDirectoryOperations(session, CallsLifecycle(open_session)).update_user(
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
