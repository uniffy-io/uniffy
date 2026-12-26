"""Stored events apply once and retry on outages; every billing job sleeps while billing is off."""

from collections.abc import Callable, Iterator
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from uniffy.core.jobs import JobEnqueueOutcome, JobEnqueueResult
from uniffy.core.models.billing import BillingAccount, BillingEvent, BillingPlan, BillingStatus
from uniffy.core.types import generate_id
from uniffy.domains.billing.jobs import events, jobs, maintenance
from uniffy.domains.billing.jobs.common import Adoption
from uniffy.domains.billing.jobs.contracts import (
    APPLY_EVENT,
    CANCEL_FOR_DELETED_ORG,
    apply_event_job_id,
    cancel_job_id,
)
from uniffy.domains.billing.stripe import StripeError
from uniffy.domains.billing.sync import SubscriptionRefused
from uniffy.domains.billing.terms import TermsVersion
from uniffy.tests.unit.billing.fakes import FakeStripe, fake_session, session_opener, terms_version
from uniffy.vendor.arq import Retry

ORG_ID = generate_id()
NOW = datetime.now(UTC)


def _event(event_type: str = "customer.subscription.updated", **fields: Any) -> BillingEvent:
    values: dict[str, Any] = {
        "stripe_event_id": "evt_1",
        "type": event_type,
        "stripe_object_id": "sub_1",
        "received_at": NOW - timedelta(minutes=5),
    }
    values.update(fields)
    return BillingEvent(**values)


def _account(**fields: Any) -> BillingAccount:
    values: dict[str, Any] = {
        "organization_id": ORG_ID,
        "stripe_customer_id": "cus_1",
        "stripe_subscription_id": "sub_1",
        "plan": BillingPlan.TEAM,
        "status": BillingStatus.ACTIVE,
        "seats": 5,
    }
    values.update(fields)
    return BillingAccount(**values)


class TestDisabled:
    @pytest.mark.parametrize(
        "call",
        [
            lambda: jobs.create_checkout({}, str(ORG_ID), str(ORG_ID), "TEAM", 3),
            lambda: jobs.confirm_checkout({}, str(ORG_ID), str(ORG_ID), "cs_test_1"),
            lambda: jobs.create_portal_session({}, str(ORG_ID), str(ORG_ID)),
            lambda: jobs.preview_change({}, str(ORG_ID), "TEAM", 3),
            lambda: jobs.update_subscription({}, str(ORG_ID), str(ORG_ID), "cancel", None, None),
            lambda: jobs.list_invoices({}, str(ORG_ID), 12),
            lambda: jobs.create_terms_price({}, "TEAM", 2, 800),
            lambda: jobs.create_custom_price({}, str(ORG_ID), "TEAM", 500),
            lambda: jobs.move_price({}, str(ORG_ID), str(ORG_ID), "spring prices"),
        ],
    )
    async def test_waited_jobs_refuse_without_a_client(self, call: Callable[[], Any]) -> None:
        with patch("uniffy.domains.billing.jobs.common.StripeClient") as client:
            assert await call() == {"error": "billing_disabled"}

        client.assert_not_called()

    @pytest.mark.parametrize(
        "call",
        [
            lambda: events.apply_event({}, str(generate_id())),
            lambda: events.cancel_for_deleted_org({}, str(ORG_ID)),
            lambda: maintenance.reconcile_billing({}),
            lambda: maintenance.sync_billing_prices({}),
        ],
    )
    async def test_durable_jobs_and_schedules_return_at_once(self, call: Callable[[], Any]) -> None:
        opened = MagicMock()
        enqueue = AsyncMock()
        with (
            patch("uniffy.domains.billing.jobs.common.StripeClient") as client,
            patch.object(events, "open_session", opened),
            patch.object(maintenance, "open_session", opened),
            patch.object(maintenance, "enqueue_job_reconnecting", enqueue),
        ):
            assert await call() == {"status": "disabled"}

        client.assert_not_called()
        opened.assert_not_called()
        enqueue.assert_not_awaited()


