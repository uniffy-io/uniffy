"""Billing refusals, each carrying the reason clients route on."""

from collections.abc import Callable
from enum import StrEnum

from uniffy.core.errors import (
    ConflictError,
    FailedPreconditionError,
    PermissionDeniedError,
    UnavailableError,
    UNIFFYError,
    ValidationError,
)


class BillingReason(StrEnum):
    """Wire reasons; billing jobs also return them as `{"error": reason}`."""

    DISABLED = "billing_disabled"
    PLAN_NOT_SELF_SERVE = "billing_plan_not_self_serve"
    SEATS_OUT_OF_RANGE = "billing_seats_out_of_range"
    SEATS_BELOW_MEMBERS = "billing_seats_below_members"
    SEATS_BELOW_INVITATIONS = "billing_seats_below_invitations"
    SUBSCRIPTION_EXISTS = "billing_subscription_exists"
    NO_SUBSCRIPTION = "billing_no_subscription"
    CHECKOUT_PENDING = "billing_checkout_pending"
    PRICE_UNAVAILABLE = "billing_price_unavailable"
    PROVIDER_UNAVAILABLE = "billing_provider_unavailable"
    STORAGE_QUOTA_LOCKED = "billing_storage_quota_locked"
    CAPS_MANAGED = "billing_caps_managed"
    # The API gate let an owner through who lost the role before the worker ran.
    ACTOR_REFUSED = "billing_actor_refused"
    # Stripe refused the immediate charge for an increase, so nothing changed.
    PAYMENT_FAILED = "billing_payment_failed"
    FREE_ORG_LIMIT = "billing_free_org_limit"
    # New terms would leave a paid plan at its minimum below what Free gives.
    TERMS_BELOW_FREE = "billing_terms_below_free"


class BillingDisabledError(FailedPreconditionError):
    error_reason = BillingReason.DISABLED

    def __init__(self) -> None:
        super().__init__("Billing is not available on this deployment")


class BillingPlanNotSelfServeError(ValidationError):
    error_reason = BillingReason.PLAN_NOT_SELF_SERVE

    def __init__(self) -> None:
        super().__init__("plan", "This plan cannot be bought online")


class BillingSeatsOutOfRangeError(ValidationError):
    error_reason = BillingReason.SEATS_OUT_OF_RANGE

    def __init__(self, min_seats: int | None = None, max_seats: int | None = None) -> None:
        if min_seats is None or max_seats is None:
            super().__init__("seats", "Seat count is outside the plan's range")
        else:
            super().__init__("seats", f"Seats must be between {min_seats:,} and {max_seats:,}.")


class BillingSeatsBelowMembersError(ValidationError):
    error_reason = BillingReason.SEATS_BELOW_MEMBERS

    def __init__(self, active_members: int | None = None) -> None:
        if active_members is None:
            super().__init__("seats", "Seats cannot be fewer than the active members")
        else:
            super().__init__(
                "seats", f"Seats cannot be fewer than the {active_members} active members"
            )


class BillingSeatsBelowInvitationsError(ValidationError):
    """The seats cover the members but not the open invitations, which would then fail to join."""

    error_reason = BillingReason.SEATS_BELOW_INVITATIONS

    def __init__(self, active_members: int | None = None, pending: int | None = None) -> None:
        if active_members is None or pending is None:
            super().__init__(
                "seats", "Seats cannot be fewer than the active members and pending invitations"
            )
        else:
            super().__init__(
                "seats",
                f"Seats cannot be fewer than the {active_members} active members "
                f"and {pending} pending invitations",
            )


class BillingSubscriptionExistsError(ConflictError):
    error_reason = BillingReason.SUBSCRIPTION_EXISTS

    def __init__(self) -> None:
        super().__init__("Subscription", "the organization already has one; change it instead")


class BillingNoSubscriptionError(FailedPreconditionError):
    error_reason = BillingReason.NO_SUBSCRIPTION

    def __init__(self) -> None:
        super().__init__("The organization has no subscription")


class BillingCheckoutPendingError(FailedPreconditionError):
    error_reason = BillingReason.CHECKOUT_PENDING

    def __init__(self) -> None:
        super().__init__("A checkout for this organization is still in progress")


