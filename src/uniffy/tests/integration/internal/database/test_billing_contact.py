"""The Stripe customer carries the current owner's address and ends before the organization does."""

from collections.abc import AsyncGenerator, Callable
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace as NS
from typing import Any, Self
from unittest.mock import AsyncMock, MagicMock
from uuid import UUID

import pytest
import pytest_asyncio
from sqlalchemy import select, update

from uniffy.core.errors import FailedPreconditionError
from uniffy.core.jobs import JobEnqueueOutcome, JobEnqueueResult
from uniffy.core.models.billing import BillingAccount, BillingPlan, BillingStatus
from uniffy.core.models.login.organization import Organization
from uniffy.core.models.login.organization_member import OrganizationMember, OrganizationRole
from uniffy.core.models.login.user import User
from uniffy.core.types import generate_id
from uniffy.domains.billing import lifecycle
from uniffy.domains.billing.accounts import get_billing_account
from uniffy.domains.billing.contact import (
    FAILURE_BACKOFF,
    PURGE_GRACE,
    SETTLE_PATIENCE,
    CustomerSettlement,
    customer_settlement,
    due_contacts,
    due_settlements,
)
from uniffy.domains.billing.jobs import customer as customer_jobs
from uniffy.domains.billing.jobs import maintenance
from uniffy.domains.billing.jobs.contracts import (
    SETTLE_CUSTOMER,
    SYNC_CONTACT,
    contact_job_id,
    settle_job_id,
)
from uniffy.domains.billing.jobs.customer import CUSTOMER_JOB_MAX_TRIES, CustomerOutcome
from uniffy.domains.billing.stripe import StripeError
from uniffy.domains.organizations.lifecycle import PURGE_GRACE_DAYS, transfer_ownership
from uniffy.domains.organizations.purge import purge_organization
from uniffy.tests.integration.access.recording_search import recording_indexer
from uniffy.tests.integration.access.recording_storage import RecordingStorage
from uniffy.tests.integration.internal.database.billing_world import (
    locked_account,
    rolled_back_session,
    stage_org,
)

pytestmark = pytest.mark.asyncio(loop_scope="session")

PORTAL_ADDRESS = "invoices@customer.example"
_ALL = 10_000


class FakeStripe:
    """Customers in memory; a repeated idempotency key answers without acting, as Stripe does."""

    def __init__(self) -> None:
        self.emails: dict[str, str] = {}
        self.invoiced: set[str] = set()
        self.calls: list[str] = []
        self.failure: StripeError | None = None
        self._replayed: set[str] = set()

    async def __aenter__(self) -> Self:
        return self

    async def __aexit__(self, *exc: object) -> None:
        return None

    async def retrieve_customer(self, customer_id: str) -> dict[str, Any] | None:
        self._called("retrieve")
        if customer_id not in self.emails:
            return None
        return {"id": customer_id, "email": self.emails[customer_id] or None}

    async def has_invoices(self, customer_id: str) -> bool:
        self._called("has_invoices")
        return customer_id in self.invoiced

    async def update_customer(
        self, customer_id: str, form: dict[str, Any], *, idempotency_key: str
    ) -> dict[str, Any]:
        self._called("update")
        if idempotency_key not in self._replayed:
            self._replayed.add(idempotency_key)
            self.emails[customer_id] = form["email"]
        return {"id": customer_id}

    async def delete_customer(self, customer_id: str) -> dict[str, Any]:
        self._called("delete")
        del self.emails[customer_id]
        return {"id": customer_id, "deleted": True}

    def _called(self, name: str) -> None:
        self.calls.append(name)
        if self.failure is not None:
            raise self.failure


