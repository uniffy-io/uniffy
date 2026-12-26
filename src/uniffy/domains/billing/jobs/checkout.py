"""Starting and confirming the Stripe Checkout that creates an organization's subscription."""

import re
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

from loguru import logger
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.models.billing import BillingAccount, BillingPlan
from uniffy.core.models.login.organization import Organization
from uniffy.domains.billing.accounts import (
    get_billing_account,
    lock_billing_account,
    stage_billing_account,
)
from uniffy.domains.billing.config import (
    BillingConfig,
    BillingTaxMode,
    CheckoutReturn,
    checkout_cancel_url,
    checkout_success_url,
)
from uniffy.domains.billing.contact import load_owner_contact, stage_contact_offered
from uniffy.domains.billing.entitlements import account_seat_range
from uniffy.domains.billing.errors import (
    BillingCheckoutPendingError,
    BillingNoSubscriptionError,
    BillingPriceUnavailableError,
    BillingProviderUnavailableError,
    BillingSubscriptionExistsError,
)
from uniffy.domains.billing.jobs.common import (
    Adoption,
    adopt_subscription,
    job_nonce,
    promote_checkout_card,
    require_owner,
    require_self_serve,
    stripe_client,
)
from uniffy.domains.billing.jobs.contracts import (
    CloseStaleCheckoutResult,
    ConfirmCheckoutResult,
    CreateCheckoutResult,
)
from uniffy.domains.billing.overview import checkout_open, has_subscription
from uniffy.domains.billing.prices import OrganizationPrice, load_organization_prices
from uniffy.domains.billing.seats import require_seats_cover_members, require_seats_in_range
from uniffy.domains.billing.stripe import StripeClient, StripeError, form_digest, idempotency_key
from uniffy.domains.billing.stripe.objects import (
    CHECKOUT_MODE_SUBSCRIPTION,
    CheckoutStatus,
    metadata,
    ref_id,
    text,
    timestamp,
)
from uniffy.domains.billing.sync import SyncSource
from uniffy.domains.billing.terms import load_account_terms
from uniffy.infrastructure.database import open_session

logger = logger.bind(component="billing.jobs.checkout")

# Stripe accepts 30 minutes to 24 hours; an hour covers a card that needs a bank challenge.
CHECKOUT_LIFETIME = timedelta(hours=1)
CHECKOUT_SESSION_ID = re.compile(r"cs_[A-Za-z0-9_]{1,250}")


async def start_checkout(
    ctx: Mapping[str, Any],
    config: BillingConfig,
    organization_id: UUID,
    actor_user_id: UUID,
    plan: str,
    seats: int,
    return_to: CheckoutReturn,
) -> CreateCheckoutResult:
    spec = require_self_serve(plan)
    nonce = job_nonce(ctx)
    async with open_session() as session, stripe_client(config) as stripe:
        await require_owner(session, organization_id, actor_user_id)
        held = await get_billing_account(session, organization_id)
        book = await load_account_terms(session, held)
        require_seats_in_range(account_seat_range(book, held, spec.plan, datetime.now(UTC)), seats)
        await require_seats_cover_members(session, organization_id, seats)
        price = (await load_organization_prices(session, organization_id, book)).get(spec.plan)
        if price is None:
            raise BillingPriceUnavailableError()
        account = await stage_billing_account(session, organization_id)
        offer = _CheckoutOffer(price, seats, return_to)
        reuse = await _settle_open_checkout(session, stripe, account, offer)
        if reuse is None and account.stripe_customer_id is None:
            account.stripe_customer_id = await _create_customer(session, stripe, organization_id)
            # The customer outlives a checkout that fails below.
            await session.commit()
            account = await stage_billing_account(session, organization_id)
            reuse = await _settle_open_checkout(session, stripe, account, offer)
        if reuse is not None:
            await session.commit()
            return {"url": reuse}
        checkout = await stripe.create_checkout_session(
            _checkout_form(config, account, offer),
            idempotency_key=idempotency_key("checkout", str(organization_id), nonce),
        )
        url = text(checkout.get("url"))
        session_id = text(checkout.get("id"))
        if url is None or session_id is None:
            raise BillingProviderUnavailableError()
        account.pending_checkout_session_id = session_id
        account.pending_checkout_expires_at = timestamp(checkout.get("expires_at")) or (
            datetime.now(UTC) + CHECKOUT_LIFETIME
        )
        await session.commit()
    return {"url": url}