@dataclass
class EventRun:
    event: BillingEvent
    session: MagicMock
    stripe: FakeStripe
    adopt: AsyncMock
    by_customer: AsyncMock
    record_failure: AsyncMock

    async def apply(self, job_try: int = 1) -> dict[str, str]:
        return await events.apply_event({"job_try": job_try}, str(self.event.id))


@pytest.fixture
def event_run(enable_billing: Callable[..., None]) -> Iterator[Callable[[BillingEvent], EventRun]]:
    enable_billing()
    stripe = FakeStripe()
    stripe.retrieve_subscription.return_value = {"id": "sub_1", "customer": "cus_1"}
    session = fake_session()
    with (
        patch.object(events, "open_session", session_opener(session)),
        patch.object(events, "stripe_client", MagicMock(return_value=stripe)),
        patch.object(
            events, "adopt_subscription", AsyncMock(return_value=Adoption.APPLIED)
        ) as adopt,
        patch.object(
            events, "lock_billing_account_by_customer", AsyncMock(return_value=_account())
        ) as find,
        patch.object(events, "_record_failure", AsyncMock()) as record_failure,
    ):

        def build(event: BillingEvent) -> EventRun:
            session.scalar.return_value = event
            return EventRun(event, session, stripe, adopt, find, record_failure)

        yield build


class TestApplyEvent:
    async def test_a_subscription_event_rereads_stripe_and_applies(self, event_run) -> None:
        run = event_run(_event())

        assert await run.apply() == {"status": "applied"}

        run.stripe.retrieve_subscription.assert_awaited_with("sub_1")
        run.adopt.assert_awaited_once()
        assert run.event.processed_at is not None
        assert run.event.organization_id == ORG_ID
        assert run.event.last_error_code is None
        assert run.event.attempts == 1
        run.session.commit.assert_awaited_once()

    @pytest.mark.parametrize(
        "event_type",
        [
            "customer.subscription.pending_update_expired",
            "customer.subscription.pending_update_applied",
        ],
    )
    async def test_a_waiting_change_that_ends_rereads_the_subscription(
        self, event_run, event_type: str
    ) -> None:
        # Stripe sends no subscription.updated when it drops the change, only this event.
        run = event_run(_event(event_type))

        assert await run.apply() == {"status": "applied"}

        run.stripe.retrieve_subscription.assert_awaited_with("sub_1")
        run.adopt.assert_awaited_once()
        assert run.event.processed_at is not None

    async def test_an_applied_event_is_skipped(self, event_run) -> None:
        run = event_run(_event(processed_at=NOW))

        assert await run.apply() == {"status": "skipped"}

        run.stripe.retrieve_subscription.assert_not_awaited()
        run.session.commit.assert_not_awaited()

    async def test_an_event_for_no_known_customer_is_closed_with_a_reason(self, event_run) -> None:
        run = event_run(_event())
        run.by_customer.return_value = None

        assert await run.apply() == {"status": "ignored"}

        assert run.event.processed_at is not None
        assert run.event.last_error_code == "unresolved_organization"
        run.adopt.assert_not_awaited()

    async def test_a_replaced_subscription_is_closed_as_stale(self, event_run) -> None:
        run = event_run(_event())
        run.adopt.return_value = Adoption.STALE

        assert await run.apply() == {"status": "ignored"}

        assert run.event.last_error_code == "stale_subscription"

    async def test_an_object_stripe_does_not_know_is_closed(self, event_run) -> None:
        run = event_run(_event())
        run.stripe.retrieve_subscription.side_effect = StripeError(404, None, "resource_missing")

        assert await run.apply() == {"status": "ignored"}

        assert run.event.last_error_code == "no_subscription"

    async def test_a_stripe_outage_leaves_the_event_for_a_retry(self, event_run) -> None:
        run = event_run(_event())
        run.stripe.retrieve_subscription.side_effect = StripeError(503, "api_error", None)

        with pytest.raises(Retry):
            await run.apply(job_try=1)

        assert run.event.processed_at is None
        run.session.commit.assert_not_awaited()
        run.record_failure.assert_awaited_once_with(run.event.id, "stripe_503_api_error")

    async def test_the_last_try_hands_the_event_to_the_reconcile_sweep(self, event_run) -> None:
        run = event_run(_event())
        run.stripe.retrieve_subscription.side_effect = StripeError(503, "api_error", None)

        answer = await run.apply(job_try=events.EVENT_JOB_MAX_TRIES)

        assert answer == {"status": "deferred", "code": "stripe_503_api_error"}
        assert run.event.processed_at is None

    async def test_a_price_outside_the_catalog_waits_without_retrying(self, event_run) -> None:
        run = event_run(_event())
        run.adopt.side_effect = SubscriptionRefused("unknown_price")

        assert await run.apply() == {"status": "deferred", "code": "unknown_price"}

        assert run.event.processed_at is None

    async def test_only_a_completed_checkout_moves_the_card_once_committed(self, event_run) -> None:
        checkout_run = event_run(_event("checkout.session.completed", stripe_object_id="cs_test_1"))
        checkout_run.stripe.retrieve_checkout_session.return_value = {
            "id": "cs_test_1",
            "client_reference_id": str(ORG_ID),
            "customer": "cus_1",
            "subscription": "sub_1",
        }

        async def promoted(*_args: Any) -> None:
            # The caps commit, and the organization row they lock is free, first.
            checkout_run.session.commit.assert_awaited_once()
            assert checkout_run.event.processed_at is not None

        with (
            patch.object(events, "lock_billing_account", AsyncMock(return_value=_account())),
            patch.object(
                events, "promote_checkout_card", AsyncMock(side_effect=promoted)
            ) as promote,
        ):
            assert await checkout_run.apply() == {"status": "applied"}
            promote.assert_awaited_once_with(
                checkout_run.stripe, {"id": "sub_1", "customer": "cus_1"}
            )

            promote.reset_mock()
            assert await event_run(_event()).apply() == {"status": "applied"}
            promote.assert_not_awaited()

    async def test_a_second_live_subscription_stays_unapplied_for_the_sweep(self, event_run) -> None:
        run = event_run(_event())
        run.adopt.return_value = Adoption.DUPLICATE

        answer = await run.apply(job_try=1)

        # No ARQ retry storm; the reconcile sweep picks it up and the age alert fires.
        assert answer == {"status": "deferred", "code": "duplicate_subscription"}
        assert run.event.processed_at is None
        run.session.commit.assert_not_awaited()
        run.record_failure.assert_awaited_once_with(run.event.id, "duplicate_subscription")


