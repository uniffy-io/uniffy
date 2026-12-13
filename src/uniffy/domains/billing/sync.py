"""Applying Stripe subscription state to an organization's billing row, caps and audit trail."""

from collections.abc import Callable, Mapping
from dataclasses import dataclass
from datetime import datetime
from enum import StrEnum
from typing import Any, Self
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.audit.actions import Action
from uniffy.core.models.billing import BillingAccount, BillingPlan, BillingStatus
from uniffy.domains.billing.audit import stage_billing_audit
from uniffy.domains.billing.catalog import BILLING_CATALOG
from uniffy.domains.billing.entitlements import (
    ENDED_STATUSES,
    Entitlement,
    caps_in_line,
    resolve_entitlement,
    stage_billing_caps,
)
from uniffy.domains.billing.pending import PendingChange, stage_pending_change
from uniffy.domains.billing.pins import pin_current_terms, pin_subscription_terms
from uniffy.domains.billing.stripe.objects import integer, metadata, ref_id, text, timestamp
from uniffy.domains.billing.stripe.prices import PRICE_PLAN_METADATA_KEY
from uniffy.domains.billing.terms import TermsBook, load_account_terms

_STRIPE_STATUSES = {
    "active": BillingStatus.ACTIVE,
    "trialing": BillingStatus.TRIALING,
    "past_due": BillingStatus.PAST_DUE,
    "unpaid": BillingStatus.UNPAID,
    "canceled": BillingStatus.CANCELED,
    "incomplete": BillingStatus.INCOMPLETE,
    "incomplete_expired": BillingStatus.INCOMPLETE_EXPIRED,
    "paused": BillingStatus.PAUSED,
}


class SyncSource(StrEnum):
    WEBHOOK = "webhook"
    CHECKOUT = "checkout"
    OWNER = "owner"
    OPERATOR = "operator"
    ORGANIZATION_DELETED = "organization_deleted"


@dataclass(frozen=True, slots=True)
class OperatorChange:
    """An operator's change recorded under its own audit pair, the reason on the system row."""

    tenant_action: str
    platform_action: str
    reason: str


class SubscriptionRefused(ValueError):
    """The subscription cannot be applied to this account; `code` fits the event error column."""

    def __init__(self, code: str) -> None:
        self.code = code
        super().__init__(code)


@dataclass(frozen=True, slots=True)
class SubscriptionState:
    subscription_id: str
    customer_id: str | None
    item_id: str
    plan: BillingPlan
    seats: int
    status: BillingStatus
    current_period_end: datetime | None
    cancel_at_period_end: bool
    price_id: str | None
    # Per seat per month in minor units, as the item's price states it.
    unit_amount: int | None
    # An increase whose invoice is unpaid; the items above stay as they were until it is paid.
    pending: PendingChange | None = None


@dataclass(frozen=True, slots=True)
class _Snapshot:
    subscription_id: str | None
    plan: BillingPlan
    seats: int | None
    status: BillingStatus
    cancel_at_period_end: bool
    current_period_end: datetime | None
    price_id: str | None
    unit_amount: int | None

    @classmethod
    def of(cls, account: BillingAccount) -> Self:
        return cls(
            subscription_id=account.stripe_subscription_id,
            plan=account.plan,
            seats=account.seats,
            status=account.status,
            cancel_at_period_end=account.cancel_at_period_end,
            current_period_end=account.current_period_end,
            price_id=account.stripe_price_id,
            unit_amount=account.unit_amount,
        )

    def audited_differs(self, other: _Snapshot) -> bool:
        # A renewal only moves the period end; that is routine and leaves no audit row. The
        # first record of a price already paid is no change either.
        return (
            self.subscription_id,
            self.plan,
            self.seats,
            self.status,
            self.cancel_at_period_end,
        ) != (
            other.subscription_id,
            other.plan,
            other.seats,
            other.status,
            other.cancel_at_period_end,
        ) or (self.price_id is not None and self.price_id != other.price_id)


