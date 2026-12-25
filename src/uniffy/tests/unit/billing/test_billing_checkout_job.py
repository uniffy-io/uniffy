"""The checkout job reuses one open session per organization and never sells a second plan."""

from collections.abc import Callable, Iterator
from dataclasses import dataclass, replace
from datetime import UTC, datetime, timedelta
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from uniffy.core.models.billing import BillingAccount, BillingPlan, BillingStatus
from uniffy.core.models.login.organization_member import OrganizationRole
from uniffy.core.types import generate_id
from uniffy.domains.billing.config import BillingTaxMode, CheckoutReturn
from uniffy.domains.billing.contact import OwnerContact
from uniffy.domains.billing.errors import (
    BillingActorRefusedError,
    BillingCheckoutPendingError,
    BillingReason,
    BillingSubscriptionExistsError,
    billing_error,
)
from uniffy.domains.billing.jobs import checkout, jobs
from uniffy.domains.billing.jobs.common import Adoption
from uniffy.domains.billing.stripe import StripeError, flatten_form, form_digest
from uniffy.domains.billing.sync import SyncSource
from uniffy.tests.unit.billing.fakes import (
    PRICES,
    TEAM_PRICE,
    FakeStripe,
    billing_config,
    fake_session,
    session_opener,
)

_MODULE = "uniffy.domains.billing.jobs.checkout"
ORG_ID = generate_id()
ACTOR_ID = generate_id()
OPEN_URL = "https://checkout.stripe.com/c/pay/cs_open"


def _account(**fields: Any) -> BillingAccount:
    values: dict[str, Any] = {"organization_id": ORG_ID, "stripe_customer_id": "cus_1"}
    values.update(fields)
    return BillingAccount(**values)


def _pending(**fields: Any) -> BillingAccount:
    return _account(
        pending_checkout_session_id="cs_open",
        pending_checkout_expires_at=datetime.now(UTC) + timedelta(minutes=30),
        **fields,
    )


def _open_session(
    plan: str = "TEAM", seats: str = "5", price: str = "price_team", return_to: str | None = None
) -> dict[str, Any]:
    tags = {} if return_to is None else {"return_to": return_to}
    return {
        "id": "cs_open",
        "status": "open",
        "url": OPEN_URL,
        "metadata": {
            "organization_id": str(ORG_ID),
            "plan": plan,
            "price": price,
            "seats": seats,
            **tags,
        },
    }


OWNER_CONTACT = OwnerContact(email="owner@acme.example", digest="d", offered_digest=None)


@dataclass
class Job:
    session: MagicMock
    stripe: FakeStripe
    account: BillingAccount

    async def start(
        self, plan: str = "TEAM", seats: int = 5, return_to: CheckoutReturn = CheckoutReturn.BILLING
    ) -> dict[str, Any]:
        return await checkout.start_checkout(
            {"job_id": "job-1"}, billing_config(), ORG_ID, ACTOR_ID, plan, seats, return_to
        )


@pytest.fixture
def organization_prices() -> Iterator[AsyncMock]:
    with patch(f"{_MODULE}.load_organization_prices", AsyncMock(return_value=PRICES)) as prices:
        yield prices


@pytest.fixture
def job(organization_prices: AsyncMock) -> Iterator[Callable[[BillingAccount], Job]]:
    stripe = FakeStripe()
    session = fake_session()
    with (
        patch(f"{_MODULE}.open_session", session_opener(session)),
        patch(f"{_MODULE}.stripe_client", MagicMock(return_value=stripe)),
        patch(f"{_MODULE}.require_owner", AsyncMock()),
        patch(f"{_MODULE}.require_seats_cover_members", AsyncMock()),
        patch(f"{_MODULE}.stage_billing_account", AsyncMock()) as stage,
        patch(f"{_MODULE}.get_billing_account", AsyncMock()) as held,
        patch(f"{_MODULE}.load_owner_contact", AsyncMock(return_value=OWNER_CONTACT)),
        patch(f"{_MODULE}.stage_contact_offered", AsyncMock()) as offered,
    ):
        stripe.offered = offered

        def build(account: BillingAccount) -> Job:
            stage.return_value = account
            held.return_value = account
            return Job(session=session, stripe=stripe, account=account)

        yield build


