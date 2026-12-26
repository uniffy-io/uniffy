"""Billing job contracts; an expected refusal returns `JobError` with a `BillingReason` value."""

from enum import StrEnum
from typing import NotRequired, TypedDict
from uuid import UUID

from uniffy.core.jobs import JobRecovery, JobRef, JobReliability, JobWorkload, QueueName

# The API waits on the BEST_EFFORT calls below. The handler deadline sits under the wait
# so a slow Stripe answer comes back as provider_unavailable instead of a dangling request.
BILLING_CALL_JOB_TIMEOUT_SECONDS = 25
BILLING_CALL_WAIT_SECONDS = BILLING_CALL_JOB_TIMEOUT_SECONDS + 5
BILLING_CALL_RESULT_SECONDS = 120

BILLING_APPLY_EVENT_TIMEOUT_SECONDS = 60
BILLING_RECONCILE_TIMEOUT_SECONDS = 50
BILLING_SYNC_PRICES_TIMEOUT_SECONDS = 60
BILLING_REAPPLY_CAPS_TIMEOUT_SECONDS = 300
BILLING_CUSTOMER_TIMEOUT_SECONDS = 40


class SubscriptionAction(StrEnum):
    CHANGE = "change"
    # Cancel and resume act at period end; the subscription runs until then.
    CANCEL = "cancel"
    RESUME = "resume"
    # Keeps the current plan: the unpaid invoice of a waiting change is voided, dropping it.
    DISCARD_PENDING = "discard_pending"


class CreateCheckoutArgs(TypedDict):
    organization_id: str
    actor_user_id: str
    # A BillingPlan value.
    plan: str
    seats: int
    # A CheckoutReturn value.
    return_to: str


class ConfirmCheckoutArgs(TypedDict):
    organization_id: str
    actor_user_id: str
    session_id: str


class CreatePortalSessionArgs(TypedDict):
    organization_id: str
    actor_user_id: str


class PreviewChangeArgs(TypedDict):
    organization_id: str
    # A BillingPlan value.
    plan: str
    seats: int


class UpdateSubscriptionArgs(TypedDict):
    organization_id: str
    actor_user_id: str
    # A SubscriptionAction value.
    action: str
    # A BillingPlan value; None keeps the current plan. Only read for CHANGE.
    plan: str | None
    # None keeps the current seats. Only read for CHANGE.
    seats: int | None


class ListInvoicesArgs(TypedDict):
    organization_id: str
    limit: int


class ApplyEventArgs(TypedDict):
    billing_event_id: str


class CancelForDeletedOrgArgs(TypedDict):
    organization_id: str


class SyncContactArgs(TypedDict):
    organization_id: str


class SettleCustomerArgs(TypedDict):
    organization_id: str


class CreateTermsPriceArgs(TypedDict):
    # A BillingPlan value.
    plan: str
    # The terms version the price will sell, not yet stored.
    version: int
    unit_amount: int


class CreateCustomPriceArgs(TypedDict):
    organization_id: str
    # A BillingPlan value.
    plan: str
    unit_amount: int


class MovePriceArgs(TypedDict):
    organization_id: str
    actor_user_id: str
    # The operator's note, recorded on the platform audit row only.
    reason: str
    # Also pin the plan's current terms at once, cuts included; the limits stay otherwise.
    apply_current_terms: bool
    # The price, and with `apply_current_terms` the terms version, the operator confirmed. A
    # move that runs after either changed is skipped and the subscription stays behind.
    expected_price_id: str | None
    expected_terms_id: str | None


class CloseStaleCheckoutArgs(TypedDict):
    organization_id: str
    # A BillingPlan value whose price for the organization just changed.
    plan: str


class ReapplyCapsArgs(TypedDict):
    # A BillingPlan value.
    plan: str
    # The terms version whose publication started the sweep.
    terms_id: str
    # The last organization id a previous run of the same sweep reached.
    after: str | None


class JobError(TypedDict):
    # A BillingReason value.
    error: str


class CreateCheckoutResult(TypedDict):
    url: str


class ConfirmCheckoutResult(TypedDict):
    # False while the session is still open or its payment is processing.
    applied: bool


class CreatePortalSessionResult(TypedDict):
    url: str


class PreviewChangeResult(TypedDict):
    # The monthly amount rises: Stripe charges `charged_now` at once. Otherwise
    # `next_invoice_credit` comes off the next invoice. Amounts are in minor units.
    increase: bool
    charged_now: int
    next_invoice_credit: int
    currency: str
    next_amount: int
    # Epoch seconds of the next regular invoice.
    next_at: int | None


class UpdateSubscriptionResult(TypedDict):
    # False while a change waits for its payment, and for a discard with nothing to drop.
    applied: bool
    # The change waits until its invoice is paid on Stripe's hosted page at `payment_url`.
    payment_pending: NotRequired[bool]
    payment_url: NotRequired[str | None]
    # A PaymentIssue value.
    payment_issue: NotRequired[str | None]