def price_plan(price: Mapping[str, Any]) -> BillingPlan | None:
    lookup_key = text(price.get("lookup_key"))
    spec = BILLING_CATALOG.by_lookup_key(lookup_key) if lookup_key else None
    if spec is not None:
        return spec.plan
    tagged = text(metadata(price).get(PRICE_PLAN_METADATA_KEY))
    if tagged is None or tagged not in BillingPlan:
        return None
    plan = BillingPlan(tagged)
    return plan if BILLING_CATALOG.plan(plan).sold_per_seat else None


def parse_subscription(subscription: Mapping[str, Any]) -> SubscriptionState:
    subscription_id = text(subscription.get("id"))
    if subscription_id is None:
        raise SubscriptionRefused("missing_id")
    raw_status = subscription.get("status")
    status = _STRIPE_STATUSES.get(raw_status) if isinstance(raw_status, str) else None
    if status is None:
        raise SubscriptionRefused("unknown_status")
    item, price, plan = _plan_item(subscription)
    quantity = integer(item.get("quantity"))
    # Recent API versions keep the period on the item; older ones on the subscription.
    period_end = timestamp(item.get("current_period_end")) or timestamp(
        subscription.get("current_period_end")
    )
    scheduled_end = integer(subscription.get("cancel_at")) is not None
    item_id = str(item["id"])
    seats = quantity if quantity is not None else 1
    return SubscriptionState(
        subscription_id=subscription_id,
        customer_id=ref_id(subscription.get("customer")),
        item_id=item_id,
        plan=plan,
        seats=seats,
        status=status,
        current_period_end=period_end,
        cancel_at_period_end=subscription.get("cancel_at_period_end") is True
        or (scheduled_end and status not in ENDED_STATUSES),
        price_id=text(price.get("id")),
        unit_amount=integer(price.get("unit_amount")),
        pending=_pending_change(subscription, item_id, plan, seats),
    )


def _pending_change(
    subscription: Mapping[str, Any], item_id: str, plan: BillingPlan, seats: int
) -> PendingChange | None:
    """Stripe lists only the items the change touches, each with its price inline."""
    update = subscription.get("pending_update")
    if not isinstance(update, Mapping):
        return None
    expires_at = timestamp(update.get("expires_at"))
    if expires_at is None:
        return None
    pending_plan, pending_seats = plan, seats
    items = update.get("subscription_items")
    for item in items if isinstance(items, list) else []:
        if not isinstance(item, Mapping) or text(item.get("id")) != item_id:
            continue
        price = item.get("price")
        pending_plan = (price_plan(price) if isinstance(price, Mapping) else None) or plan
        pending_seats = integer(item.get("quantity")) or seats
    return PendingChange(
        plan=pending_plan,
        seats=pending_seats,
        expires_at=expires_at,
        # The invoice the update cut; paying it applies the change.
        invoice_id=ref_id(subscription.get("latest_invoice")),
    )


def _plan_item(
    subscription: Mapping[str, Any],
) -> tuple[Mapping[str, Any], Mapping[str, Any], BillingPlan]:
    items = subscription.get("items")
    data = items.get("data") if isinstance(items, Mapping) else None
    for item in data if isinstance(data, list) else []:
        if not isinstance(item, Mapping) or text(item.get("id")) is None:
            continue
        price = item.get("price")
        plan = price_plan(price) if isinstance(price, Mapping) else None
        if isinstance(price, Mapping) and plan is not None:
            return item, price, plan
    raise SubscriptionRefused("unknown_price")


async def stage_subscription(
    session: AsyncSession,
    account: BillingAccount,
    subscription: Mapping[str, Any],
    now: datetime,
    *,
    source: SyncSource,
    actor_user_id: UUID | None = None,
    operator_change: OperatorChange | None = None,
    apply_current_terms: bool = False,
    book: TermsBook | None = None,
) -> bool:
    """Expects the account row locked. True when the billing state changed; the same state
    applied twice writes no cap and no audit row. `apply_current_terms` is an operator's
    choice to pin the subscription to its plan's current terms now, cuts included. A caller
    holding the account's terms book passes it along.
    """
    state = parse_subscription(subscription)
    if account.stripe_customer_id is None or state.customer_id != account.stripe_customer_id:
        raise SubscriptionRefused("customer_mismatch")

    def update() -> None:
        account.stripe_subscription_id = state.subscription_id
        account.plan = state.plan
        account.seats = state.seats
        account.status = state.status
        account.current_period_end = state.current_period_end
        account.cancel_at_period_end = state.cancel_at_period_end
        account.stripe_price_id = state.price_id
        account.unit_amount = state.unit_amount
        stage_pending_change(account, state.pending)

    return await _apply(
        session,
        account,
        now,
        update,
        source=source,
        actor_user_id=actor_user_id,
        operator_change=operator_change,
        apply_current_terms=apply_current_terms,
        book=book,
    )