class TestStartCheckout:
    async def test_an_open_checkout_for_the_same_order_is_handed_back(self, job) -> None:
        run = job(_pending())
        run.stripe.retrieve_checkout_session.return_value = _open_session()

        assert await run.start() == {"url": OPEN_URL}

        run.stripe.create_checkout_session.assert_not_awaited()
        run.stripe.expire_checkout_session.assert_not_awaited()
        assert run.account.pending_checkout_session_id == "cs_open"

    async def test_an_open_checkout_for_another_order_is_retired_first(self, job) -> None:
        run = job(_pending())
        run.stripe.retrieve_checkout_session.return_value = _open_session(seats="3")
        run.stripe.create_checkout_session.return_value = {
            "id": "cs_new",
            "url": "https://checkout.stripe.com/c/pay/cs_new",
            "expires_at": int((datetime.now(UTC) + timedelta(hours=1)).timestamp()),
        }

        assert await run.start(seats=5) == {"url": "https://checkout.stripe.com/c/pay/cs_new"}

        run.stripe.expire_checkout_session.assert_awaited_once()
        assert run.account.pending_checkout_session_id == "cs_new"

    async def test_an_open_checkout_is_handed_back_only_to_the_page_it_returns_to(
        self, job
    ) -> None:
        run = job(_pending())
        run.stripe.retrieve_checkout_session.return_value = _open_session(return_to="onboarding")

        assert await run.start(return_to=CheckoutReturn.ONBOARDING) == {"url": OPEN_URL}

        run.stripe.create_checkout_session.assert_not_awaited()
        run.stripe.expire_checkout_session.assert_not_awaited()

    async def test_an_untagged_checkout_returns_to_billing_so_onboarding_replaces_it(
        self, job
    ) -> None:
        run = job(_pending())
        run.stripe.retrieve_checkout_session.return_value = _open_session()
        run.stripe.create_checkout_session.return_value = {"id": "cs_new", "url": OPEN_URL}

        await run.start(return_to=CheckoutReturn.ONBOARDING)

        run.stripe.expire_checkout_session.assert_awaited_once()
        form = flatten_form(run.stripe.create_checkout_session.await_args.args[0])
        assert form["metadata[return_to]"] == "onboarding"
        assert f"/onboarding?checkout=success&org={ORG_ID}&" in form["success_url"]
        assert run.account.pending_checkout_session_id == "cs_new"

    async def test_an_open_checkout_at_a_price_since_replaced_is_retired(
        self, job, organization_prices: AsyncMock
    ) -> None:
        custom = replace(TEAM_PRICE, price_id="price_custom", unit_amount=500, custom=True)
        organization_prices.return_value = {**PRICES, BillingPlan.TEAM: custom}
        run = job(_pending())
        run.stripe.retrieve_checkout_session.return_value = _open_session()
        run.stripe.create_checkout_session.return_value = {"id": "cs_new", "url": OPEN_URL}

        await run.start()

        run.stripe.expire_checkout_session.assert_awaited_once()
        form = flatten_form(run.stripe.create_checkout_session.await_args.args[0])
        assert (form["line_items[0][price]"], form["metadata[price]"]) == (
            "price_custom",
            "price_custom",
        )

    async def test_a_lapsed_checkout_is_dropped_without_asking_stripe(self, job) -> None:
        run = job(
            _account(
                pending_checkout_session_id="cs_old",
                pending_checkout_expires_at=datetime.now(UTC) - timedelta(minutes=1),
            )
        )
        run.stripe.create_checkout_session.return_value = {"id": "cs_new", "url": OPEN_URL}

        await run.start()

        run.stripe.retrieve_checkout_session.assert_not_awaited()
        assert run.account.pending_checkout_session_id == "cs_new"

    async def test_a_first_checkout_creates_the_customer_once_then_the_session(self, job) -> None:
        run = job(_account(stripe_customer_id=None))
        run.session.scalar.side_effect = ["Acme"]
        run.stripe.create_checkout_session.return_value = {"id": "cs_new", "url": OPEN_URL}

        assert await run.start() == {"url": OPEN_URL}

        run.stripe.create_customer.assert_awaited_once()
        customer_form = run.stripe.create_customer.await_args.args[0]
        assert run.stripe.create_customer.await_args.kwargs["idempotency_key"] == (
            f"uniffy:customer:{ORG_ID}:{form_digest(customer_form)}"
        )
        assert run.account.stripe_customer_id == "cus_new"
        assert customer_form["email"] == OWNER_CONTACT.email
        # Known as ours from the start, so it follows the owner even before the first sync.
        run.stripe.offered.assert_awaited_once_with(run.session, ORG_ID, OWNER_CONTACT)
        form = run.stripe.create_checkout_session.await_args.args[0]
        assert form["customer"] == "cus_new"
        assert form["client_reference_id"] == str(ORG_ID)
        assert run.stripe.create_checkout_session.await_args.kwargs["idempotency_key"] == (
            f"uniffy:checkout:{ORG_ID}:job-1"
        )
        assert run.account.pending_checkout_session_id == "cs_new"
        # The customer is committed on its own, then the pending session.
        assert run.session.commit.await_count == 2

    async def test_a_renamed_organization_gets_a_fresh_customer_key(self, job) -> None:
        # Stripe refuses a key replayed with another body for a day.
        keys = []
        for name in ("Acme", "Acme Labs"):
            run = job(_account(stripe_customer_id=None))
            run.session.scalar.side_effect = [name]
            run.stripe.create_checkout_session.return_value = {"id": "cs_new", "url": OPEN_URL}
            await run.start()
            keys.append(run.stripe.create_customer.await_args.kwargs["idempotency_key"])

        assert keys[0] != keys[1]

    @pytest.mark.parametrize(
        "status", [BillingStatus.ACTIVE, BillingStatus.PAST_DUE, BillingStatus.INCOMPLETE]
    )
    async def test_a_live_subscription_refuses_without_a_stripe_call(
        self, job, status: BillingStatus
    ) -> None:
        run = job(_pending(stripe_subscription_id="sub_1", status=status))

        with pytest.raises(BillingSubscriptionExistsError):
            await run.start()

        run.stripe.retrieve_checkout_session.assert_not_awaited()
        run.stripe.create_checkout_session.assert_not_awaited()

    async def test_a_checkout_that_completed_meanwhile_is_kept_and_refused(self, job) -> None:
        run = job(_pending())
        run.stripe.retrieve_checkout_session.return_value = {**_open_session(), "status": "complete"}
        completed = checkout.CompletedCheckout(Adoption.APPLIED, {"id": "sub_1"})

        async def promoted(*_args: Any) -> None:
            run.session.commit.assert_awaited_once()

        with (
            patch(f"{_MODULE}.apply_completed_checkout", AsyncMock(return_value=completed)) as apply,
            patch(f"{_MODULE}.promote_checkout_card", AsyncMock(side_effect=promoted)) as promote,
            pytest.raises(BillingCheckoutPendingError),
        ):
            await run.start()

        apply.assert_awaited_once()
        run.session.commit.assert_awaited_once()
        promote.assert_awaited_once_with(run.stripe, {"id": "sub_1"})
        run.stripe.create_checkout_session.assert_not_awaited()

    async def test_a_checkout_that_closed_while_expiring_reads_as_pending(self, job) -> None:
        run = job(_pending())
        run.stripe.retrieve_checkout_session.return_value = _open_session(plan="BUSINESS")
        run.stripe.expire_checkout_session.side_effect = StripeError(
            400, "invalid_request_error", None
        )

        with pytest.raises(BillingCheckoutPendingError):
            await run.start()

        run.stripe.create_checkout_session.assert_not_awaited()


