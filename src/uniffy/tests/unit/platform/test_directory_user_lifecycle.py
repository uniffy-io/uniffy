"""Operator-side account lifecycle: activation, identity edits, org shutdown, member caps."""

from collections.abc import Iterator
from unittest.mock import AsyncMock, MagicMock, call, patch

import pytest

from uniffy.core.audit.actions import Action
from uniffy.core.audit.writer import email_hash
from uniffy.core.errors import MemberLimitReachedError, PermissionDeniedError, ValidationError
from uniffy.core.models.calls import CallEndReason
from uniffy.core.models.login.organization_member import OrganizationMemberSource
from uniffy.core.models.login.user import User
from uniffy.core.types import generate_id
from uniffy.domains.organizations.operations import OrganizationOperations
from uniffy.domains.platform.directory.operations import PlatformDirectoryOperations

_OLD_EMAIL = "old@example.com"
_NEW_EMAIL = "new@example.com"


@pytest.fixture(autouse=True)
def no_scheduled_deletion() -> Iterator[None]:
    """These accounts have no deletion scheduled; that state has its own integration tests."""
    with patch(
        "uniffy.domains.platform.directory.operations.open_account_deletion",
        AsyncMock(return_value=None),
    ):
        yield


def _make_user(**overrides) -> User:
    defaults = {
        "id": generate_id(),
        "email": "target@example.com",
        "username": "target",
        "full_name": "Target User",
        "hashed_password": "hashed",
        "is_active": True,
        "is_system_admin": False,
        "email_verified": True,
        "token_version": 1,
    }
    defaults.update(overrides)
    return User(**defaults)


def _audited_actions(session: MagicMock) -> list[str]:
    return [
        call.args[0].action for call in session.add.call_args_list if hasattr(call.args[0], "action")
    ]


class TestUpdateUserRequiresAReason:
    async def test_blank_reason_rejected(self) -> None:
        ops = PlatformDirectoryOperations(MagicMock(), AsyncMock())
        ops._user_ops.require_system_admin = AsyncMock(return_value=_make_user())

        with (
            patch(
                "uniffy.domains.platform.directory.operations.check_rate_limit",
                AsyncMock(),
            ),
            pytest.raises(ValidationError),
        ):
            await ops.update_user(
                user_id=generate_id(),
                target_user_id=generate_id(),
                reason="   ",
                is_active=False,
            )


class TestDeactivationGuards:
    async def test_cannot_deactivate_self(self) -> None:
        actor = _make_user(is_system_admin=True)
        ops = PlatformDirectoryOperations(MagicMock(), AsyncMock())
        ops._user_ops.require_system_admin = AsyncMock(return_value=actor)
        ops._require_user = AsyncMock(return_value=actor)

        with (
            patch(
                "uniffy.domains.platform.directory.operations.check_rate_limit",
                AsyncMock(),
            ),
            pytest.raises(PermissionDeniedError),
        ):
            await ops.update_user(
                user_id=actor.id,
                target_user_id=actor.id,
                reason="offboarding",
                is_active=False,
            )

    async def test_cannot_deactivate_the_last_active_sysadmin(self) -> None:
        actor = _make_user(is_system_admin=True)
        target = _make_user(is_system_admin=True, email="peer@example.com")
        session = MagicMock()
        session.execute = AsyncMock(return_value=MagicMock(scalar_one=lambda: 0))

        ops = PlatformDirectoryOperations(session, AsyncMock())
        ops._user_ops.require_system_admin = AsyncMock(return_value=actor)
        ops._require_user = AsyncMock(return_value=target)

        with (
            patch(
                "uniffy.domains.platform.directory.operations.check_rate_limit",
                AsyncMock(),
            ),
            pytest.raises(PermissionDeniedError),
        ):
            await ops.update_user(
                user_id=actor.id,
                target_user_id=target.id,
                reason="offboarding",
                is_active=False,
            )