@pytest_asyncio.fixture(loop_scope="session")
async def world(database, monkeypatch, enable_billing) -> AsyncGenerator[NS]:
    enable_billing()
    stripe = FakeStripe()
    queued = AsyncMock(
        return_value=JobEnqueueResult(job=MagicMock(), outcome=JobEnqueueOutcome.ENQUEUED)
    )
    monkeypatch.setattr(lifecycle, "enqueue_job_reconnecting", queued)
    monkeypatch.setattr(customer_jobs, "stripe_client", lambda config: stripe)
    async with rolled_back_session() as session:

        @asynccontextmanager
        async def open_session() -> AsyncGenerator[Any]:
            """A closed session drops what it did not commit, like the real one."""
            try:
                yield session
            finally:
                await session.rollback()

        monkeypatch.setattr(customer_jobs, "open_session", open_session)
        monkeypatch.setattr(maintenance, "open_session", open_session)
        monkeypatch.setattr(maintenance, "enqueue_job_reconnecting", queued)
        owned = await stage_org(session)
        customer_id = f"cus_{generate_id().hex}"
        account = await locked_account(session, owned.org_id)
        account.stripe_customer_id = customer_id
        await session.commit()
        owner_email = await session.scalar(select(User.email).where(User.id == owned.owner_id))
        stripe.emails[customer_id] = owner_email
        yield NS(
            session=session,
            org_id=owned.org_id,
            owner_id=owned.owner_id,
            owner_email=owner_email,
            customer_id=customer_id,
            stripe=stripe,
            queued=queued,
        )


async def _join(world: NS, role: OrganizationRole = OrganizationRole.ADMIN) -> User:
    suffix = generate_id().hex[-12:]
    user = User(
        email=f"itbilling-{suffix}@test.local", username=f"itbilling-{suffix}", hashed_password="x"
    )
    world.session.add(user)
    await world.session.flush()
    world.session.add(OrganizationMember(user_id=user.id, organization_id=world.org_id, role=role))
    await world.session.commit()
    return user


async def _transfer(world: NS, from_id: UUID, to_id: UUID) -> None:
    await transfer_ownership(
        world.session, owner_user_id=from_id, org_id=world.org_id, new_owner_user_id=to_id
    )


async def _sync(world: NS, job_try: int = 1) -> str:
    answer = await customer_jobs.sync_contact({"job_try": job_try}, str(world.org_id))
    return answer["status"]


async def _settle(world: NS, job_try: int = 1) -> str:
    answer = await customer_jobs.settle_customer({"job_try": job_try}, str(world.org_id))
    return answer["status"]


async def _delete(world: NS, *, ago: timedelta = timedelta(0)) -> None:
    await world.session.execute(
        update(Organization)
        .where(Organization.id == world.org_id)
        .values(deleted_at=datetime.now(UTC) - ago)
    )
    await world.session.commit()


async def _customer_id(world: NS) -> str | None:
    return await world.session.scalar(
        select(BillingAccount.stripe_customer_id).where(
            BillingAccount.organization_id == world.org_id
        )
    )


async def _contact_due(world: NS, at: datetime | None = None) -> bool:
    due = await due_contacts(world.session, at or datetime.now(UTC), limit=_ALL)
    return world.org_id in due


async def _settlement_due(world: NS, at: datetime | None = None) -> bool:
    due = await due_settlements(world.session, at or datetime.now(UTC), limit=_ALL)
    return world.org_id in due


async def test_the_new_owner_gets_the_receipts(world) -> None:
    await _sync(world)
    heir = await _join(world)
    assert await _contact_due(world) is False

    await _transfer(world, world.owner_id, heir.id)

    assert await _contact_due(world) is True
    assert await _sync(world) == CustomerOutcome.UPDATED
    assert world.stripe.emails[world.customer_id] == heir.email
    assert await _contact_due(world) is False


async def test_a_customer_from_before_the_first_sync_loses_the_former_owner(world) -> None:
    heir = await _join(world)
    await _transfer(world, world.owner_id, heir.id)

    await _sync(world)

    assert world.stripe.emails[world.customer_id] == heir.email


async def test_ownership_that_comes_back_the_same_day_is_applied_again(world) -> None:
    heir = await _join(world)
    carried = []
    for giver, taker in (
        (world.owner_id, heir.id),
        (heir.id, world.owner_id),
        (world.owner_id, heir.id),
    ):
        await _transfer(world, giver, taker)
        await _sync(world)
        carried.append(world.stripe.emails[world.customer_id])

    assert carried == [heir.email, world.owner_email, heir.email]


