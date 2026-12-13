"""Changing a live subscription from the billing page, its price preview and the portal."""

from collections.abc import Mapping
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from loguru import logger
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.models.billing import BillingAccount, BillingPlan
from uniffy.core.models.login.organization import Organization
from uniffy.domains.billing.accounts import get_billing_account, lock_billing_account
from uniffy.domains.billing.catalog import PlanSpec
from uniffy.domains.billing.config import BillingConfig, portal_return_url
from uniffy.domains.billing.entitlements import PLAN_HOLDING_STATUSES, account_seat_range
from uniffy.domains.billing.errors import (
    BillingNoSubscriptionError,
    BillingPaymentFailedError,
    BillingPriceUnavailableError,
    BillingProviderUnavailableError,
)
from uniffy.domains.billing.jobs.common import (
    job_nonce,
    require_owner,
    require_self_serve,
    stripe_client,
)
from uniffy.domains.billing.jobs.contracts import (
    CreatePortalSessionResult,
    PreviewChangeResult,
    SubscriptionAction,
    UpdateSubscriptionResult,
)
from uniffy.domains.billing.jobs.pending import discard_pending, payment_hold
from uniffy.domains.billing.overview import holds_plan
from uniffy.domains.billing.prices import OrganizationPrice, load_organization_prices
from uniffy.domains.billing.seats import require_seats_cover_members, require_seats_in_range
from uniffy.domains.billing.stripe import StripeClient, StripeError, idempotency_key
from uniffy.domains.billing.stripe.objects import (
    epoch_seconds,
    https_link,
    integer,
    invoice_lines,
    is_proration,
    line_period,
    line_total,
    text,
)
from uniffy.domains.billing.stripe.portal import find_marked_portal
from uniffy.domains.billing.sync import (
    SubscriptionState,
    SyncSource,
    parse_subscription,
    stage_subscription,
    stage_subscription_gone,
)
from uniffy.domains.billing.terms import TermsBook, load_account_terms
from uniffy.infrastructure.database import open_session

logger = logger.bind(component="billing.jobs.subscription")

# A change that lowers the monthly amount is credited on the next invoice.
CREATE_PRORATIONS = "create_prorations"
# A change that raises it is invoiced and charged at once.
ALWAYS_INVOICE = "always_invoice"
# Stripe keeps the items until that invoice is paid, so caps never run ahead of payment. A charge
# the bank must confirm, or one the card refused, leaves the change waiting on the open invoice,
# which the owner pays on Stripe's hosted page.
PENDING_IF_INCOMPLETE = "pending_if_incomplete"
_NO_PRORATION = "none"


@dataclass(frozen=True, slots=True)
class _Change:
    """One edit of the subscription item and how Stripe settles its price difference."""

    item: dict[str, Any]
    increase: bool

    @property
    def proration_behavior(self) -> str:
        return ALWAYS_INVOICE if self.increase else CREATE_PRORATIONS

    def update_form(self) -> dict[str, Any]:
        form: dict[str, Any] = {
            "items": [self.item],
            "proration_behavior": self.proration_behavior,
        }
        if self.increase:
            form["payment_behavior"] = PENDING_IF_INCOMPLETE
        return form


async def open_portal(
    ctx: Mapping[str, Any], config: BillingConfig, organization_id: UUID, actor_user_id: UUID
) -> CreatePortalSessionResult:
    async with open_session() as session:
        await require_owner(session, organization_id, actor_user_id)
        account = await get_billing_account(session, organization_id)
        customer_id = account.stripe_customer_id if account is not None else None
    if customer_id is None:
        raise BillingNoSubscriptionError()
    async with stripe_client(config) as stripe:
        configuration = config.portal_configuration_id or await find_marked_portal(stripe)
        if configuration is None:
            logger.warning("No portal configuration is marked; run the billing catalog script")
            raise BillingProviderUnavailableError()
        portal = await stripe.create_portal_session(
            {
                "customer": customer_id,
                "return_url": portal_return_url(),
                "configuration": configuration,
            },
            idempotency_key=idempotency_key("portal", str(organization_id), job_nonce(ctx)),
        )
    url = https_link(portal.get("url"))
    if url is None:
        raise BillingProviderUnavailableError()
    return {"url": url}


