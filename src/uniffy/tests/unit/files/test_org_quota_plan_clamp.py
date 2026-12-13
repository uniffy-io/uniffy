"""With billing on, an org admin cannot lift the organization storage quota past the plan."""

from collections.abc import Iterator
from dataclasses import dataclass, field
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from uniffy.core.models.billing import BillingAccount, BillingPlan, BillingStatus
from uniffy.core.models.files.storage_quota import StorageQuota
from uniffy.core.types import generate_id
from uniffy.domains.billing.catalog import GIB
from uniffy.domains.billing.errors import BillingStorageQuotaLockedError
from uniffy.domains.files.quota.operations import QuotaOperations


@pytest.fixture(autouse=True)
def shipped_plan_terms() -> Iterator[None]:
    """The plan caps come from the terms shipped in the catalog."""
    with patch("uniffy.domains.billing.terms.stored_terms_versions", AsyncMock(return_value=[])):
        yield


@dataclass
class Harness:
    ops: QuotaOperations
    session: MagicMock
    quota: StorageQuota
    # Every row read through `session.scalar`, in order, with its lock.
    reads: list[Any] = field(default_factory=list)

    def locked_entities(self) -> list[tuple[type, bool]]:
        return [
            (statement.column_descriptions[0]["entity"], statement._for_update_arg.read)
            for statement in self.reads
            if statement._for_update_arg is not None
        ]


def _harness(quota: StorageQuota, account: BillingAccount | None = None) -> Harness:
    session = MagicMock()
    session.commit = AsyncMock()
    session.refresh = AsyncMock()
    ops = QuotaOperations(session)
    ops._require_admin = AsyncMock()
    ops.get_org_quota = AsyncMock(return_value=quota)
    harness = Harness(ops=ops, session=session, quota=quota)

    async def scalar(statement: Any) -> object:
        harness.reads.append(statement)
        entity = statement.column_descriptions[0]["entity"]
        return quota if entity is StorageQuota else account

    session.scalar = AsyncMock(side_effect=scalar)
    return harness


def _free_quota(organization_id) -> StorageQuota:
    return StorageQuota(organization_id=organization_id, org_quota_bytes=10 * GIB, enforce=True)


async def test_without_billing_the_quota_can_be_cleared() -> None:
    org_id = generate_id()
    harness = _harness(_free_quota(org_id))

    quota = await harness.ops.set_org_quota(
        generate_id(), org_id, org_quota_bytes=None, enforce=False
    )

    assert quota.org_quota_bytes is None
    assert quota.enforce is False
    harness.session.commit.assert_awaited_once()


@pytest.mark.usefixtures("billing_on")
async def test_with_billing_raising_past_the_plan_writes_nothing() -> None:
    org_id = generate_id()
    harness = _harness(_free_quota(org_id))

    with pytest.raises(BillingStorageQuotaLockedError):
        await harness.ops.set_org_quota(
            generate_id(), org_id, org_quota_bytes=50 * GIB, enforce=True
        )

    harness.session.commit.assert_not_awaited()
    assert harness.quota.org_quota_bytes == 10 * GIB


@pytest.mark.usefixtures("billing_on")
async def test_with_billing_a_kept_enforcement_flag_is_read_from_the_row() -> None:
    org_id = generate_id()
    quota = _free_quota(org_id)
    quota.enforce = False
    harness = _harness(quota)

    with pytest.raises(BillingStorageQuotaLockedError):
        await harness.ops.set_org_quota(generate_id(), org_id, org_quota_bytes=5 * GIB)

    harness.session.commit.assert_not_awaited()


@pytest.mark.usefixtures("billing_on")
async def test_with_billing_lowering_the_quota_is_allowed() -> None:
    org_id = generate_id()
    harness = _harness(_free_quota(org_id))

    quota = await harness.ops.set_org_quota(
        generate_id(), org_id, org_quota_bytes=5 * GIB, enforce=True
    )

    assert quota.org_quota_bytes == 5 * GIB
    harness.session.commit.assert_awaited_once()


@pytest.mark.usefixtures("billing_on")
async def test_the_clamp_reads_under_the_plan_writers_lock_order() -> None:
    # Billing row first, shared, then the quota row: a concurrent plan change waits for this
    # commit, so the clamp and the cap it was checked against cannot drift apart.
    org_id = generate_id()
    account = BillingAccount(
        organization_id=org_id, plan=BillingPlan.TEAM, status=BillingStatus.ACTIVE, seats=4
    )
    harness = _harness(_free_quota(org_id), account)

    quota = await harness.ops.set_org_quota(
        generate_id(), org_id, org_quota_bytes=900 * GIB, enforce=True
    )

    assert quota.org_quota_bytes == 900 * GIB
    assert harness.locked_entities() == [(BillingAccount, True), (StorageQuota, False)]


async def test_without_billing_only_the_quota_row_is_locked() -> None:
    org_id = generate_id()
    harness = _harness(_free_quota(org_id))

    await harness.ops.set_org_quota(generate_id(), org_id, org_quota_bytes=500 * GIB)

    assert harness.locked_entities() == [(StorageQuota, False)]