async def test_an_address_the_owner_entered_at_stripe_stays(world) -> None:
    await _sync(world)
    world.stripe.emails[world.customer_id] = PORTAL_ADDRESS
    heir = await _join(world)
    await _transfer(world, world.owner_id, heir.id)

    assert await _sync(world) == CustomerOutcome.KEPT

    assert world.stripe.emails[world.customer_id] == PORTAL_ADDRESS
    # Answered once, so the sweep does not ask Stripe about it every minute.
    assert await _contact_due(world) is False


async def test_a_colleague_who_never_owned_it_stays_as_the_chosen_contact(world) -> None:
    accountant = await _join(world, OrganizationRole.MEMBER)
    await _sync(world)
    world.stripe.emails[world.customer_id] = accountant.email
    heir = await _join(world)
    await _transfer(world, world.owner_id, heir.id)

    assert await _sync(world) == CustomerOutcome.KEPT

    assert world.stripe.emails[world.customer_id] == accountant.email


async def test_an_address_changed_by_an_operator_follows(world) -> None:
    await _sync(world)
    renamed = f"renamed-{generate_id().hex}@test.local"
    await world.session.execute(update(User).where(User.id == world.owner_id).values(email=renamed))
    await world.session.commit()

    assert await _contact_due(world) is True
    await _sync(world)

    assert world.stripe.emails[world.customer_id] == renamed


async def test_an_organization_without_an_owner_keeps_no_address(world) -> None:
    await _sync(world)
    await world.session.execute(
        update(OrganizationMember)
        .where(OrganizationMember.organization_id == world.org_id)
        .values(is_active=False)
    )
    await world.session.commit()

    assert await _contact_due(world) is True
    await _sync(world)

    assert world.stripe.emails[world.customer_id] == ""
    assert await _contact_due(world) is False


async def test_a_customer_removed_at_stripe_is_not_asked_for_again(world) -> None:
    world.stripe.emails.clear()

    assert await _sync(world) == CustomerOutcome.GONE

    assert await _contact_due(world) is False


async def test_a_refused_sync_backs_off_and_is_found_again(world) -> None:
    world.stripe.failure = StripeError(403, "invalid_request_error", None)

    assert await _sync(world) == CustomerOutcome.DEFERRED

    now = datetime.now(UTC)
    assert await _contact_due(world, now) is False
    assert await _contact_due(world, now + FAILURE_BACKOFF + timedelta(minutes=1)) is True

    world.stripe.failure = None
    await _sync(world)
    assert await _contact_due(world, now + FAILURE_BACKOFF + timedelta(minutes=1)) is False


@pytest.mark.parametrize("run", [_sync, _settle], ids=["sync", "settle"])
async def test_an_outage_is_retried_a_few_times_and_then_left_to_the_sweep(
    world, run: Callable[..., Any]
) -> None:
    await _delete(world) if run is _settle else None
    world.stripe.failure = StripeError(None, "connection", "timeout")

    for job_try in range(1, CUSTOMER_JOB_MAX_TRIES):
        with pytest.raises(customer_jobs.Retry):
            await run(world, job_try)

    assert await run(world, CUSTOMER_JOB_MAX_TRIES) == CustomerOutcome.DEFERRED


async def test_a_customer_without_invoices_is_deleted_before_the_purge(world) -> None:
    await _delete(world)

    assert await lifecycle.billing_stop_pending(world.session, world.org_id) is True
    world.queued.assert_awaited_once()
    assert world.queued.await_args.args == (SETTLE_CUSTOMER,)

    assert await _settle(world) == CustomerOutcome.DELETED
    assert world.stripe.emails == {}
    assert await _customer_id(world) is None
    assert await lifecycle.billing_stop_pending(world.session, world.org_id) is False


async def test_a_customer_with_invoices_stays_without_its_address(world) -> None:
    world.stripe.invoiced.add(world.customer_id)
    world.stripe.emails[world.customer_id] = PORTAL_ADDRESS
    await _delete(world)

    assert await _settle(world) == CustomerOutcome.CLEARED

    assert world.stripe.emails == {world.customer_id: ""}
    assert await _customer_id(world) == world.customer_id
    assert await lifecycle.billing_stop_pending(world.session, world.org_id) is False
    assert await _settle(world) == CustomerOutcome.SKIPPED