_COMPLETED = {
    "id": "cs_done",
    "status": "complete",
    "mode": "subscription",
    "subscription": "sub_1",
    "customer": "cus_1",
    "client_reference_id": str(ORG_ID),
}


class TestCompletedCheckout:
    @pytest.mark.parametrize("adoption", [Adoption.APPLIED, Adoption.DUPLICATE])
    async def test_applying_moves_no_card_while_the_caps_are_uncommitted(
        self, adoption: Adoption
    ) -> None:
        stripe = FakeStripe()
        stripe.retrieve_subscription.return_value = {"id": "sub_1", "customer": "cus_1"}
        with (
            patch(f"{_MODULE}.adopt_subscription", AsyncMock(return_value=adoption)),
            patch(f"{_MODULE}.promote_checkout_card", AsyncMock()) as promote,
        ):
            completed = await checkout.apply_completed_checkout(
                fake_session(), stripe, _account(), _COMPLETED
            )

        assert completed == checkout.CompletedCheckout(
            adoption, {"id": "sub_1", "customer": "cus_1"}
        )
        promote.assert_not_awaited()

    @pytest.mark.parametrize(
        ("adoption", "moved"), [(Adoption.APPLIED, True), (Adoption.DUPLICATE, False)]
    )
    async def test_confirm_moves_the_card_after_the_commit(
        self, adoption: Adoption, moved: bool
    ) -> None:
        stripe = FakeStripe()
        stripe.retrieve_checkout_session.return_value = _COMPLETED
        session = fake_session()
        subscription = {"id": "sub_1", "customer": "cus_1"}

        async def promoted(*_args: Any) -> None:
            # The caps commit, and the organization row they lock is free, first.
            session.commit.assert_awaited_once()

        with (
            patch(f"{_MODULE}.open_session", session_opener(session)),
            patch(f"{_MODULE}.stripe_client", MagicMock(return_value=stripe)),
            patch(f"{_MODULE}.require_owner", AsyncMock()),
            patch(f"{_MODULE}.lock_billing_account", AsyncMock(return_value=_account())),
            patch(
                f"{_MODULE}.apply_completed_checkout",
                AsyncMock(return_value=checkout.CompletedCheckout(adoption, subscription)),
            ),
            patch(f"{_MODULE}.promote_checkout_card", AsyncMock(side_effect=promoted)) as promote,
        ):
            answer = await checkout.confirm_checkout(billing_config(), ORG_ID, ACTOR_ID, "cs_done")

        assert answer == {"applied": moved}
        assert promote.await_count == (1 if moved else 0)


