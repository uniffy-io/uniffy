"""The lifetime Free organization limit refuses at the limit, exempts operators and stays off
without billing.
"""

from collections.abc import Callable
from unittest.mock import AsyncMock, MagicMock

import pytest

from uniffy.core.errors import NotFoundError
from uniffy.core.models.billing import BillingOrgCreation
from uniffy.core.types import generate_id
from uniffy.domains.billing.config import FREE_ORGS_PER_USER_ENV, reset_billing_config
from uniffy.domains.billing.errors import BillingFreeOrgLimitError
from uniffy.domains.billing.org_creations import stage_free_org_creation

USER_ID = generate_id()
ORG_ID = generate_id()


def _session(*scalars: object) -> MagicMock:
    """`scalars` answers the operator flag read under the user lock, then the Free count."""
    session = MagicMock()
    session.scalar = AsyncMock(side_effect=list(scalars))
    session.execute = AsyncMock()
    session.commit = AsyncMock()
    return session


async def _stage(session: MagicMock) -> None:
    await stage_free_org_creation(session, user_id=USER_ID, organization_id=ORG_ID)


async def test_billing_off_reads_and_writes_nothing() -> None:
    session = _session()

    await _stage(session)

    session.scalar.assert_not_awaited()
    session.add.assert_not_called()


class TestBillingOn:
    @pytest.fixture(autouse=True)
    def billing(self, enable_billing: Callable[..., None]) -> None:
        enable_billing()

    async def test_below_the_limit_the_organization_is_recorded_without_a_commit(self) -> None:
        session = _session(False, 1)

        await _stage(session)

        [claim] = [c.args[0] for c in session.add.call_args_list]
        assert isinstance(claim, BillingOrgCreation)
        assert (claim.organization_id, claim.user_id, claim.upgraded_at) == (ORG_ID, USER_ID, None)
        session.commit.assert_not_awaited()

    @pytest.mark.parametrize("held", [2, 3])
    async def test_at_or_past_the_limit_it_refuses_and_records_nothing(self, held: int) -> None:
        session = _session(False, held)

        with pytest.raises(BillingFreeOrgLimitError) as refused:
            await _stage(session)

        assert (
            str(refused.value) == "You have reached the limit of Free organizations you can create"
        )
        assert refused.value.error_reason == "billing_free_org_limit"
        session.add.assert_not_called()

    async def test_an_operator_is_exempt_and_records_nothing(self) -> None:
        session = _session(True)

        await _stage(session)

        # Only the locked operator flag is read; nothing is counted.
        session.scalar.assert_awaited_once()
        session.add.assert_not_called()

    async def test_a_missing_user_is_not_found(self) -> None:
        session = _session(None)

        with pytest.raises(NotFoundError):
            await _stage(session)

        session.add.assert_not_called()

    async def test_the_configured_limit_applies(self, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setenv(FREE_ORGS_PER_USER_ENV, "3")
        reset_billing_config()

        allowed = _session(False, 2)
        await _stage(allowed)
        refused = _session(False, 3)
        with pytest.raises(BillingFreeOrgLimitError):
            await _stage(refused)

        allowed.add.assert_called_once()
        refused.add.assert_not_called()