async def confirm_checkout(
    config: BillingConfig,
    organization_id: UUID,
    actor_user_id: UUID,
    session_id: str,
) -> ConfirmCheckoutResult:
    """The webhook stays the proof of payment; this applies it sooner for the returning owner."""
    if not CHECKOUT_SESSION_ID.fullmatch(session_id):
        raise BillingNoSubscriptionError()
    async with stripe_client(config) as stripe:
        async with open_session() as session:
            await require_owner(session, organization_id, actor_user_id)
            account = await lock_billing_account(session, organization_id)
            if account is None or account.stripe_customer_id is None:
                raise BillingNoSubscriptionError()
            try:
                checkout = await stripe.retrieve_checkout_session(session_id)
            except StripeError as exc:
                if exc.not_found:
                    raise BillingNoSubscriptionError() from None
                raise
            # Another organization's session id answers like an unknown one.
            if (
                text(checkout.get("client_reference_id")) != str(organization_id)
                or ref_id(checkout.get("customer")) != account.stripe_customer_id
            ):
                raise BillingNoSubscriptionError()
            if checkout.get("status") != CheckoutStatus.COMPLETE:
                return {"applied": False}
            completed = await apply_completed_checkout(
                session, stripe, account, checkout, actor_user_id=actor_user_id
            )
            await session.commit()
        if completed is None:
            return {"applied": False}
        await completed.promote_card(stripe)
    return {"applied": completed.applied}


@dataclass(frozen=True, slots=True)
class CompletedCheckout:
    adoption: Adoption
    subscription: Mapping[str, Any]

    @property
    def applied(self) -> bool:
        return self.adoption is Adoption.APPLIED

    async def promote_card(self, stripe: StripeClient) -> None:
        """Only once the caps are committed; the caps write holds the organization row."""
        if self.applied:
            await promote_checkout_card(stripe, self.subscription)


async def apply_completed_checkout(
    session: AsyncSession,
    stripe: StripeClient,
    account: BillingAccount,
    checkout: Mapping[str, Any],
    *,
    source: SyncSource = SyncSource.CHECKOUT,
    actor_user_id: UUID | None = None,
) -> CompletedCheckout | None:
    """None when the session produced no subscription for this account's customer."""
    subscription_id = ref_id(checkout.get("subscription"))
    if (
        checkout.get("mode") != CHECKOUT_MODE_SUBSCRIPTION
        or subscription_id is None
        or ref_id(checkout.get("customer")) != account.stripe_customer_id
    ):
        return None
    subscription = await stripe.retrieve_subscription(subscription_id)
    adoption = await adopt_subscription(
        session,
        stripe,
        account,
        subscription,
        datetime.now(UTC),
        source=source,
        actor_user_id=actor_user_id,
    )
    if account.pending_checkout_session_id == text(checkout.get("id")):
        _clear_pending(account)
    return CompletedCheckout(adoption=adoption, subscription=subscription)


async def close_pending_checkout(
    session: AsyncSession, stripe: StripeClient, account: BillingAccount, *, source: SyncSource
) -> None:
    """Expires the account's open checkout so it takes no payment. One paid meanwhile is
    applied, so the caller can end the subscription it produced.
    """
    pending = account.pending_checkout_session_id
    if pending is None:
        return
    try:
        await stripe.expire_checkout_session(
            pending, idempotency_key=idempotency_key("checkout-expire", pending)
        )
    except StripeError as exc:
        if exc.transient:
            raise
        if not exc.not_found:
            # Stripe expires only an open session; this one completed or expired already.
            checkout = await stripe.retrieve_checkout_session(pending)
            if checkout.get("status") == CheckoutStatus.COMPLETE:
                await apply_completed_checkout(session, stripe, account, checkout, source=source)
    _clear_pending(account)


async def close_stale_checkout(
    config: BillingConfig, organization_id: UUID, plan: BillingPlan
) -> CloseStaleCheckoutResult:
    """Expires the organization's open checkout for the plan once it no longer sells at the
    organization's price, so an owner cannot pay a price an operator just replaced. No row is
    locked while Stripe answers; a checkout paid meanwhile reaches the account by its webhook.
    """
    async with open_session() as session:
        account = await get_billing_account(session, organization_id)
        if account is None or not checkout_open(account, datetime.now(UTC)):
            return {"closed": False}
        pending = str(account.pending_checkout_session_id)
        price = (await load_organization_prices(session, organization_id)).get(plan)
    async with stripe_client(config) as stripe:
        try:
            checkout = await stripe.retrieve_checkout_session(pending)
        except StripeError as exc:
            if not exc.not_found:
                raise
            checkout = None
        if checkout is not None:
            tags = metadata(checkout)
            if (
                checkout.get("status") != CheckoutStatus.OPEN
                or tags.get("plan") != plan.value
                or (price is not None and tags.get("price") == price.price_id)
            ):
                return {"closed": False}
            try:
                await stripe.expire_checkout_session(
                    pending, idempotency_key=idempotency_key("checkout-expire", pending)
                )
            except StripeError as exc:
                if exc.transient:
                    raise
                # It completed or expired while we looked.
                return {"closed": False}
    async with open_session() as session:
        account = await lock_billing_account(session, organization_id)
        if account is not None and account.pending_checkout_session_id == pending:
            _clear_pending(account)
        await session.commit()
    return {"closed": True}