class TestClosePendingCheckout:
    async def test_an_open_checkout_is_expired_and_forgotten(self) -> None:
        stripe = FakeStripe()
        account = _pending()

        await checkout.close_pending_checkout(
            fake_session(), stripe, account, source=SyncSource.ORGANIZATION_DELETED
        )

        stripe.expire_checkout_session.assert_awaited_once()
        assert stripe.expire_checkout_session.await_args.args[0] == "cs_open"
        assert (account.pending_checkout_session_id, account.pending_checkout_expires_at) == (
            None,
            None,
        )

    async def test_one_paid_meanwhile_is_applied_for_the_caller_to_end(self) -> None:
        stripe = FakeStripe()
        stripe.expire_checkout_session.side_effect = StripeError(400, "invalid_request_error", None)
        stripe.retrieve_checkout_session.return_value = {**_COMPLETED, "id": "cs_open"}
        account = _pending()
        with patch(f"{_MODULE}.apply_completed_checkout", AsyncMock()) as apply:
            await checkout.close_pending_checkout(
                fake_session(), stripe, account, source=SyncSource.ORGANIZATION_DELETED
            )

        apply.assert_awaited_once()
        assert apply.await_args.kwargs == {"source": SyncSource.ORGANIZATION_DELETED}
        assert account.pending_checkout_session_id is None

    async def test_an_outage_keeps_it_for_the_retry(self) -> None:
        stripe = FakeStripe()
        stripe.expire_checkout_session.side_effect = StripeError(503, "api_error", None)
        account = _pending()

        with pytest.raises(StripeError):
            await checkout.close_pending_checkout(
                fake_session(), stripe, account, source=SyncSource.ORGANIZATION_DELETED
            )

        assert account.pending_checkout_session_id == "cs_open"