class InvoiceRow(TypedDict):
    id: str
    number: str
    # Stripe invoice status: draft, open, paid, uncollectible or void.
    status: str
    amount_due: int
    currency: str
    # Epoch seconds, as Stripe reports them.
    created: int
    period_start: NotRequired[int | None]
    period_end: NotRequired[int | None]
    hosted_invoice_url: NotRequired[str | None]
    invoice_pdf: NotRequired[str | None]


class ListInvoicesResult(TypedDict):
    invoices: list[InvoiceRow]


class CreatePriceResult(TypedDict):
    price_id: str


class MovePriceResult(TypedDict):
    # False when the subscription already paid its organization's price, or the move was
    # skipped because the confirmed price or terms are no longer current.
    moved: bool


class CloseStaleCheckoutResult(TypedDict):
    # True when an open checkout at a replaced price was expired.
    closed: bool


CreateCheckoutOutcome = CreateCheckoutResult | JobError
ConfirmCheckoutOutcome = ConfirmCheckoutResult | JobError
CreatePortalSessionOutcome = CreatePortalSessionResult | JobError
PreviewChangeOutcome = PreviewChangeResult | JobError
UpdateSubscriptionOutcome = UpdateSubscriptionResult | JobError
ListInvoicesOutcome = ListInvoicesResult | JobError
CreatePriceOutcome = CreatePriceResult | JobError
MovePriceOutcome = MovePriceResult | JobError
CloseStaleCheckoutOutcome = CloseStaleCheckoutResult | JobError


CREATE_CHECKOUT = JobRef(
    name="billing:create_checkout",
    queue=QueueName.EGRESS,
    workload=JobWorkload.INTEGRATION,
    reliability=JobReliability.BEST_EFFORT,
)

CONFIRM_CHECKOUT = JobRef(
    name="billing:confirm_checkout",
    queue=QueueName.EGRESS,
    workload=JobWorkload.INTEGRATION,
    reliability=JobReliability.BEST_EFFORT,
)

CREATE_PORTAL_SESSION = JobRef(
    name="billing:create_portal_session",
    queue=QueueName.EGRESS,
    workload=JobWorkload.INTEGRATION,
    reliability=JobReliability.BEST_EFFORT,
)

PREVIEW_CHANGE = JobRef(
    name="billing:preview_change",
    queue=QueueName.EGRESS,
    workload=JobWorkload.INTEGRATION,
    reliability=JobReliability.BEST_EFFORT,
)

UPDATE_SUBSCRIPTION = JobRef(
    name="billing:update_subscription",
    queue=QueueName.EGRESS,
    workload=JobWorkload.INTEGRATION,
    reliability=JobReliability.BEST_EFFORT,
)

LIST_INVOICES = JobRef(
    name="billing:list_invoices",
    queue=QueueName.EGRESS,
    workload=JobWorkload.INTEGRATION,
    reliability=JobReliability.BEST_EFFORT,
)

CREATE_TERMS_PRICE = JobRef(
    name="billing:create_terms_price",
    queue=QueueName.EGRESS,
    workload=JobWorkload.INTEGRATION,
    reliability=JobReliability.BEST_EFFORT,
)

CREATE_CUSTOM_PRICE = JobRef(
    name="billing:create_custom_price",
    queue=QueueName.EGRESS,
    workload=JobWorkload.INTEGRATION,
    reliability=JobReliability.BEST_EFFORT,
)

# Losing a move leaves the subscription on the price it already pays, which the operator list
# flags as behind; moving it again is the recovery.
MOVE_PRICE = JobRef(
    name="billing:move_price",
    queue=QueueName.EGRESS,
    workload=JobWorkload.INTEGRATION,
    reliability=JobReliability.BEST_EFFORT,
)

# Losing it leaves the checkout payable at the price it opened with until it expires within the
# hour; the owner's next checkout start retires it as well.
CLOSE_STALE_CHECKOUT = JobRef(
    name="billing:close_stale_checkout",
    queue=QueueName.EGRESS,
    workload=JobWorkload.INTEGRATION,
    reliability=JobReliability.BEST_EFFORT,
)

APPLY_EVENT = JobRef(
    name="billing:apply_event",
    queue=QueueName.EGRESS,
    workload=JobWorkload.INTEGRATION,
    reliability=JobReliability.DURABLE,
    recovery=JobRecovery(
        fact="billing_events rows with processed_at IS NULL",
        trigger="every-minute billing reconcile schedule",
    ),
)