class TestUpdateUserAuditAndRevocation:
    async def test_deactivation_revokes_tokens_and_audits(self) -> None:
        actor = _make_user(is_system_admin=True)
        target = _make_user()
        session = MagicMock()
        session.execute = AsyncMock(return_value=MagicMock(scalar_one=lambda: 3))
        session.add = MagicMock()
        session.commit = AsyncMock()

        ops = PlatformDirectoryOperations(session, AsyncMock())
        ops._user_ops.require_system_admin = AsyncMock(return_value=actor)
        ops._require_user = AsyncMock(return_value=target)
        ops.get_user = AsyncMock(return_value="detail")

        revoked = AsyncMock()
        with (
            patch(
                "uniffy.domains.platform.directory.operations.check_rate_limit",
                AsyncMock(),
            ),
            patch(
                "uniffy.domains.platform.directory.operations.mark_token_version_revoked",
                revoked,
            ),
            patch(
                "uniffy.domains.platform.directory.operations._safe_publish_token_revoke",
                AsyncMock(),
            ),
            patch(
                "uniffy.domains.platform.directory.operations.invalidate_user_profile",
                AsyncMock(),
            ),
        ):
            await ops.update_user(
                user_id=actor.id,
                target_user_id=target.id,
                reason="compromised credentials",
                is_active=False,
            )

        assert target.is_active is False
        assert target.token_version == 2
        revoked.assert_awaited_once_with(target.id, 2)
        actions = _audited_actions(session)
        assert Action.USER_UPDATED in actions
        assert Action.USER_DEACTIVATED in actions

    async def test_email_change_hashes_both_addresses(self) -> None:
        actor = _make_user(is_system_admin=True)
        target = _make_user(email=_OLD_EMAIL)
        session = MagicMock()
        session.execute = AsyncMock(return_value=MagicMock(scalar_one_or_none=lambda: None))
        session.add = MagicMock()
        session.commit = AsyncMock()

        ops = PlatformDirectoryOperations(session, AsyncMock())
        ops._user_ops.require_system_admin = AsyncMock(return_value=actor)
        ops._require_user = AsyncMock(return_value=target)
        ops.get_user = AsyncMock(return_value="detail")

        with (
            patch(
                "uniffy.domains.platform.directory.operations.check_rate_limit",
                AsyncMock(),
            ),
            patch(
                "uniffy.domains.platform.directory.operations.mark_token_version_revoked",
                AsyncMock(),
            ),
            patch(
                "uniffy.domains.platform.directory.operations._safe_publish_token_revoke",
                AsyncMock(),
            ),
            patch(
                "uniffy.domains.platform.directory.operations.invalidate_user_profile",
                AsyncMock(),
            ),
        ):
            await ops.update_user(
                user_id=actor.id,
                target_user_id=target.id,
                reason="typo in address",
                email="New@Example.com",
            )

        assert target.email == _NEW_EMAIL
        # A new address is unproven, so verification resets.
        assert target.email_verified is False
        rows = [
            call.args[0]
            for call in session.add.call_args_list
            if getattr(call.args[0], "action", None) == Action.USER_EMAIL_CHANGED
        ]
        assert len(rows) == 1
        assert rows[0].details["previous_email_hash"] == email_hash(_OLD_EMAIL)
        assert rows[0].details["new_email_hash"] == email_hash(_NEW_EMAIL)
        assert _OLD_EMAIL not in str(rows[0].details)

    async def test_no_changes_skips_the_write_entirely(self) -> None:
        actor = _make_user(is_system_admin=True)
        target = _make_user(full_name="Target User")
        session = MagicMock()
        session.add = MagicMock()
        session.commit = AsyncMock()

        ops = PlatformDirectoryOperations(session, AsyncMock())
        ops._user_ops.require_system_admin = AsyncMock(return_value=actor)
        ops._require_user = AsyncMock(return_value=target)
        ops.get_user = AsyncMock(return_value="detail")

        with patch(
            "uniffy.domains.platform.directory.operations.check_rate_limit",
            AsyncMock(),
        ):
            await ops.update_user(
                user_id=actor.id,
                target_user_id=target.id,
                reason="no-op",
                full_name="Target User",
            )

        assert _audited_actions(session) == []
        session.commit.assert_not_awaited()


_ORG_SLUG = "e2e-tenant"


class TestOrganizationShutdown:
    @pytest.mark.parametrize(
        ("method", "extra_kwargs", "end_reason"),
        [
            ("suspend_organization", {}, CallEndReason.ORG_SUSPENDED),
            ("delete_organization", {"confirm_slug": _ORG_SLUG}, CallEndReason.ORG_DELETED),
        ],
    )
    async def test_members_are_notified_without_a_token_version_bump(
        self,
        method: str,
        extra_kwargs: dict[str, str],
        end_reason: CallEndReason,
    ) -> None:
        actor_id = generate_id()
        organization_id = generate_id()
        members = [_make_user(email="a@example.com"), _make_user(email="b@example.com")]
        events: list[str] = []
        session = MagicMock()
        session.add = MagicMock()
        session.execute = AsyncMock(
            return_value=MagicMock(all=lambda: [(member.id,) for member in members])
        )
        session.commit = AsyncMock(side_effect=lambda: events.append("commit"))
        call_lifecycle = AsyncMock()

        ops = PlatformDirectoryOperations(session, call_lifecycle)
        ops._user_ops.require_system_admin = AsyncMock(return_value=_make_user())
        org = MagicMock(
            id=organization_id,
            slug=_ORG_SLUG,
            deleted_at=None,
            is_suspended=False,
        )
        ops._require_org = AsyncMock(return_value=org)
        ops.get_organization = AsyncMock(return_value="detail")
        audit = AsyncMock()
        publish = AsyncMock(side_effect=lambda *_: events.append("publish"))

        with (
            patch(
                "uniffy.domains.platform.directory.operations.check_rate_limit",
                AsyncMock(),
            ),
            patch(
                "uniffy.domains.platform.directory.operations.lock_organization",
                AsyncMock(return_value=org),
            ),
            patch(
                "uniffy.domains.platform.directory.operations.write_audit_event",
                audit,
            ),
            patch(
                "uniffy.domains.platform.directory.operations.publish_membership_revoke_safe",
                publish,
            ),
            patch("uniffy.domains.organizations.lifecycle.write_audit_event", audit),
            patch("uniffy.domains.organizations.lifecycle.publish_membership_revoke_safe", publish),
            patch("uniffy.domains.organizations.lifecycle.enqueue_org_deleted_emails", AsyncMock()),
        ):
            result = await getattr(ops, method)(
                user_id=actor_id,
                organization_id=organization_id,
                reason="E2E cleanup",
                **extra_kwargs,
            )

        assert result == "detail"
        assert audit.await_args.kwargs["details"]["members_notified"] == [
            str(member.id) for member in members
        ]
        session.commit.assert_awaited_once()
        assert all(member.token_version == 1 for member in members)
        assert not any(isinstance(c.args[0], User) for c in session.add.call_args_list)
        assert publish.await_args_list == [call(member.id, organization_id) for member in members]
        assert events == ["commit", "publish", "publish"]
        call_lifecycle.end_for_organization.assert_awaited_once_with(
            session, organization_id, end_reason
        )