async def stage_subscription_gone(
    session: AsyncSession,
    account: BillingAccount,
    now: datetime,
    *,
    source: SyncSource,
    actor_user_id: UUID | None = None,
) -> bool:
    """For a subscription Stripe no longer knows: it bills nothing, so it reads as canceled."""

    def update() -> None:
        account.status = BillingStatus.CANCELED
        account.cancel_at_period_end = False
        stage_pending_change(account, None)

    return await _apply(session, account, now, update, source=source, actor_user_id=actor_user_id)


async def _apply(
    session: AsyncSession,
    account: BillingAccount,
    now: datetime,
    update: Callable[[], None],
    *,
    source: SyncSource,
    actor_user_id: UUID | None,
    operator_change: OperatorChange | None = None,
    apply_current_terms: bool = False,
    book: TermsBook | None = None,
) -> bool:
    before = _Snapshot.of(account)
    if book is None or not book.holds(account):
        book = await load_account_terms(session, account)
    before_entitlement = resolve_entitlement(book, account, now)
    held_terms_id = account.terms_id
    update()
    # A new pin is the current version of its plan, which the book holds too.
    pin_subscription_terms(
        book, account, held_plan=before.plan, held_subscription_id=before.subscription_id
    )
    if apply_current_terms:
        pin_current_terms(book, account)
    account.last_synced_at = now
    if account.status not in ENDED_STATUSES:
        # The checkout produced its subscription, or a second one must not start beside it.
        account.pending_checkout_session_id = None
        account.pending_checkout_expires_at = None
    after = _Snapshot.of(account)
    entitlement = resolve_entitlement(book, account, now)
    if not entitlement.same_caps(before_entitlement) or not await caps_in_line(
        session, account, entitlement
    ):
        await stage_billing_caps(session, account, entitlement)
    terms_applied = apply_current_terms and account.terms_id != held_terms_id
    if before.audited_differs(after) or terms_applied:
        details = _change_details(before, after, entitlement, source)
        if apply_current_terms:
            details |= {
                "applied_current_terms": True,
                "previous_terms_version": book.version_number(held_terms_id),
                "terms_version": book.version_number(account.terms_id),
            }
        await stage_billing_audit(
            session,
            account.organization_id,
            actor_user_id,
            tenant_action=(
                operator_change.tenant_action
                if operator_change
                else Action.BILLING_SUBSCRIPTION_CHANGED
            ),
            platform_action=(
                operator_change.platform_action
                if operator_change
                else Action.SYSTEM_BILLING_SUBSCRIPTION_CHANGED
            ),
            details=details,
            operator_details={"reason": operator_change.reason} if operator_change else None,
        )
    return before != after


def _change_details(
    before: _Snapshot, after: _Snapshot, entitlement: Entitlement, source: SyncSource
) -> dict[str, Any]:
    return {
        "source": source.value,
        "plan": BILLING_CATALOG.plan(after.plan).id,
        "seats": after.seats,
        "status": after.status.value,
        "cancel_at_period_end": after.cancel_at_period_end,
        "current_period_end": (
            after.current_period_end.isoformat() if after.current_period_end else None
        ),
        "unit_amount": after.unit_amount,
        "previous_plan": BILLING_CATALOG.plan(before.plan).id,
        "previous_seats": before.seats,
        "previous_status": before.status.value,
        "previous_unit_amount": before.unit_amount,
        **effective_details(entitlement),
    }


def effective_details(entitlement: Entitlement) -> dict[str, Any]:
    return {
        "effective_plan": entitlement.plan_id,
        "effective_seats": entitlement.seats,
        "effective_source": entitlement.source.value,
    }