async def test_an_organization_restored_after_the_settlement_gets_its_address_back(world) -> None:
    await _sync(world)
    world.stripe.invoiced.add(world.customer_id)
    await _delete(world)
    await _settle(world)
    await world.session.execute(
        update(Organization).where(Organization.id == world.org_id).values(deleted_at=None)
    )
    await world.session.commit()

    assert await _contact_due(world) is True
    assert await _sync(world) == CustomerOutcome.UPDATED

    assert world.stripe.emails[world.customer_id] == world.owner_email


async def test_the_sweep_settles_shortly_before_the_purge(world) -> None:
    await _delete(world, ago=PURGE_GRACE - timedelta(days=2))
    now = datetime.now(UTC)

    assert await _settlement_due(world, now) is False
    assert await _settlement_due(world, now + timedelta(days=1, hours=1)) is True
    await _settle(world)
    assert await _settlement_due(world, now + timedelta(days=1, hours=1)) is False


@pytest.mark.parametrize("deleted", [False, True], ids=["changed_hands", "near_its_purge"])
async def test_the_sweep_queues_work_whose_job_was_lost(world, deleted: bool) -> None:
    if deleted:
        await _delete(world, ago=PURGE_GRACE)

    assert await maintenance.queue_due_customers(datetime.now(UTC)) >= 1

    expected = (
        (SETTLE_CUSTOMER, settle_job_id(world.org_id))
        if deleted
        else (SYNC_CONTACT, contact_job_id(world.org_id))
    )
    queued = [(call.args[0], call.kwargs["_job_id"]) for call in world.queued.await_args_list]
    assert [entry for entry in queued if str(world.org_id) in entry[1]] == [expected]


async def test_a_live_subscription_is_ended_first(world) -> None:
    account = await locked_account(world.session, world.org_id)
    account.stripe_subscription_id = f"sub_{generate_id().hex}"
    account.plan = BillingPlan.TEAM
    account.status = BillingStatus.ACTIVE
    await world.session.commit()
    await _delete(world, ago=PURGE_GRACE)

    assert await _settlement_due(world) is False
    assert await _settle(world) == CustomerOutcome.SKIPPED
    assert await lifecycle.billing_stop_pending(world.session, world.org_id) is True
    assert world.stripe.calls == []


@pytest.mark.parametrize("operation", [_sync, _settle], ids=["sync", "settle"])
async def test_nothing_reaches_stripe_from_the_wrong_side_of_a_deletion(
    world, operation: Callable[..., Any]
) -> None:
    """A deleted organization is settled, not synced, and a restored one is not settled."""
    if operation is _sync:
        await _delete(world)

    assert await operation(world) == CustomerOutcome.SKIPPED

    assert world.stripe.calls == []


async def test_a_customer_already_gone_does_not_hold_the_purge(world) -> None:
    world.stripe.emails.clear()
    await _delete(world)

    assert await _settle(world) == CustomerOutcome.GONE

    assert await lifecycle.billing_stop_pending(world.session, world.org_id) is False


async def test_a_customer_stripe_keeps_refusing_holds_the_purge_only_so_long(world) -> None:
    world.stripe.failure = StripeError(403, "invalid_request_error", None)
    await _delete(world, ago=PURGE_GRACE)
    assert await _settle(world) == CustomerOutcome.DEFERRED
    assert await lifecycle.billing_stop_pending(world.session, world.org_id) is True

    later = datetime.now(UTC) + SETTLE_PATIENCE + timedelta(minutes=1)
    assert await _settlement_due(world, datetime.now(UTC) + FAILURE_BACKOFF * 2) is True
    assert await _settlement_due(world, later) is False
    account = await get_billing_account(world.session, world.org_id)
    settlement = await customer_settlement(world.session, account, later)
    assert settlement is CustomerSettlement.ABANDONED