class TestCheckoutForm:
    def _form(self, tax_mode: BillingTaxMode) -> dict[str, str]:
        offer = checkout._CheckoutOffer(TEAM_PRICE, 5, CheckoutReturn.BILLING)
        raw = checkout._checkout_form(billing_config(tax_mode), _account(), offer)
        return flatten_form(raw)

    def test_both_returns_name_the_organization(self) -> None:
        form = self._form(BillingTaxMode.NONE)

        assert f"/admin/billing?checkout=success&org={ORG_ID}&" in form["success_url"]
        assert form["cancel_url"].endswith(f"/admin/billing?checkout=cancel&org={ORG_ID}")
        assert form["metadata[return_to]"] == "billing"

    def test_one_fixed_line_item_with_the_seat_count(self) -> None:
        form = self._form(BillingTaxMode.NONE)

        assert form["mode"] == "subscription"
        assert form["line_items[0][price]"] == "price_team"
        assert form["line_items[0][quantity]"] == "5"
        assert form["line_items[0][adjustable_quantity][enabled]"] == "false"
        assert form["metadata[organization_id]"] == str(ORG_ID)
        # Names the price, so an open checkout is reused only while the price still holds.
        assert form["metadata[price]"] == "price_team"
        assert form["subscription_data[metadata][organization_id]"] == str(ORG_ID)
        assert "automatic_tax[enabled]" not in form
        # Sent off explicitly: an account default would otherwise turn it on.
        assert form["managed_payments[enabled]"] == "false"

    def test_automatic_tax_collects_address_and_vat_id(self) -> None:
        form = self._form(BillingTaxMode.AUTOMATIC)

        assert form["managed_payments[enabled]"] == "false"
        assert form["automatic_tax[enabled]"] == "true"
        assert form["tax_id_collection[enabled]"] == "true"
        assert form["customer_update[address]"] == "auto"
        assert form["billing_address_collection"] == "required"

    def test_managed_payments_sends_only_its_own_switch(self) -> None:
        form = self._form(BillingTaxMode.MANAGED)

        assert form["managed_payments[enabled]"] == "true"
        assert "automatic_tax[enabled]" not in form
        assert "customer_update[address]" not in form