class BillingPriceUnavailableError(UnavailableError):
    error_reason = BillingReason.PRICE_UNAVAILABLE

    def __init__(self) -> None:
        super().__init__("Prices are not available yet; try again shortly")


class BillingProviderUnavailableError(UnavailableError):
    error_reason = BillingReason.PROVIDER_UNAVAILABLE

    def __init__(self) -> None:
        super().__init__("The payment provider cannot be reached; try again shortly")


class BillingActorRefusedError(PermissionDeniedError):
    error_reason = BillingReason.ACTOR_REFUSED

    def __init__(self) -> None:
        super().__init__("the change needs a role you no longer hold")


class BillingStorageQuotaLockedError(PermissionDeniedError):
    """With billing on, the plan sets the ceiling for the organization's storage quota."""

    error_reason = BillingReason.STORAGE_QUOTA_LOCKED

    def __init__(self) -> None:
        super().__init__("exceed the plan limit", "storage quota")


class BillingCapsManagedError(FailedPreconditionError):
    """With billing on, billing owns the plan and member cap; a comp or special terms override it."""

    error_reason = BillingReason.CAPS_MANAGED

    def __init__(self) -> None:
        super().__init__(
            "Billing sets the plan and member cap. "
            "Grant a complimentary plan or special terms instead"
        )


class BillingPaymentFailedError(FailedPreconditionError):
    """An increase is charged at once; a refused card leaves plan, seats and caps as they were."""

    error_reason = BillingReason.PAYMENT_FAILED

    def __init__(self) -> None:
        super().__init__("The payment for this change failed; update the card in Manage billing")


class BillingFreeOrgLimitError(FailedPreconditionError):
    """The creator already made the lifetime number of organizations that never left Free."""

    error_reason = BillingReason.FREE_ORG_LIMIT

    def __init__(self) -> None:
        super().__init__("You have reached the limit of Free organizations you can create")


class BillingTermsBelowFreeError(ValidationError):
    """Moving off Free must never shrink an organization, even at a paid plan's smallest size."""

    error_reason = BillingReason.TERMS_BELOW_FREE

    def __init__(self) -> None:
        super().__init__(
            "terms", "Every paid plan at its minimum must give at least what Free gives"
        )


_ERRORS: dict[BillingReason, Callable[[], UNIFFYError]] = {
    BillingReason.DISABLED: BillingDisabledError,
    BillingReason.PLAN_NOT_SELF_SERVE: BillingPlanNotSelfServeError,
    BillingReason.SEATS_OUT_OF_RANGE: BillingSeatsOutOfRangeError,
    BillingReason.SEATS_BELOW_MEMBERS: BillingSeatsBelowMembersError,
    BillingReason.SEATS_BELOW_INVITATIONS: BillingSeatsBelowInvitationsError,
    BillingReason.SUBSCRIPTION_EXISTS: BillingSubscriptionExistsError,
    BillingReason.NO_SUBSCRIPTION: BillingNoSubscriptionError,
    BillingReason.CHECKOUT_PENDING: BillingCheckoutPendingError,
    BillingReason.PRICE_UNAVAILABLE: BillingPriceUnavailableError,
    BillingReason.PROVIDER_UNAVAILABLE: BillingProviderUnavailableError,
    BillingReason.STORAGE_QUOTA_LOCKED: BillingStorageQuotaLockedError,
    BillingReason.CAPS_MANAGED: BillingCapsManagedError,
    BillingReason.ACTOR_REFUSED: BillingActorRefusedError,
    BillingReason.PAYMENT_FAILED: BillingPaymentFailedError,
    BillingReason.FREE_ORG_LIMIT: BillingFreeOrgLimitError,
    BillingReason.TERMS_BELOW_FREE: BillingTermsBelowFreeError,
}


def billing_error(reason: str) -> UNIFFYError:
    """Turn a job's `error` reason into the typed refusal; an unknown one reads as unavailable."""
    try:
        return _ERRORS[BillingReason(reason)]()
    except ValueError:
        return BillingProviderUnavailableError()