async def preview_change(
    ctx: Mapping[str, Any],
    config: BillingConfig,
    organization_id: UUID,
    plan: str,
    seats: int,
) -> PreviewChangeResult:
    """Priced by Stripe with the proration the update would use for the same direction."""
    spec = require_self_serve(plan)
    proration_date = int(datetime.now(UTC).timestamp())
    nonce = job_nonce(ctx)
    async with open_session() as session:
        account = await get_billing_account(session, organization_id)
        if account is None or account.stripe_customer_id is None or not holds_plan(account):
            raise BillingNoSubscriptionError()
        book = await load_account_terms(session, account)
        require_seats_in_range(
            account_seat_range(book, account, spec.plan, datetime.now(UTC)), seats
        )
        await require_seats_cover_members(session, organization_id, seats)
        customer_id = account.stripe_customer_id
        subscription_id = str(account.stripe_subscription_id)
        prices = await load_organization_prices(session, organization_id, book)
    target = {"customer": customer_id, "subscription": subscription_id}
    async with stripe_client(config) as stripe:
        state = parse_subscription(await _retrieve(stripe, subscription_id))
        change = _price_change(state, spec, seats, prices)
        preview = await stripe.create_invoice_preview(
            {
                **target,
                "subscription_details": {
                    "items": [change.item],
                    "proration_behavior": change.proration_behavior,
                    "proration_date": proration_date,
                },
            },
            idempotency_key=idempotency_key("preview", str(organization_id), nonce),
        )
        renewal = None
        if change.increase:
            # The charge above sweeps in every pending proration, so the renewal bills the new
            # order alone.
            renewal = await stripe.create_invoice_preview(
                {
                    **target,
                    "subscription_details": {
                        "items": [change.item],
                        "proration_behavior": _NO_PRORATION,
                    },
                },
                idempotency_key=idempotency_key("preview-renewal", str(organization_id), nonce),
            )
    currency = text(preview.get("currency"))
    amount_due = integer(preview.get("amount_due"))
    if currency is None or amount_due is None:
        raise BillingProviderUnavailableError()
    next_at = epoch_seconds(state.current_period_end)
    if renewal is None:
        # Earlier changes this period wait on the next invoice too; only this change's lines
        # start at its proration date.
        this_change = sum(
            line_total(line)
            for line in invoice_lines(preview)
            if is_proration(line) and line_period(line)[0] == proration_date
        )
        return {
            "increase": False,
            "charged_now": 0,
            "next_invoice_credit": max(0, -this_change),
            "next_amount": amount_due,
            "currency": currency,
            "next_at": next_at,
        }
    # A charge below zero leaves a credit on the customer that the renewal uses first.
    left_over = min(0, (integer(preview.get("total")) or 0) + _balance(preview))
    renewal_amount = sum(
        line_total(line) for line in invoice_lines(renewal) if not is_proration(line)
    )
    return {
        "increase": True,
        "charged_now": amount_due,
        "next_invoice_credit": 0,
        "next_amount": max(0, renewal_amount + left_over),
        "currency": currency,
        "next_at": next_at,
    }


async def update_subscription(
    ctx: Mapping[str, Any],
    config: BillingConfig,
    organization_id: UUID,
    actor_user_id: UUID,
    action: str,
    plan: str | None,
    seats: int | None,
) -> UpdateSubscriptionResult:
    requested = SubscriptionAction(action)
    now = datetime.now(UTC)
    async with open_session() as session, stripe_client(config) as stripe:
        await require_owner(session, organization_id, actor_user_id)
        account = await lock_billing_account(session, organization_id)
        if account is None or account.stripe_subscription_id is None or not holds_plan(account):
            raise BillingNoSubscriptionError()
        subscription_id = account.stripe_subscription_id
        current = await _retrieve_held(session, stripe, account, now)
        state = parse_subscription(current)
        book = await load_account_terms(session, account)
        if state.status not in PLAN_HOLDING_STATUSES:
            # Stripe moved on before its event reached us; record that instead of changing it.
            await stage_subscription(
                session, account, current, now, source=SyncSource.OWNER, book=book
            )
            await session.commit()
            raise BillingNoSubscriptionError()
        if requested is SubscriptionAction.DISCARD_PENDING:
            discarded = await discard_pending(
                session, stripe, account, current, now, actor_user_id=actor_user_id, book=book
            )
            await session.commit()
            return {"applied": discarded}
        if requested is SubscriptionAction.CHANGE:
            # A change while another waits replaces it: Stripe voids the earlier invoice.
            form = await _change_form(session, book, account, state, plan, seats)
        elif requested is SubscriptionAction.CANCEL:
            form = None if state.cancel_at_period_end else {"cancel_at_period_end": True}
        else:
            form = _resume_form(current, state)
        updated = current
        if form is not None:
            try:
                updated = await stripe.update_subscription(
                    subscription_id,
                    form,
                    idempotency_key=idempotency_key(
                        "subscription", subscription_id, requested.value, job_nonce(ctx)
                    ),
                )
            except StripeError as exc:
                if not exc.payment_failed:
                    raise
                logger.info(
                    "Subscription increase refused for its payment",
                    organization_id=str(organization_id),
                    code=exc.code,
                )
                raise BillingPaymentFailedError() from None
        await stage_subscription(
            session,
            account,
            updated,
            now,
            source=SyncSource.OWNER,
            actor_user_id=actor_user_id,
            book=book,
        )
        await session.commit()
        pending = parse_subscription(updated).pending
        if requested is not SubscriptionAction.CHANGE or form is None or pending is None:
            return {"applied": True}
        # Committed first, so the waiting change is on the account whatever this read does.
        return await payment_hold(stripe, organization_id, pending)