class TestJobBoundary:
    async def test_an_owner_demoted_while_queued_is_refused_typed(
        self, enable_billing: Callable[..., None]
    ) -> None:
        enable_billing()
        membership = MagicMock(role=OrganizationRole.ADMIN)
        stripe = FakeStripe()
        with (
            patch(f"{_MODULE}.open_session", session_opener(fake_session())),
            patch(f"{_MODULE}.stripe_client", MagicMock(return_value=stripe)),
            patch(
                "uniffy.domains.billing.jobs.common.get_active_membership",
                AsyncMock(return_value=membership),
            ),
        ):
            answer = await jobs.create_checkout(
                {"job_id": "job-1"}, str(ORG_ID), str(ACTOR_ID), "TEAM", 5
            )

        assert answer == {"error": BillingReason.ACTOR_REFUSED.value}
        assert isinstance(billing_error(answer["error"]), BillingActorRefusedError)
        stripe.create_checkout_session.assert_not_awaited()

    @pytest.mark.parametrize(
        ("return_to", "path"),
        [("onboarding", "/onboarding"), ("billing", "/admin/billing"), ("later", "/admin/billing")],
    )
    async def test_the_job_returns_to_the_page_it_was_given_or_else_billing(
        self, enable_billing: Callable[..., None], job, return_to: str, path: str
    ) -> None:
        enable_billing()
        run = job(_account())
        run.stripe.create_checkout_session.return_value = {"id": "cs_new", "url": OPEN_URL}

        with patch(f"{_MODULE}.stripe_client", MagicMock(return_value=run.stripe)):
            answer = await jobs.create_checkout(
                {}, str(ORG_ID), str(ACTOR_ID), "TEAM", 5, return_to
            )

        assert answer == {"url": OPEN_URL}
        form = flatten_form(run.stripe.create_checkout_session.await_args.args[0])
        assert f"{path}?checkout=cancel&org={ORG_ID}" in form["cancel_url"]

    @pytest.mark.parametrize("plan", ["FREE", "ENTERPRISE"])
    async def test_the_job_refuses_a_plan_it_does_not_sell_before_any_read(
        self, enable_billing: Callable[..., None], plan: str
    ) -> None:
        enable_billing()
        opened = MagicMock()
        with patch(f"{_MODULE}.open_session", opened):
            answer = await jobs.create_checkout({}, str(ORG_ID), str(ACTOR_ID), plan, 5)

        assert answer == {"error": BillingReason.PLAN_NOT_SELF_SERVE.value}
        opened.assert_not_called()

    @pytest.mark.parametrize("seats", [0, 4, 51])
    async def test_the_job_revalidates_the_seats_against_the_organization_range(
        self, enable_billing: Callable[..., None], job, seats: int
    ) -> None:
        enable_billing()
        run = job(_account())

        with patch(f"{_MODULE}.stripe_client", MagicMock(return_value=run.stripe)):
            answer = await jobs.create_checkout({}, str(ORG_ID), str(ACTOR_ID), "TEAM", seats)

        assert answer == {"error": BillingReason.SEATS_OUT_OF_RANGE.value}
        run.stripe.create_checkout_session.assert_not_awaited()

    async def test_a_special_seat_range_lets_the_job_sell_below_the_plan_minimum(self, job) -> None:
        run = job(_account(special_min_seats=2, special_max_seats=10))
        run.stripe.create_checkout_session.return_value = {
            "id": "cs_new",
            "url": "https://checkout.stripe.com/c/pay/cs_new",
        }

        assert await run.start(seats=2) == {"url": "https://checkout.stripe.com/c/pay/cs_new"}

        form = run.stripe.create_checkout_session.await_args.args[0]
        assert form["line_items"][0]["quantity"] == 2

    async def test_confirm_refuses_a_session_of_another_organization(
        self, enable_billing: Callable[..., None]
    ) -> None:
        enable_billing()
        stripe = FakeStripe()
        stripe.retrieve_checkout_session.return_value = {
            "id": "cs_foreign",
            "status": "complete",
            "client_reference_id": str(generate_id()),
            "customer": "cus_1",
        }
        with (
            patch(f"{_MODULE}.open_session", session_opener(fake_session())),
            patch(f"{_MODULE}.stripe_client", MagicMock(return_value=stripe)),
            patch(f"{_MODULE}.require_owner", AsyncMock()),
            patch(f"{_MODULE}.lock_billing_account", AsyncMock(return_value=_account())),
            patch(f"{_MODULE}.apply_completed_checkout", AsyncMock()) as apply,
        ):
            answer = await jobs.confirm_checkout({}, str(ORG_ID), str(ACTOR_ID), "cs_foreign")

        assert answer == {"error": BillingReason.NO_SUBSCRIPTION.value}
        apply.assert_not_awaited()


@dataclass
class Close:
    session: MagicMock
    stripe: FakeStripe
    held: AsyncMock
    lock: AsyncMock
    calls: MagicMock

    async def run(self, plan: BillingPlan = BillingPlan.TEAM) -> dict[str, Any]:
        return await checkout.close_stale_checkout(billing_config(), ORG_ID, plan)


