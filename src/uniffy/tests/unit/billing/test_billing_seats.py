"""The seat floor covers active members always and open invitations whenever the cap drops."""

from collections.abc import Iterator
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import pytest

from uniffy.core.types import generate_id
from uniffy.domains.billing.errors import (
    BillingSeatsBelowInvitationsError,
    BillingSeatsBelowMembersError,
)
from uniffy.domains.billing.seats import require_seats_cover_members
from uniffy.tests.unit.billing.fakes import fake_session

_MODULE = "uniffy.domains.billing.seats"
ORG_ID = generate_id()


class Counts(SimpleNamespace):
    active: AsyncMock
    pending: AsyncMock


@pytest.fixture
def counts() -> Iterator[Counts]:
    with (
        patch(f"{_MODULE}.count_active_members", AsyncMock(return_value=1)) as active,
        patch(f"{_MODULE}.count_pending_invitations", AsyncMock(return_value=1)) as pending,
    ):
        yield Counts(active=active, pending=pending)


def _session(member_cap: int | None):
    session = fake_session()
    session.scalar.return_value = member_cap
    return session


async def test_seats_below_the_active_members_refuse(counts: Counts) -> None:
    counts.active.return_value = 3

    with pytest.raises(BillingSeatsBelowMembersError):
        await require_seats_cover_members(_session(5), ORG_ID, 2)


async def test_lowering_the_cap_below_open_invitations_refuses(counts: Counts) -> None:
    with pytest.raises(BillingSeatsBelowInvitationsError) as refused:
        await require_seats_cover_members(_session(2), ORG_ID, 1)

    assert "1 active members and 1 pending invitations" in str(refused.value)


async def test_an_uncapped_organization_counts_its_invitations(counts: Counts) -> None:
    with pytest.raises(BillingSeatsBelowInvitationsError):
        await require_seats_cover_members(_session(None), ORG_ID, 1)


@pytest.mark.parametrize(("member_cap", "seats"), [(2, 2), (2, 3), (10, 2)])
async def test_seats_covering_members_and_invitations_pass(
    counts: Counts, member_cap: int, seats: int
) -> None:
    await require_seats_cover_members(_session(member_cap), ORG_ID, seats)


async def test_raising_the_cap_never_refuses_on_invitations(counts: Counts) -> None:
    # Invitations left over from a larger comp: more seats help, so they never block.
    counts.pending.return_value = 6

    await require_seats_cover_members(_session(2), ORG_ID, 3)

    counts.pending.assert_not_awaited()
