"""Mapping billing state to `billing.v1` messages; money stays integer minor units plus currency."""

from uniffy_proto.billing.v1.billing_pb import BillingAccount as BillingAccountProto
from uniffy_proto.billing.v1.billing_pb import BillingInvoice as BillingInvoiceProto
from uniffy_proto.billing.v1.billing_pb import BillingInvoiceStatus as BillingInvoiceStatusProto
from uniffy_proto.billing.v1.billing_pb import BillingPaymentIssue as BillingPaymentIssueProto
from uniffy_proto.billing.v1.billing_pb import BillingPlan as BillingPlanProto
from uniffy_proto.billing.v1.billing_pb import BillingPlanOffer as BillingPlanOfferProto
from uniffy_proto.billing.v1.billing_pb import BillingStatus as BillingStatusProto
from uniffy_proto.billing.v1.billing_pb import BillingUsage as BillingUsageProto
from uniffy_proto.billing.v1.billing_pb import CheckoutReturn as CheckoutReturnProto
from uniffy_proto.billing.v1.billing_pb import PreviewSubscriptionChangeResponse

from uniffy.core.converters.proto import datetime_to_timestamp, optional_timestamp
from uniffy.core.models.billing import BillingPlan, BillingStatus
from uniffy.domains.billing.calls import Invoice, InvoiceStatus, SubscriptionPreview
from uniffy.domains.billing.catalog import BILLING_CATALOG, GIB
from uniffy.domains.billing.config import CheckoutReturn
from uniffy.domains.billing.overview import AccountState, BillingUsage, PlanOffer
from uniffy.domains.billing.pending import PaymentIssue

PLAN_TO_PROTO: dict[BillingPlan, BillingPlanProto] = {
    BillingPlan.FREE: BillingPlanProto.FREE,
    BillingPlan.TEAM: BillingPlanProto.TEAM,
    BillingPlan.BUSINESS: BillingPlanProto.BUSINESS,
}
PLAN_FROM_PROTO: dict[BillingPlanProto, BillingPlan] = {
    proto: plan for plan, proto in PLAN_TO_PROTO.items()
}

STATUS_TO_PROTO: dict[BillingStatus, BillingStatusProto] = {
    BillingStatus.NONE: BillingStatusProto.NONE,
    BillingStatus.ACTIVE: BillingStatusProto.ACTIVE,
    BillingStatus.TRIALING: BillingStatusProto.TRIALING,
    BillingStatus.PAST_DUE: BillingStatusProto.PAST_DUE,
    BillingStatus.UNPAID: BillingStatusProto.UNPAID,
    BillingStatus.CANCELED: BillingStatusProto.CANCELED,
    BillingStatus.INCOMPLETE: BillingStatusProto.INCOMPLETE,
    BillingStatus.INCOMPLETE_EXPIRED: BillingStatusProto.INCOMPLETE_EXPIRED,
    BillingStatus.PAUSED: BillingStatusProto.PAUSED,
}

_CHECKOUT_RETURN_FROM_PROTO: dict[CheckoutReturnProto, CheckoutReturn] = {
    CheckoutReturnProto.BILLING: CheckoutReturn.BILLING,
    CheckoutReturnProto.ONBOARDING: CheckoutReturn.ONBOARDING,
}

_INVOICE_STATUS_TO_PROTO: dict[InvoiceStatus, BillingInvoiceStatusProto] = {
    InvoiceStatus.DRAFT: BillingInvoiceStatusProto.DRAFT,
    InvoiceStatus.OPEN: BillingInvoiceStatusProto.OPEN,
    InvoiceStatus.PAID: BillingInvoiceStatusProto.PAID,
    InvoiceStatus.UNCOLLECTIBLE: BillingInvoiceStatusProto.UNCOLLECTIBLE,
    InvoiceStatus.VOID: BillingInvoiceStatusProto.VOID,
}

_PAYMENT_ISSUE_TO_PROTO: dict[PaymentIssue, BillingPaymentIssueProto] = {
    PaymentIssue.AUTHENTICATION_REQUIRED: BillingPaymentIssueProto.AUTHENTICATION_REQUIRED,
    PaymentIssue.DECLINED: BillingPaymentIssueProto.DECLINED,
}


def plan_from_proto(value: BillingPlanProto) -> BillingPlan | None:
    """None for UNSPECIFIED and for a value this server does not know."""
    return PLAN_FROM_PROTO.get(value)