@pytest.fixture
def close(organization_prices: AsyncMock) -> Iterator[Callable[[BillingAccount | None], Close]]:
    stripe = FakeStripe()
    session = fake_session()
    calls = MagicMock()
    calls.attach_mock(session.commit, "commit")
    calls.attach_mock(stripe.expire_checkout_session, "expire")
    with (
        patch(f"{_MODULE}.open_session", session_opener(session)),
        patch(f"{_MODULE}.stripe_client", MagicMock(return_value=stripe)),
        patch(f"{_MODULE}.get_billing_account", AsyncMock()) as held,
        patch(f"{_MODULE}.lock_billing_account", AsyncMock()) as lock,
    ):
        calls.attach_mock(lock, "lock")

        def build(account: BillingAccount | None) -> Close:
            held.return_value = account
            lock.return_value = account
            return Close(session, stripe, held, lock, calls)

        yield build


class TestCloseStaleCheckout:
    async def test_a_checkout_at_a_replaced_price_is_expired_and_forgotten(self, close) -> None:
        account = _pending()
        run = close(account)
        run.stripe.retrieve_checkout_session.return_value = _open_session(price="price_before")

        assert await run.run() == {"closed": True}

        run.stripe.expire_checkout_session.assert_awaited_once()
        assert account.pending_checkout_session_id is None
        # The account is locked only after Stripe answered.
        assert [name for name, *_ in run.calls.mock_calls] == ["expire", "lock", "commit"]

    async def test_a_checkout_already_at_the_organization_s_price_stays_open(self, close) -> None:
        run = close(_pending())
        run.stripe.retrieve_checkout_session.return_value = _open_session(price="price_team")

        assert await run.run() == {"closed": False}

        run.stripe.expire_checkout_session.assert_not_awaited()

    async def test_a_checkout_for_another_plan_stays_open(self, close) -> None:
        run = close(_pending())
        run.stripe.retrieve_checkout_session.return_value = _open_session(
            plan="BUSINESS", price="price_before"
        )

        assert await run.run() == {"closed": False}

        run.stripe.expire_checkout_session.assert_not_awaited()

    @pytest.mark.parametrize(
        "account",
        [
            None,
            _account(),
            _account(
                pending_checkout_session_id="cs_open",
                pending_checkout_expires_at=datetime.now(UTC) - timedelta(minutes=1),
            ),
        ],
        ids=["no_account", "no_checkout", "expired"],
    )
    async def test_no_open_checkout_asks_stripe_nothing(
        self, close, account: BillingAccount | None
    ) -> None:
        run = close(account)

        assert await run.run() == {"closed": False}

        run.stripe.retrieve_checkout_session.assert_not_awaited()

    async def test_a_checkout_paid_while_we_looked_is_left_to_its_webhook(self, close) -> None:
        account = _pending()
        run = close(account)
        run.stripe.retrieve_checkout_session.return_value = _open_session(price="price_before")
        run.stripe.expire_checkout_session.side_effect = StripeError(
            400, "invalid_request_error", "checkout_session_not_open"
        )

        assert await run.run() == {"closed": False}

        assert account.pending_checkout_session_id == "cs_open"
        run.lock.assert_not_awaited()

    async def test_a_session_stripe_lost_is_forgotten(self, close) -> None:
        account = _pending()
        run = close(account)
        run.stripe.retrieve_checkout_session.side_effect = StripeError(
            404, "invalid_request_error", "resource_missing"
        )

        assert await run.run() == {"closed": True}

        assert account.pending_checkout_session_id is None

    async def test_the_handler_answers_a_refusal_instead_of_raising(
        self, enable_billing: Callable[..., None], close
    ) -> None:
        enable_billing()
        run = close(_pending())
        run.stripe.retrieve_checkout_session.side_effect = StripeError(503, "api_error", None)

        answer = await jobs.close_stale_checkout({}, str(ORG_ID), "TEAM")

        assert answer == {"error": BillingReason.PROVIDER_UNAVAILABLE.value}
