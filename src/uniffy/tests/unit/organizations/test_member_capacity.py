"""The member cap counts pending invitations when inviting and active members when joining."""

from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from uniffy.core.errors import MemberLimitReachedError, NotFoundError, ValidationError
from uniffy.core.models.login.organization_member import OrganizationMemberSource
from uniffy.core.types import generate_id
from uniffy.domains.organizations.caps import stage_organization_caps
from uniffy.domains.organizations.operations import OrganizationOperations

_OPERATIONS = "uniffy.domains.organizations.operations"
JOINER_EMAIL = "joiner@example.com"


def _session(*results: object) -> MagicMock:
    session = MagicMock()
    session.execute = AsyncMock(side_effect=list(results))
    session.scalar = AsyncMock(return_value=JOINER_EMAIL)
    return session


def _org(cap: int | None) -> MagicMock:
    return MagicMock(scalar_one_or_none=lambda: MagicMock(id=generate_id(), max_members=cap))


def _count(value: int) -> MagicMock:
    return MagicMock(scalar_one=lambda: value)


def _no_key_update(statement: Any) -> bool:
    """FOR NO KEY UPDATE: conflicts with member adds, not with foreign key inserts."""
    lock = statement._for_update_arg
    return lock is not None and lock.key_share is True and lock.read is False


class TestInviteCapacity:
    async def test_pending_invitations_fill_the_remaining_places(self) -> None:
        session = _session(_org(5), _count(3), _count(2))

        with pytest.raises(MemberLimitReachedError) as refused:
            await OrganizationOperations(session).require_invite_capacity(generate_id())

        assert refused.value.cap == 5

    async def test_a_free_place_admits_the_invitation(self) -> None:
        session = _session(_org(5), _count(3), _count(1))

        await OrganizationOperations(session).require_invite_capacity(generate_id())

        assert session.execute.await_count == 3

    async def test_an_uncapped_organization_counts_nothing(self) -> None:
        session = _session(_org(None))

        await OrganizationOperations(session).require_invite_capacity(generate_id())

        assert session.execute.await_count == 1

    async def test_the_organization_row_is_locked_without_blocking_foreign_keys(self) -> None:
        session = _session(_org(None))

        await OrganizationOperations(session).require_invite_capacity(generate_id())

        assert _no_key_update(session.execute.await_args.args[0])

    async def test_a_missing_organization_is_not_found(self) -> None:
        session = _session(MagicMock(scalar_one_or_none=lambda: None))

        with pytest.raises(NotFoundError):
            await OrganizationOperations(session).require_invite_capacity(generate_id())


class TestJoinCapacity:
    async def test_accepting_an_invitation_counts_active_members_only(self) -> None:
        session = _session(_count(4))

        await OrganizationOperations(session)._require_member_capacity(
            MagicMock(id=generate_id(), max_members=5),
            generate_id(),
            OrganizationMemberSource.INVITE,
        )

        assert session.execute.await_count == 1
        session.scalar.assert_not_awaited()

    async def test_a_full_organization_refuses_with_the_typed_reason(self) -> None:
        session = _session(_count(5))

        with pytest.raises(MemberLimitReachedError) as refused:
            await OrganizationOperations(session)._require_member_capacity(
                MagicMock(id=generate_id(), max_members=5),
                generate_id(),
                OrganizationMemberSource.INVITE,
            )

        # Handlers that already map ValidationError keep answering INVALID_ARGUMENT.
        assert isinstance(refused.value, ValidationError)

    @pytest.mark.parametrize(
        "source",
        [
            OrganizationMemberSource.ADDED,
            OrganizationMemberSource.SCIM,
            OrganizationMemberSource.JIT,
        ],
    )
    async def test_a_join_without_an_invitation_leaves_open_invitations_their_seats(
        self, source: OrganizationMemberSource
    ) -> None:
        session = _session(_count(3), _count(2))

        with pytest.raises(MemberLimitReachedError):
            await OrganizationOperations(session)._require_member_capacity(
                MagicMock(id=generate_id(), max_members=5), generate_id(), source
            )

    async def test_the_joiners_own_invitation_holds_no_extra_seat(self) -> None:
        org_id = generate_id()
        session = _session(_count(3))
        pending = AsyncMock(return_value=1)

        with patch(f"{_OPERATIONS}.count_pending_invitations", pending):
            await OrganizationOperations(session)._require_member_capacity(
                MagicMock(id=org_id, max_members=5), generate_id(), OrganizationMemberSource.ADDED
            )

        pending.assert_awaited_once_with(session, org_id, excluding_email=JOINER_EMAIL)


class TestCapWrite:
    async def test_the_cap_write_locks_the_row_without_blocking_foreign_keys(self) -> None:
        session = MagicMock()
        session.scalar = AsyncMock(return_value=MagicMock())

        await stage_organization_caps(session, generate_id(), plan="team", max_members=4)

        assert _no_key_update(session.scalar.await_args.args[0])