@dataclass(frozen=True, slots=True)
class _CheckoutOffer:
    price: OrganizationPrice
    seats: int
    return_to: CheckoutReturn

    def tags(self) -> dict[str, str | int]:
        return {
            "plan": self.price.plan.value,
            "price": self.price.price_id,
            "seats": self.seats,
            "return_to": self.return_to.value,
        }

    def matches(self, tags: Mapping[str, Any]) -> bool:
        # An untagged session returns to the billing page.
        return_to = tags.get("return_to", CheckoutReturn.BILLING.value)
        return (
            tags.get("plan") == self.price.plan.value
            and tags.get("price") == self.price.price_id
            and tags.get("seats") == str(self.seats)
            and return_to == self.return_to.value
        )


async def _settle_open_checkout(
    session: AsyncSession,
    stripe: StripeClient,
    account: BillingAccount,
    offer: _CheckoutOffer,
) -> str | None:
    """The URL of an open checkout for the same plan, price, seats and return page; any other
    one is retired first, so a price set since it opened is the one paid.
    """
    if has_subscription(account):
        raise BillingSubscriptionExistsError()
    pending = account.pending_checkout_session_id
    if pending is None:
        return None
    expires_at = account.pending_checkout_expires_at
    if expires_at is not None and expires_at <= datetime.now(UTC):
        _clear_pending(account)
        return None
    try:
        checkout = await stripe.retrieve_checkout_session(pending)
    except StripeError as exc:
        if not exc.not_found:
            raise
        _clear_pending(account)
        return None
    status = checkout.get("status")
    if status == CheckoutStatus.OPEN:
        tags = metadata(checkout)
        url = text(checkout.get("url"))
        if url is not None and offer.matches(tags):
            return url
        try:
            await stripe.expire_checkout_session(
                pending, idempotency_key=idempotency_key("checkout-expire", pending)
            )
        except StripeError as exc:
            if exc.transient:
                raise
            # It closed while we looked, most likely paid; the owner retries once it lands.
            raise BillingCheckoutPendingError() from None
        _clear_pending(account)
        return None
    if status == CheckoutStatus.COMPLETE:
        completed = await apply_completed_checkout(session, stripe, account, checkout)
        # The refusal below must not roll back the subscription the paid checkout produced.
        await session.commit()
        if completed is not None:
            await completed.promote_card(stripe)
        if has_subscription(account):
            raise BillingSubscriptionExistsError()
        raise BillingCheckoutPendingError()
    _clear_pending(account)
    return None


def _clear_pending(account: BillingAccount) -> None:
    account.pending_checkout_session_id = None
    account.pending_checkout_expires_at = None


async def _create_customer(
    session: AsyncSession, stripe: StripeClient, organization_id: UUID
) -> str:
    name = await session.scalar(select(Organization.name).where(Organization.id == organization_id))
    contact = await load_owner_contact(session, organization_id)
    form = {
        "name": name,
        # Receipts go here; the owner changes it in the portal.
        "email": contact.email,
        "metadata": {"organization_id": str(organization_id)},
    }
    customer = await stripe.create_customer(
        form,
        # The account lock serializes first checkouts, so one key per body still makes one
        # customer, and a rename or a new owner within a day is not refused as a replay.
        idempotency_key=idempotency_key("customer", str(organization_id), form_digest(form)),
    )
    customer_id = text(customer.get("id"))
    if customer_id is None:
        raise BillingProviderUnavailableError()
    # Remembered as ours, so it is replaced when the organization changes hands.
    await stage_contact_offered(session, organization_id, contact)
    logger.info("Stripe customer created", organization_id=str(organization_id))
    return customer_id


def _checkout_form(
    config: BillingConfig, account: BillingAccount, offer: _CheckoutOffer
) -> dict[str, Any]:
    organization_id = str(account.organization_id)
    form: dict[str, Any] = {
        "mode": CHECKOUT_MODE_SUBSCRIPTION,
        "customer": account.stripe_customer_id,
        "client_reference_id": organization_id,
        "metadata": {"organization_id": organization_id, **offer.tags()},
        "subscription_data": {"metadata": {"organization_id": organization_id}},
        "line_items": [
            {
                "price": offer.price.price_id,
                "quantity": offer.seats,
                # Seats are bought here, where the member count is known; Checkout cannot see it.
                "adjustable_quantity": {"enabled": False},
            }
        ],
        "success_url": checkout_success_url(account.organization_id, offer.return_to),
        "cancel_url": checkout_cancel_url(account.organization_id, offer.return_to),
        "expires_at": int((datetime.now(UTC) + CHECKOUT_LIFETIME).timestamp()),
    }
    # Always explicit: an account can switch Managed Payments on for every Checkout by default,
    # which would make Link the merchant of record and lock the subscription's card.
    form["managed_payments"] = {"enabled": config.tax_mode is BillingTaxMode.MANAGED}
    if config.tax_mode is BillingTaxMode.AUTOMATIC:
        form["automatic_tax"] = {"enabled": True}
        form["tax_id_collection"] = {"enabled": True}
        form["customer_update"] = {"address": "auto", "name": "auto"}
        form["billing_address_collection"] = "required"
    # Managed: Stripe is the merchant of record and refuses the tax and customer update fields.
    return form