@dataclass
class CancelRun:
    session: MagicMock
    stripe: FakeStripe
    apply: AsyncMock
    lock: AsyncMock


class TestCancelForDeletedOrganization:
    @pytest.fixture
    def run(self, enable_billing: Callable[..., None]) -> Iterator[CancelRun]:
        enable_billing()
        stripe = FakeStripe()
        session = fake_session()
        # Organization.deleted_at
        session.scalar.return_value = NOW
        with (
            patch.object(events, "open_session", session_opener(session)),
            patch.object(events, "stripe_client", MagicMock(return_value=stripe)),
            patch.object(events, "lock_billing_account", AsyncMock(return_value=_account())) as lock,
            patch.object(events, "stage_subscription", AsyncMock(return_value=True)) as apply,
        ):
            yield CancelRun(session, stripe, apply, lock)

    async def test_the_subscription_ends_at_once(self, run: CancelRun) -> None:
        canceled = {"id": "sub_1", "status": "canceled"}
        run.stripe.cancel_subscription.return_value = canceled

        assert await events.cancel_for_deleted_org({}, str(ORG_ID)) == {"status": "canceled"}

        run.stripe.cancel_subscription.assert_awaited_once_with("sub_1")
        assert run.apply.await_args.args[2] is canceled
        run.session.commit.assert_awaited_once()
        run.stripe.expire_checkout_session.assert_not_awaited()

    async def test_an_open_checkout_can_no_longer_be_paid(self, run: CancelRun) -> None:
        account = _account(
            stripe_subscription_id=None,
            status=BillingStatus.NONE,
            pending_checkout_session_id="cs_open",
            pending_checkout_expires_at=NOW + timedelta(minutes=30),
        )
        run.lock.return_value = account

        assert await events.cancel_for_deleted_org({}, str(ORG_ID)) == {"status": "canceled"}

        assert run.stripe.expire_checkout_session.await_args.args[0] == "cs_open"
        assert account.pending_checkout_session_id is None
        run.stripe.cancel_subscription.assert_not_awaited()
        run.session.commit.assert_awaited_once()

    async def test_a_lapsed_checkout_needs_nothing(self, run: CancelRun) -> None:
        run.lock.return_value = _account(
            stripe_subscription_id=None,
            status=BillingStatus.NONE,
            pending_checkout_session_id="cs_old",
            pending_checkout_expires_at=NOW - timedelta(minutes=1),
        )

        assert await events.cancel_for_deleted_org({}, str(ORG_ID)) == {"status": "skipped"}

        run.stripe.expire_checkout_session.assert_not_awaited()

    async def test_a_restored_organization_keeps_paying(self, run: CancelRun) -> None:
        run.session.scalar.return_value = None

        assert await events.cancel_for_deleted_org({}, str(ORG_ID)) == {"status": "skipped"}

        run.stripe.cancel_subscription.assert_not_awaited()

    async def test_an_outage_retries_then_leaves_it_to_reconcile(self, run: CancelRun) -> None:
        run.stripe.cancel_subscription.side_effect = StripeError(None, "connection", "timeout")

        with pytest.raises(Retry):
            await events.cancel_for_deleted_org({"job_try": 1}, str(ORG_ID))
        answer = await events.cancel_for_deleted_org(
            {"job_try": events.EVENT_JOB_MAX_TRIES}, str(ORG_ID)
        )

        assert answer == {"status": "deferred"}