CANCEL_FOR_DELETED_ORG = JobRef(
    name="billing:cancel_for_deleted_org",
    queue=QueueName.EGRESS,
    workload=JobWorkload.INTEGRATION,
    reliability=JobReliability.DURABLE,
    recovery=JobRecovery(
        fact=(
            "billing_accounts with a live stripe_subscription_id or an unexpired "
            "pending_checkout_session_id whose login_organizations.deleted_at is set"
        ),
        trigger="every-minute billing reconcile schedule",
    ),
)

SYNC_CONTACT = JobRef(
    name="billing:sync_contact",
    queue=QueueName.EGRESS,
    workload=JobWorkload.INTEGRATION,
    reliability=JobReliability.DURABLE,
    recovery=JobRecovery(
        fact=(
            "billing_accounts with a stripe_customer_id whose org_settings billing.stripe_contact "
            "digest is not the one of the current owner's address"
        ),
        trigger="every-minute billing reconcile schedule",
    ),
)

SETTLE_CUSTOMER = JobRef(
    name="billing:settle_customer",
    queue=QueueName.EGRESS,
    workload=JobWorkload.INTEGRATION,
    reliability=JobReliability.DURABLE,
    recovery=JobRecovery(
        fact=(
            "billing_accounts with an unsettled stripe_customer_id whose "
            "login_organizations.deleted_at nears the purge"
        ),
        trigger="every-minute billing reconcile schedule, and every purge attempt it holds back",
    ),
)

REAPPLY_CAPS = JobRef(
    name="billing:reapply_caps",
    queue=QueueName.CORE,
    workload=JobWorkload.CONTROL,
    reliability=JobReliability.DURABLE,
    recovery=JobRecovery(
        fact=(
            "the current billing_plan_terms version of a plan with caps_reapplied_at IS NULL, "
            "resumed from caps_sweep_cursor once caps_sweep_heartbeat_at is stale"
        ),
        trigger="every-minute billing reconcile schedule",
    ),
)

RECONCILE_SCHEDULE = JobRef(
    name="cron:billing:reconcile",
    queue=QueueName.EGRESS,
    workload=JobWorkload.INTEGRATION,
    reliability=JobReliability.DURABLE,
    recovery=JobRecovery(
        fact=(
            "due unprocessed billing_events, live subscriptions and open checkouts of deleted "
            "organizations, Stripe customers whose contact is out of date or must be settled, "
            "billing_accounts comps and special terms past their date, and plan terms versions "
            "whose caps sweep never finished"
        ),
        trigger="every-minute egress schedule",
    ),
)

SYNC_PRICES_SCHEDULE = JobRef(
    name="cron:billing:sync_prices",
    queue=QueueName.EGRESS,
    workload=JobWorkload.INTEGRATION,
    reliability=JobReliability.DURABLE,
    recovery=JobRecovery(
        fact="the current billing_plan_terms version of a paid plan with stripe_price_id IS NULL",
        trigger="egress schedule every ten minutes and at worker start",
    ),
)


def apply_event_job_id(billing_event_id: UUID | str) -> str:
    """The webhook and the reconcile sweep share it, so a queued event is never queued twice."""
    return f"billing-event:{billing_event_id}"


def cancel_job_id(organization_id: UUID | str) -> str:
    """The deletion hook and the reconcile sweep share it for the same reason."""
    return f"billing-cancel:{organization_id}"


def contact_job_id(organization_id: UUID | str) -> str:
    """The ownership change and the reconcile sweep share it for the same reason."""
    return f"billing-contact:{organization_id}"


def settle_job_id(organization_id: UUID | str) -> str:
    """The purge that waits for it and the reconcile sweep share it for the same reason."""
    return f"billing-settle:{organization_id}"


def reapply_job_id(terms_id: UUID | str, after: UUID | str | None = None) -> str:
    """The publish and the reconcile sweep share the first id, so one sweep runs per version."""
    return f"billing-reapply:{terms_id}" if after is None else f"billing-reapply:{terms_id}:{after}"


def price_move_job_id(organization_id: UUID | str) -> str:
    """A second confirm of a whole plan's move queues nothing while the first is pending."""
    return f"price-move:{organization_id}"


BILLING_JOB_REFS = (
    CREATE_CHECKOUT,
    CONFIRM_CHECKOUT,
    CREATE_PORTAL_SESSION,
    PREVIEW_CHANGE,
    UPDATE_SUBSCRIPTION,
    LIST_INVOICES,
    CREATE_TERMS_PRICE,
    CREATE_CUSTOM_PRICE,
    MOVE_PRICE,
    CLOSE_STALE_CHECKOUT,
    APPLY_EVENT,
    CANCEL_FOR_DELETED_ORG,
    SYNC_CONTACT,
    SETTLE_CUSTOMER,
    REAPPLY_CAPS,
)
BILLING_SCHEDULED_JOB_REFS = (
    RECONCILE_SCHEDULE,
    SYNC_PRICES_SCHEDULE,
)