def checkout_return_from_proto(value: CheckoutReturnProto) -> CheckoutReturn:
    """UNSPECIFIED and a value this server does not know return to the billing page."""
    return _CHECKOUT_RETURN_FROM_PROTO.get(value, CheckoutReturn.BILLING)


def account_to_proto(state: AccountState) -> BillingAccountProto:
    """Special terms reach the tenant as their extras and end date only, never the reason."""
    entitlement = state.entitlement
    special = state.special.terms if state.special is not None else None
    pending = state.pending
    return BillingAccountProto(
        effective_plan=PLAN_TO_PROTO[entitlement.plan],
        effective_seats=entitlement.seats,
        plan=PLAN_TO_PROTO[state.plan],
        status=STATUS_TO_PROTO[state.status],
        seats=state.seats,
        current_period_end=optional_timestamp(state.current_period_end),
        cancel_at_period_end=state.cancel_at_period_end,
        comp_plan=PLAN_TO_PROTO[state.comp_plan] if state.comp_plan is not None else None,
        comp_until=optional_timestamp(state.comp_until),
        has_customer=state.has_customer,
        unit_amount=state.unit_amount,
        extra_members=special.extra_members if special is not None else None,
        extra_storage_gib=special.extra_storage_gib if special is not None else None,
        special_until=optional_timestamp(special.until if special is not None else None),
        pending_plan=PLAN_TO_PROTO[pending.plan] if pending is not None else None,
        pending_seats=pending.seats if pending is not None else None,
        pending_expires_at=optional_timestamp(pending.expires_at if pending is not None else None),
        pending_invoice_id=pending.invoice_id if pending is not None else None,
    )


def payment_issue_to_proto(issue: PaymentIssue | None) -> BillingPaymentIssueProto:
    if issue is None:
        return BillingPaymentIssueProto.UNSPECIFIED
    return _PAYMENT_ISSUE_TO_PROTO[issue]


def offer_to_proto(offer: PlanOffer) -> BillingPlanOfferProto:
    spec = offer.spec
    terms = offer.terms
    seat_range = offer.seat_range
    return BillingPlanOfferProto(
        plan=PLAN_TO_PROTO[spec.plan],
        name=spec.name,
        self_serve=spec.self_serve,
        min_seats=seat_range.min_seats if seat_range is not None else 0,
        max_seats=seat_range.max_seats if seat_range is not None else 0,
        member_cap=terms.member_cap,
        storage_bytes=terms.storage_gib * GIB,
        storage_per_seat=terms.storage_per_seat,
        unit_amount=offer.price.unit_amount if offer.price is not None else None,
        currency=offer.price.currency if offer.price is not None else BILLING_CATALOG.currency,
        available=offer.available,
        custom_price=offer.price is not None and offer.price.custom,
    )


def usage_to_proto(usage: BillingUsage) -> BillingUsageProto:
    return BillingUsageProto(
        active_members=usage.active_members,
        pending_invitations=usage.pending_invitations,
        max_members=usage.max_members,
        storage_used_bytes=usage.storage_used_bytes,
        storage_quota_bytes=usage.storage_quota_bytes,
    )


def invoice_to_proto(invoice: Invoice) -> BillingInvoiceProto:
    return BillingInvoiceProto(
        id=invoice.id,
        number=invoice.number,
        status=(
            _INVOICE_STATUS_TO_PROTO[invoice.status]
            if invoice.status is not None
            else BillingInvoiceStatusProto.UNSPECIFIED
        ),
        amount_due=invoice.amount_due,
        currency=invoice.currency,
        created_at=datetime_to_timestamp(invoice.created_at),
        period_start=optional_timestamp(invoice.period_start),
        period_end=optional_timestamp(invoice.period_end),
        hosted_invoice_url=invoice.hosted_invoice_url,
        invoice_pdf_url=invoice.invoice_pdf_url,
    )


def preview_to_proto(preview: SubscriptionPreview) -> PreviewSubscriptionChangeResponse:
    return PreviewSubscriptionChangeResponse(
        plan=PLAN_TO_PROTO[preview.plan],
        seats=preview.seats,
        increase=preview.increase,
        charged_now=preview.charged_now,
        next_invoice_credit=preview.next_invoice_credit,
        next_amount=preview.next_amount,
        currency=preview.currency,
        next_at=optional_timestamp(preview.next_at),
    )