async def test_an_organization_deleted_long_ago_still_gets_its_attempts(world) -> None:
    await _delete(world, ago=PURGE_GRACE * 4)

    assert await _settlement_due(world, datetime.now(UTC)) is True
    assert await lifecycle.billing_stop_pending(world.session, world.org_id) is True
    assert await _settle(world) == CustomerOutcome.DELETED
    assert await lifecycle.billing_stop_pending(world.session, world.org_id) is False


async def test_a_failing_sync_does_not_use_up_the_time_to_settle(world) -> None:
    world.stripe.failure = StripeError(403, "invalid_request_error", None)
    assert await _sync(world) == CustomerOutcome.DEFERRED

    await _delete(world, ago=PURGE_GRACE)

    assert await _settlement_due(world, datetime.now(UTC) + SETTLE_PATIENCE * 2) is True


async def test_billing_switched_off_holds_nothing_and_calls_nobody(
    world, monkeypatch: pytest.MonkeyPatch
) -> None:
    await _delete(world)
    monkeypatch.setattr(lifecycle, "billing_enabled", lambda: False)
    monkeypatch.setattr(customer_jobs, "load_billing_config", lambda: None)

    assert await lifecycle.billing_stop_pending(world.session, world.org_id) is False
    await lifecycle.queue_billing_contact_sync(world.session, world.org_id)
    assert await _sync(world) == CustomerOutcome.DISABLED
    assert await _settle(world) == CustomerOutcome.DISABLED

    world.queued.assert_not_awaited()
    assert world.stripe.calls == []


async def test_the_purge_waits_for_the_customer_and_then_runs(world) -> None:
    await _delete(world)

    async def purge() -> bool:
        return await purge_organization(
            world.session,
            world.org_id,
            storage=RecordingStorage(),
            search_indexer=recording_indexer(),
            actor_user_id=None,
        )

    with pytest.raises(FailedPreconditionError):
        await purge()
    await _settle(world)

    assert await purge() is True
    assert world.stripe.emails == {}


async def test_a_purge_that_stopped_halfway_is_not_held_again(world) -> None:
    world.stripe.invoiced.add(world.customer_id)
    await _delete(world)
    await world.session.execute(
        update(Organization)
        .where(Organization.id == world.org_id)
        .values(purge_started_at=datetime.now(UTC))
    )
    await world.session.commit()

    assert await lifecycle.billing_stop_pending(world.session, world.org_id) is False


async def test_a_change_of_owner_is_queued_only_for_a_stripe_customer(world) -> None:
    await lifecycle.queue_billing_contact_sync(world.session, world.org_id)
    world.queued.assert_awaited_once()
    assert world.queued.await_args.args == (SYNC_CONTACT,)
    assert world.queued.await_args.kwargs["organization_id"] == str(world.org_id)
    world.queued.reset_mock()

    without = await stage_org(world.session)
    await lifecycle.queue_billing_contact_sync(world.session, without.org_id)
    world.queued.assert_not_awaited()


async def test_a_queue_that_is_down_never_reaches_the_caller(world) -> None:
    world.queued.side_effect = OSError("down")

    await lifecycle.queue_billing_contact_sync(world.session, world.org_id)


@pytest.mark.parametrize(
    ("status", "paid"),
    [
        (BillingStatus.ACTIVE, True),
        (BillingStatus.PAST_DUE, True),
        (BillingStatus.UNPAID, False),
        (BillingStatus.CANCELED, False),
    ],
)
async def test_only_a_plan_that_is_held_counts_as_paid(
    world, status: BillingStatus, paid: bool
) -> None:
    free = await stage_org(world.session)
    account = await locked_account(world.session, world.org_id)
    account.stripe_subscription_id = f"sub_{generate_id().hex}"
    account.plan = BillingPlan.TEAM
    account.status = status
    await world.session.commit()

    found = await lifecycle.paid_organization_ids(world.session, [world.org_id, free.org_id])

    assert found == ({world.org_id} if paid else set())


async def test_the_settlement_follows_the_organization_grace_period() -> None:
    assert timedelta(days=PURGE_GRACE_DAYS) == PURGE_GRACE
