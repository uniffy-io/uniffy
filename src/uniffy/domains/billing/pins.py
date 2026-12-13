"""Which terms version each side of an organization's billing reads its caps from."""

from uniffy.core.models.billing import BillingAccount, BillingPlan
from uniffy.domains.billing.entitlements import ENDED_OR_NONE_STATUSES
from uniffy.domains.billing.terms import TermsBook


def pinned_plan(account: BillingAccount) -> BillingPlan:
    """The plan the subscription pin belongs to. A subscription Stripe can still collect on
    keeps its plan's pin while unpaid or paused, so a recovered payment reads the terms it
    bought; once it ended the subscription side is Free.
    """
    if account.stripe_subscription_id is None or account.status in ENDED_OR_NONE_STATUSES:
        return BillingPlan.FREE
    return account.plan


def pin_subscription_terms(
    book: TermsBook,
    account: BillingAccount,
    *,
    held_plan: BillingPlan,
    held_subscription_id: str | None,
) -> None:
    """Expects the account already holding the applied subscription and `held_plan` the plan
    it stored before. Only a purchase moves the pin: a new subscription or a switch to another
    plan pins that plan's current version, and an ended subscription the current Free version.
    A seat change, a new price or a payment failing and recovering keeps it, so neither a price
    action nor a status change ever applies a cut. The book must hold the account's pins.
    """
    plan = pinned_plan(account)
    purchase = plan is not BillingPlan.FREE and (
        account.plan != held_plan or account.stripe_subscription_id != held_subscription_id
    )
    if not purchase and _pin_plan(book, account) == plan:
        return
    account.terms_id = book.current_terms(plan).id


def pin_current_terms(book: TermsBook, account: BillingAccount) -> None:
    """An operator's explicit choice to put the subscription side on its plan's current terms,
    cuts included.
    """
    account.terms_id = book.current_terms(pinned_plan(account)).id


def pin_comp_terms(book: TermsBook, account: BillingAccount) -> None:
    """A comp reads the terms current when it is set."""
    account.comp_terms_id = (
        book.current_terms(account.comp_plan).id if account.comp_plan is not None else None
    )


def fill_missing_pins(book: TermsBook, account: BillingAccount) -> bool:
    """Pins a side whose pin is missing or names another plan to the current version, which
    is what it reads anyway. The book must hold the account's pins. True when a pin changed.
    """
    changed = False
    side = book.pinned(account.terms_id, pinned_plan(account))
    if side.id is not None and side.id != account.terms_id:
        account.terms_id = side.id
        changed = True
    if account.comp_plan is not None:
        comp = book.pinned(account.comp_terms_id, account.comp_plan)
        if comp.id is not None and comp.id != account.comp_terms_id:
            account.comp_terms_id = comp.id
            changed = True
    return changed


def _pin_plan(book: TermsBook, account: BillingAccount) -> BillingPlan | None:
    version = book.versions.get(account.terms_id) if account.terms_id is not None else None
    return version.plan if version is not None else None
