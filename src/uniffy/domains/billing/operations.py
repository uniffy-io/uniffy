"""Billing actions for one organization, checked against PostgreSQL before Stripe work is queued."""

import re
from collections.abc import Mapping
from dataclasses import replace
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.errors import ValidationError
from uniffy.core.jobs import JobRef
from uniffy.core.models.billing import BillingAccount, BillingPlan
from uniffy.core.models.login.organization_member import OrganizationRole
from uniffy.domains.billing.accounts import get_billing_account
from uniffy.domains.billing.budgets import (
    CHECKOUT_BUDGET,
    STRIPE_BUDGET,
    CallBudget,
    spend_call_budget,
)
from uniffy.domains.billing.calls import (
    Invoice,
    PaymentHold,
    SubscriptionPreview,
    call_billing_job,
    read_applied,
    read_invoices,
    read_payment_hold,
    read_preview,
    read_url,
)
from uniffy.domains.billing.catalog import BILLING_CATALOG, PlanSpec
from uniffy.domains.billing.config import CheckoutReturn, require_billing_config
from uniffy.domains.billing.entitlements import account_seat_range
from uniffy.domains.billing.errors import (
    BillingNoSubscriptionError,
    BillingPlanNotSelfServeError,
    BillingPriceUnavailableError,
    BillingSubscriptionExistsError,
)
from uniffy.domains.billing.jobs.contracts import (
    CONFIRM_CHECKOUT,
    CREATE_CHECKOUT,
    CREATE_PORTAL_SESSION,
    LIST_INVOICES,
    PREVIEW_CHANGE,
    UPDATE_SUBSCRIPTION,
    ConfirmCheckoutArgs,
    CreateCheckoutArgs,
    CreatePortalSessionArgs,
    ListInvoicesArgs,
    PreviewChangeArgs,
    SubscriptionAction,
    UpdateSubscriptionArgs,
)
from uniffy.domains.billing.overview import (
    AccountState,
    BillingOverview,
    account_state,
    has_subscription,
    holds_plan,
    load_plan_offers,
    load_usage,
)
from uniffy.domains.billing.pending import stored_pending_change
from uniffy.domains.billing.prices import load_organization_prices
from uniffy.domains.billing.seats import require_seats_cover_members, require_seats_in_range
from uniffy.domains.billing.terms import TermsBook, load_account_terms
from uniffy.domains.organizations.operations import OrganizationOperations

DEFAULT_INVOICE_LIMIT = 12
MAX_INVOICE_LIMIT = 100
_CHECKOUT_SESSION_ID = re.compile(r"cs_[A-Za-z0-9_]{8,250}")