async def _change_form(
    session: AsyncSession,
    book: TermsBook,
    account: BillingAccount,
    state: SubscriptionState,
    plan: str | None,
    seats: int | None,
) -> dict[str, Any] | None:
    organization_id = account.organization_id
    target_plan = plan or state.plan.value
    target_seats = seats if seats is not None else state.seats
    spec = require_self_serve(target_plan)
    require_seats_in_range(
        account_seat_range(book, account, spec.plan, datetime.now(UTC)), target_seats
    )
    if target_seats < state.seats:
        await _hold_organization(session, organization_id)
    await require_seats_cover_members(session, organization_id, target_seats)
    if spec.plan == state.plan and target_seats == state.seats:
        return None
    prices = (
        await load_organization_prices(session, organization_id, book)
        if spec.plan != state.plan
        else {}
    )
    return _price_change(state, spec, target_seats, prices).update_form()


def _price_change(
    state: SubscriptionState,
    spec: PlanSpec,
    seats: int,
    prices: Mapping[BillingPlan, OrganizationPrice],
) -> _Change:
    # A seat change keeps the subscribed price, even one a newer or custom price has replaced.
    item: dict[str, Any] = {"id": state.item_id, "quantity": seats}
    if spec.plan == state.plan:
        return _Change(item=item, increase=seats > state.seats)
    price = prices.get(spec.plan)
    if price is None:
        raise BillingPriceUnavailableError()
    item["price"] = price.price_id
    # Measured against what the subscription really pays, which an old or custom price can put
    # anywhere. An unknown amount counts as an increase, so nothing is granted before it is paid.
    increase = (
        state.unit_amount is None or price.unit_amount * seats > state.unit_amount * state.seats
    )
    return _Change(item=item, increase=increase)


async def _hold_organization(session: AsyncSession, organization_id: UUID) -> None:
    """Held to commit, so an invite or a join counting seats against the old cap waits for the
    lower one. FOR NO KEY UPDATE leaves rows that reference the organization insertable.
    """
    await session.execute(
        select(Organization.id)
        .where(Organization.id == organization_id)
        .with_for_update(key_share=True)
    )


def _balance(invoice: Mapping[str, Any]) -> int:
    """The customer balance an invoice starts from; below zero is a credit."""
    return integer(invoice.get("starting_balance")) or 0


def _resume_form(current: Mapping[str, Any], state: SubscriptionState) -> dict[str, Any] | None:
    if not state.cancel_at_period_end:
        return None
    if current.get("cancel_at_period_end") is True:
        return {"cancel_at_period_end": False}
    # A cancellation scheduled for a date rather than the period end; an empty value unsets it.
    return {"cancel_at": ""}


async def _retrieve(stripe: StripeClient, subscription_id: str) -> dict[str, Any]:
    try:
        return await stripe.retrieve_subscription(subscription_id)
    except StripeError as exc:
        if exc.not_found:
            raise BillingNoSubscriptionError() from None
        raise


async def _retrieve_held(
    session: AsyncSession, stripe: StripeClient, account: BillingAccount, now: datetime
) -> dict[str, Any]:
    try:
        return await stripe.retrieve_subscription(str(account.stripe_subscription_id))
    except StripeError as exc:
        if not exc.not_found:
            raise
    await stage_subscription_gone(session, account, now, source=SyncSource.OWNER)
    await session.commit()
    raise BillingNoSubscriptionError()