class TestEventBackoff:
    @pytest.mark.parametrize(
        ("attempts", "minutes"), [(1, 1), (2, 2), (3, 4), (6, 32), (7, 60), (1000, 60)]
    )
    def test_each_failure_doubles_the_wait_up_to_an_hour(self, attempts: int, minutes: int) -> None:
        assert events.retry_delay(attempts) == timedelta(minutes=minutes)

    async def test_a_failure_sets_the_next_attempt(self) -> None:
        session = fake_session()
        # The attempts count after this failure, as the update returns it.
        session.scalar.return_value = 3
        event_id = generate_id()
        with patch.object(events, "open_session", session_opener(session)):
            await events._record_failure(event_id, "unknown_price")

        backoff = session.execute.await_args.args[0].compile().params["next_attempt_at"]
        assert timedelta(minutes=4) - timedelta(seconds=5) < backoff - NOW < timedelta(minutes=5)
        session.commit.assert_awaited_once()


class TestSchedules:
    async def test_reconcile_queues_with_the_shared_job_ids(
        self, enable_billing: Callable[..., None]
    ) -> None:
        enable_billing()
        event_id = generate_id()
        session = fake_session()
        session.scalar.return_value = NOW - timedelta(minutes=10)
        enqueue = AsyncMock(
            return_value=JobEnqueueResult(job=MagicMock(), outcome=JobEnqueueOutcome.ENQUEUED)
        )
        with (
            patch.object(maintenance, "open_session", session_opener(session)),
            patch.object(maintenance, "_due_events", AsyncMock(return_value=[event_id])),
            patch.object(maintenance, "_deleted_still_billing", AsyncMock(return_value=[ORG_ID])),
            patch.object(maintenance, "_lapsed_comps", AsyncMock(return_value=[])),
            patch.object(maintenance, "queue_due_customers", AsyncMock(return_value=0)),
            patch.object(maintenance, "_lapsed_special_terms", AsyncMock(return_value=[])),
            patch.object(maintenance, "_unswept_terms", AsyncMock(return_value=[])),
            patch.object(maintenance, "enqueue_job_reconnecting", enqueue),
        ):
            answer = await maintenance.reconcile_billing({})

        assert answer == {
            "events": 1,
            "cancels": 1,
            "expired_comps": 0,
            "expired_special_terms": 0,
            "caps_sweeps": 0,
            "customers": 0,
        }
        assert [call.args[0] for call in enqueue.await_args_list] == [
            APPLY_EVENT,
            CANCEL_FOR_DELETED_ORG,
        ]
        apply_call, cancel_call = (call.kwargs for call in enqueue.await_args_list)
        assert apply_call == {
            "_job_id": apply_event_job_id(event_id),
            "billing_event_id": str(event_id),
        }
        assert cancel_call == {"_job_id": cancel_job_id(ORG_ID), "organization_id": str(ORG_ID)}

    async def test_one_failing_comp_expiry_leaves_the_others_to_run(
        self, enable_billing: Callable[..., None]
    ) -> None:
        enable_billing()
        broken, lapsed = generate_id(), generate_id()

        async def lock(_session: Any, organization_id: Any) -> BillingAccount:
            if organization_id == broken:
                raise RuntimeError("row is gone")
            return _account(organization_id=organization_id)

        session = fake_session()
        # No unprocessed event to measure.
        session.scalar.return_value = None
        with (
            patch.object(maintenance, "open_session", session_opener(session)),
            patch.object(maintenance, "_due_events", AsyncMock(return_value=[])),
            patch.object(maintenance, "_deleted_still_billing", AsyncMock(return_value=[])),
            patch.object(maintenance, "_lapsed_comps", AsyncMock(return_value=[broken, lapsed])),
            patch.object(maintenance, "queue_due_customers", AsyncMock(return_value=0)),
            patch.object(maintenance, "_lapsed_special_terms", AsyncMock(return_value=[])),
            patch.object(maintenance, "_unswept_terms", AsyncMock(return_value=[])),
            patch.object(maintenance, "lock_billing_account", AsyncMock(side_effect=lock)),
            patch.object(maintenance, "stage_comp_expiry", AsyncMock(return_value=True)) as expire,
        ):
            answer = await maintenance.reconcile_billing({})

        assert answer == {
            "events": 0,
            "cancels": 0,
            "expired_comps": 1,
            "expired_special_terms": 0,
            "caps_sweeps": 0,
            "customers": 0,
        }
        assert expire.await_args.args[1].organization_id == lapsed

    async def test_lapsed_special_terms_expire_and_unfinished_sweeps_are_queued_again(
        self, enable_billing: Callable[..., None]
    ) -> None:
        enable_billing()
        lapsed = generate_id()
        terms_id = generate_id()
        cursor = generate_id()
        session = fake_session()
        session.scalar.return_value = None
        sweep = AsyncMock(return_value=True)
        with (
            patch.object(maintenance, "open_session", session_opener(session)),
            patch.object(maintenance, "_due_events", AsyncMock(return_value=[])),
            patch.object(maintenance, "_deleted_still_billing", AsyncMock(return_value=[])),
            patch.object(maintenance, "_lapsed_comps", AsyncMock(return_value=[])),
            patch.object(maintenance, "queue_due_customers", AsyncMock(return_value=0)),
            patch.object(maintenance, "_lapsed_special_terms", AsyncMock(return_value=[lapsed])),
            patch.object(
                maintenance,
                "_unswept_terms",
                AsyncMock(return_value=[(BillingPlan.TEAM, terms_id, cursor)]),
            ),
            patch.object(
                maintenance,
                "lock_billing_account",
                AsyncMock(return_value=_account(organization_id=lapsed)),
            ),
            patch.object(
                maintenance, "stage_special_terms_expiry", AsyncMock(return_value=True)
            ) as expire,
            patch.object(maintenance, "queue_caps_reapply", sweep),
        ):
            answer = await maintenance.reconcile_billing({})

        assert (answer["expired_special_terms"], answer["caps_sweeps"]) == (1, 1)
        assert expire.await_args.args[1].organization_id == lapsed
        # A stopped sweep resumes where its clean walk reached.
        sweep.assert_awaited_once_with(BillingPlan.TEAM, terms_id, after=cursor)

    @pytest.mark.parametrize("stored", [True, False], ids=["all-priced", "nothing-stored"])
    async def test_stripe_is_not_asked_while_no_stored_version_lacks_a_price(
        self,
        enable_billing: Callable[..., None],
        stored_terms: list[TermsVersion],
        stored: bool,
    ) -> None:
        enable_billing()
        if stored:
            stored_terms.extend([
                terms_version(BillingPlan.FREE, 1),
                terms_version(BillingPlan.TEAM, 1, price_id="price_team"),
                terms_version(BillingPlan.BUSINESS, 2, price_id="price_business_v2"),
            ])
        with (
            patch.object(maintenance, "open_session", session_opener(fake_session())),
            patch.object(maintenance, "stripe_client") as client,
        ):
            assert await maintenance.sync_billing_prices({}) == {"status": "fresh"}

        client.assert_not_called()

    async def test_an_unpriced_current_version_takes_its_lookup_key_price(
        self, enable_billing: Callable[..., None], stored_terms: list[TermsVersion]
    ) -> None:
        enable_billing()
        stored_terms.extend([
            terms_version(BillingPlan.TEAM, 1),
            terms_version(BillingPlan.BUSINESS, 1),
            terms_version(BillingPlan.BUSINESS, 2, price_id="price_business_v2"),
        ])
        stripe = FakeStripe()
        stripe.list_prices.return_value = [
            _price("price_team", "uniffy_team_monthly"),
            _price("price_usd", "uniffy_team_monthly", currency="usd"),
        ]
        with (
            patch.object(maintenance, "open_session", session_opener(fake_session())),
            patch.object(maintenance, "stripe_client", MagicMock(return_value=stripe)),
            patch.object(
                maintenance, "stage_terms_price_id", AsyncMock(return_value=True)
            ) as record,
        ):
            assert await maintenance.sync_billing_prices({}) == {"status": "synced", "prices": 1}

        # Business's current version has its price, so only Team's lookup key is asked for.
        assert stripe.list_prices.await_args.args[0] == ["uniffy_team_monthly"]
        record.assert_awaited_once()
        assert record.await_args.args[1] is BillingPlan.TEAM
        assert record.await_args.kwargs == {"price_id": "price_team", "unit_amount": 700}

    async def test_a_lookup_key_price_of_another_amount_records_nothing(
        self, enable_billing: Callable[..., None], stored_terms: list[TermsVersion]
    ) -> None:
        enable_billing()
        stored_terms.append(terms_version(BillingPlan.TEAM, 1))
        stripe = FakeStripe()
        stripe.list_prices.return_value = [
            _price("price_team", "uniffy_team_monthly", unit_amount=900)
        ]
        with (
            patch.object(maintenance, "open_session", session_opener(fake_session())),
            patch.object(maintenance, "stripe_client", MagicMock(return_value=stripe)),
            patch.object(
                maintenance, "stage_terms_price_id", AsyncMock(return_value=False)
            ) as record,
        ):
            assert await maintenance.sync_billing_prices({}) == {"status": "synced", "prices": 0}

        assert record.await_args.kwargs == {"price_id": "price_team", "unit_amount": 900}


def _price(price_id: str, lookup_key: str, **fields: Any) -> dict[str, Any]:
    price: dict[str, Any] = {
        "id": price_id,
        "lookup_key": lookup_key,
        "active": True,
        "type": "recurring",
        "currency": "eur",
        "unit_amount": 700,
        "recurring": {"interval": "month", "interval_count": 1, "usage_type": "licensed"},
    }
    price.update(fields)
    return price


@pytest.mark.parametrize(
    "fields",
    [
        {"active": False},
        {"currency": "usd"},
        {"type": "one_time"},
        {"recurring": {"interval": "year", "interval_count": 1, "usage_type": "licensed"}},
        {"recurring": {"interval": "month", "interval_count": 1, "usage_type": "metered"}},
        {"lookup_key": "someone_elses_price"},
    ],
)
def test_only_an_active_monthly_seat_price_in_the_catalog_currency_is_sold(
    fields: dict[str, Any],
) -> None:
    price = {**_price("price_1", "uniffy_team_monthly"), **fields}

    assert maintenance._listed_price(price) is None