class TestCreateUserTransaction:
    async def test_membership_failure_rolls_back_the_account(self) -> None:
        actor = _make_user(is_system_admin=True)
        session = MagicMock()
        session.execute = AsyncMock(return_value=MagicMock(scalar_one_or_none=lambda: None))
        session.add = MagicMock()
        session.flush = AsyncMock()
        session.commit = AsyncMock()
        session.rollback = AsyncMock()

        ops = PlatformDirectoryOperations(session, AsyncMock())
        ops._user_ops.require_system_admin = AsyncMock(return_value=actor)
        ops._require_org = AsyncMock(return_value=MagicMock(id=generate_id(), deleted_at=None))

        failing = MagicMock()
        failing.stage_member = AsyncMock(side_effect=RuntimeError("membership write failed"))

        with (
            patch(
                "uniffy.domains.platform.directory.operations.check_rate_limit",
                AsyncMock(),
            ),
            patch(
                "uniffy.domains.platform.directory.operations.OrganizationOperations",
                MagicMock(return_value=failing),
            ),
            patch(
                "uniffy.domains.platform.directory.operations.hash_password",
                AsyncMock(return_value="hashed"),
            ),
            patch(
                "uniffy.domains.platform.directory.operations.validate_password",
                MagicMock(),
            ),
            pytest.raises(RuntimeError),
        ):
            await ops.create_user(
                user_id=actor.id,
                email="new@example.com",
                username="",
                full_name="New User",
                password="Sufficiently-Long-1",
                email_verified=True,
                is_system_admin=False,
                organization_id=generate_id(),
                reason="new hire",
                search_indexer=MagicMock(),
            )

        session.rollback.assert_awaited_once()
        assert Action.USER_CREATED not in _audited_actions(session)

    async def test_reason_is_required(self) -> None:
        ops = PlatformDirectoryOperations(MagicMock(), AsyncMock())
        ops._user_ops.require_system_admin = AsyncMock(return_value=_make_user())

        with (
            patch(
                "uniffy.domains.platform.directory.operations.check_rate_limit",
                AsyncMock(),
            ),
            pytest.raises(ValidationError),
        ):
            await ops.create_user(
                user_id=generate_id(),
                email="new@example.com",
                username="",
                full_name="",
                password="Sufficiently-Long-1",
                email_verified=True,
                is_system_admin=False,
                reason="",
                search_indexer=MagicMock(),
            )


class TestMemberCapIsEnforced:
    async def test_add_member_refuses_at_the_cap(self) -> None:
        org_id = generate_id()
        org = MagicMock(id=org_id, max_members=5, slug="capped")
        session = MagicMock()
        session.execute = AsyncMock(
            side_effect=[
                MagicMock(scalar_one_or_none=lambda: org),
                MagicMock(scalar_one=lambda: 5),
            ]
        )

        ops = OrganizationOperations(session)
        ops.get_membership = AsyncMock(return_value=None)

        with pytest.raises(MemberLimitReachedError) as refused:
            await ops.add_member(
                user_id=generate_id(),
                org_id=org_id,
                search_indexer=MagicMock(),
            )

        # A ValidationError still, so handlers that map it keep answering INVALID_ARGUMENT.
        assert isinstance(refused.value, ValidationError)
        assert refused.value.cap == 5

    async def test_uncapped_org_passes(self) -> None:
        ops = OrganizationOperations(MagicMock())
        await ops._require_member_capacity(
            MagicMock(max_members=None), generate_id(), OrganizationMemberSource.ADDED
        )

    async def test_below_the_cap_passes(self) -> None:
        session = MagicMock()
        # Active members, then open invitations.
        session.execute = AsyncMock(return_value=MagicMock(scalar_one=lambda: 4))
        session.scalar = AsyncMock(return_value="new@example.com")

        ops = OrganizationOperations(session)
        await ops._require_member_capacity(
            MagicMock(id=generate_id(), max_members=10),
            generate_id(),
            OrganizationMemberSource.ADDED,
        )