class BillingOperations:
    def __init__(self, session: AsyncSession) -> None:
        self._session = session
        self._organizations = OrganizationOperations(session)

    async def get_billing(self, user_id: UUID, organization_id: UUID) -> BillingOverview:
        require_billing_config()
        membership = await self._organizations.require_org_admin(user_id, organization_id)
        account = await get_billing_account(self._session, organization_id)
        book = await load_account_terms(self._session, account)
        now = datetime.now(UTC)
        return BillingOverview(
            account=account_state(book, account, now),
            offers=await load_plan_offers(
                self._session, book, account, now, organization_id=organization_id
            ),
            usage=await load_usage(self._session, organization_id),
            can_manage=membership.role == OrganizationRole.OWNER,
        )

    async def start_checkout(
        self,
        user_id: UUID,
        organization_id: UUID,
        plan: BillingPlan | None,
        seats: int,
        return_to: CheckoutReturn = CheckoutReturn.BILLING,
    ) -> str:
        """An open checkout is reused by the job; a live subscription changes in place instead."""
        require_billing_config()
        await self._organizations.require_org_owner(user_id, organization_id)
        spec = _self_serve_spec(plan)
        account = await get_billing_account(self._session, organization_id)
        book = await load_account_terms(self._session, account)
        await self._require_seats(organization_id, book, account, spec, seats)
        if has_subscription(account):
            raise BillingSubscriptionExistsError()
        await self._require_price(organization_id, book, spec.plan)
        result = await self._call_stripe(
            CREATE_CHECKOUT,
            CreateCheckoutArgs(
                organization_id=str(organization_id),
                actor_user_id=str(user_id),
                plan=spec.plan.value,
                seats=seats,
                return_to=return_to.value,
            ),
            user_id=user_id,
            organization_id=organization_id,
            budget=CHECKOUT_BUDGET,
        )
        return read_url(CREATE_CHECKOUT, result)

    async def confirm_checkout(
        self, user_id: UUID, organization_id: UUID, session_id: str
    ) -> tuple[bool, AccountState]:
        require_billing_config()
        await self._organizations.require_org_owner(user_id, organization_id)
        if not _CHECKOUT_SESSION_ID.fullmatch(session_id):
            raise ValidationError("session_id", "Not a checkout session id")
        result = await self._call_stripe(
            CONFIRM_CHECKOUT,
            ConfirmCheckoutArgs(
                organization_id=str(organization_id),
                actor_user_id=str(user_id),
                session_id=session_id,
            ),
            user_id=user_id,
            organization_id=organization_id,
            budget=CHECKOUT_BUDGET,
        )
        applied = read_applied(CONFIRM_CHECKOUT, result)
        return applied, await self._account_state(organization_id)

    async def preview_change(
        self, user_id: UUID, organization_id: UUID, plan: BillingPlan | None, seats: int | None
    ) -> SubscriptionPreview:
        require_billing_config()
        await self._organizations.require_org_owner(user_id, organization_id)
        _, _, spec, target_seats = await self._resolve_change(organization_id, plan, seats)
        result = await self._call_stripe(
            PREVIEW_CHANGE,
            PreviewChangeArgs(
                organization_id=str(organization_id),
                plan=spec.plan.value,
                seats=target_seats,
            ),
            user_id=user_id,
            organization_id=organization_id,
            budget=STRIPE_BUDGET,
        )
        return read_preview(PREVIEW_CHANGE, result, spec.plan, target_seats)

    async def update_subscription(
        self, user_id: UUID, organization_id: UUID, plan: BillingPlan | None, seats: int | None
    ) -> tuple[AccountState, PaymentHold | None]:
        """The hold says where and why an increase waits for its payment; None once applied."""
        require_billing_config()
        await self._organizations.require_org_owner(user_id, organization_id)
        account, book, spec, target_seats = await self._resolve_change(organization_id, plan, seats)
        if spec.plan == account.plan and target_seats == account.seats:
            return account_state(book, account, datetime.now(UTC)), None
        result = await self._call_stripe(
            UPDATE_SUBSCRIPTION,
            UpdateSubscriptionArgs(
                organization_id=str(organization_id),
                actor_user_id=str(user_id),
                action=SubscriptionAction.CHANGE.value,
                plan=spec.plan.value,
                seats=target_seats,
            ),
            user_id=user_id,
            organization_id=organization_id,
            budget=STRIPE_BUDGET,
        )
        hold = read_payment_hold(UPDATE_SUBSCRIPTION, result)
        return await self._account_state(organization_id), hold

    async def discard_pending_change(
        self, user_id: UUID, organization_id: UUID
    ) -> tuple[bool, AccountState]:
        """Keeps the current plan; with no change waiting nothing reaches Stripe."""
        require_billing_config()
        await self._organizations.require_org_owner(user_id, organization_id)
        account = await self._require_subscription(organization_id)
        if stored_pending_change(account, datetime.now(UTC)) is None:
            return False, await self._state_of(account)
        result = await self._call_stripe(
            UPDATE_SUBSCRIPTION,
            UpdateSubscriptionArgs(
                organization_id=str(organization_id),
                actor_user_id=str(user_id),
                action=SubscriptionAction.DISCARD_PENDING.value,
                plan=None,
                seats=None,
            ),
            user_id=user_id,
            organization_id=organization_id,
            budget=STRIPE_BUDGET,
        )
        discarded = read_applied(UPDATE_SUBSCRIPTION, result)
        return discarded, await self._account_state(organization_id)

    async def cancel_subscription(self, user_id: UUID, organization_id: UUID) -> AccountState:
        return await self._set_period_end_cancel(user_id, organization_id, SubscriptionAction.CANCEL)

    async def resume_subscription(self, user_id: UUID, organization_id: UUID) -> AccountState:
        return await self._set_period_end_cancel(user_id, organization_id, SubscriptionAction.RESUME)

    async def create_portal_session(self, user_id: UUID, organization_id: UUID) -> str:
        require_billing_config()
        await self._organizations.require_org_owner(user_id, organization_id)
        account = await get_billing_account(self._session, organization_id)
        if account is None or account.stripe_customer_id is None:
            raise BillingNoSubscriptionError()
        result = await self._call_stripe(
            CREATE_PORTAL_SESSION,
            CreatePortalSessionArgs(
                organization_id=str(organization_id),
                actor_user_id=str(user_id),
            ),
            user_id=user_id,
            organization_id=organization_id,
            budget=STRIPE_BUDGET,
        )
        return read_url(CREATE_PORTAL_SESSION, result)

    async def list_invoices(self, user_id: UUID, organization_id: UUID, limit: int) -> list[Invoice]:
        """Admins see the rows; the hosted page and PDF carry the owner's billing name, address
        and tax id, so only the owner gets those links.
        """
        require_billing_config()
        membership = await self._organizations.require_org_admin(user_id, organization_id)
        account = await get_billing_account(self._session, organization_id)
        if account is None or account.stripe_customer_id is None:
            return []
        result = await self._call_stripe(
            LIST_INVOICES,
            ListInvoicesArgs(organization_id=str(organization_id), limit=_invoice_limit(limit)),
            user_id=user_id,
            organization_id=organization_id,
            budget=STRIPE_BUDGET,
        )
        invoices = read_invoices(LIST_INVOICES, result)
        if membership.role == OrganizationRole.OWNER:
            return invoices
        return [
            replace(invoice, hosted_invoice_url=None, invoice_pdf_url=None) for invoice in invoices
        ]

    async def _set_period_end_cancel(
        self, user_id: UUID, organization_id: UUID, action: SubscriptionAction
    ) -> AccountState:
        require_billing_config()
        await self._organizations.require_org_owner(user_id, organization_id)
        account = await self._require_subscription(organization_id)
        already_done = account.cancel_at_period_end == (action == SubscriptionAction.CANCEL)
        if already_done:
            return await self._state_of(account)
        result = await self._call_stripe(
            UPDATE_SUBSCRIPTION,
            UpdateSubscriptionArgs(
                organization_id=str(organization_id),
                actor_user_id=str(user_id),
                action=action.value,
                plan=None,
                seats=None,
            ),
            user_id=user_id,
            organization_id=organization_id,
            budget=STRIPE_BUDGET,
        )
        read_applied(UPDATE_SUBSCRIPTION, result)
        return await self._account_state(organization_id)

    async def _resolve_change(
        self, organization_id: UUID, plan: BillingPlan | None, seats: int | None
    ) -> tuple[BillingAccount, TermsBook, PlanSpec, int]:
        """A change keeps the current plan or seat count for whichever the request leaves out."""
        account = await self._require_subscription(organization_id)
        book = await load_account_terms(self._session, account)
        spec = _self_serve_spec(plan or account.plan)
        target_seats = seats
        if target_seats is None:
            seat_range = account_seat_range(book, account, spec.plan, datetime.now(UTC))
            floor = seat_range.min_seats if seat_range is not None else 0
            target_seats = max(account.seats or 0, floor)
        await self._require_seats(organization_id, book, account, spec, target_seats)
        # A seat change keeps the price the subscription pays; only a new plan needs one.
        if spec.plan != account.plan:
            await self._require_price(organization_id, book, spec.plan)
        return account, book, spec, target_seats

    async def _require_subscription(self, organization_id: UUID) -> BillingAccount:
        account = await get_billing_account(self._session, organization_id)
        if account is None or not holds_plan(account):
            raise BillingNoSubscriptionError()
        return account

    async def _require_seats(
        self,
        organization_id: UUID,
        book: TermsBook,
        account: BillingAccount | None,
        spec: PlanSpec,
        seats: int,
    ) -> None:
        require_seats_in_range(
            account_seat_range(book, account, spec.plan, datetime.now(UTC)), seats
        )
        await require_seats_cover_members(self._session, organization_id, seats)

    async def _require_price(
        self, organization_id: UUID, book: TermsBook, plan: BillingPlan
    ) -> None:
        if plan not in await load_organization_prices(self._session, organization_id, book):
            raise BillingPriceUnavailableError()

    async def _account_state(self, organization_id: UUID) -> AccountState:
        return await self._state_of(await get_billing_account(self._session, organization_id))

    async def _state_of(self, account: BillingAccount | None) -> AccountState:
        book = await load_account_terms(self._session, account)
        return account_state(book, account, datetime.now(UTC))

    async def _call_stripe(
        self,
        ref: JobRef,
        args: Mapping[str, Any],
        *,
        user_id: UUID,
        organization_id: UUID,
        budget: CallBudget,
    ) -> dict[str, Any]:
        await spend_call_budget(budget, user_id=user_id, organization_id=organization_id)
        # Hands the connection back to the pool while the worker talks to Stripe.
        await self._session.commit()
        return await call_billing_job(ref, args)


def _self_serve_spec(plan: BillingPlan | None) -> PlanSpec:
    if plan is None:
        raise ValidationError("plan", "Choose a plan.")
    spec = BILLING_CATALOG.plan(plan)
    if not spec.self_serve:
        raise BillingPlanNotSelfServeError()
    return spec


def _invoice_limit(limit: int) -> int:
    if limit <= 0:
        return DEFAULT_INVOICE_LIMIT
    return min(limit, MAX_INVOICE_LIMIT)
