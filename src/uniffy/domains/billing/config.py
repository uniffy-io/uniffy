"""Stripe billing settings read once from the environment; unset leaves billing dormant."""

from dataclasses import dataclass, field
from enum import StrEnum
from functools import lru_cache
from uuid import UUID

from uniffy.core import env
from uniffy.domains.billing.errors import BillingDisabledError

API_KEY_ENV = "UNIFFY_STRIPE_API_KEY"
WEBHOOK_SECRET_ENV = "UNIFFY_STRIPE_WEBHOOK_SECRET"
TAX_MODE_ENV = "UNIFFY_STRIPE_TAX_MODE"
PORTAL_CONFIGURATION_ENV = "UNIFFY_STRIPE_PORTAL_CONFIGURATION_ID"
FREE_ORGS_PER_USER_ENV = "UNIFFY_BILLING_FREE_ORGS_PER_USER"

BILLING_PAGE_PATH = "/admin/billing"
ONBOARDING_PAGE_PATH = "/onboarding"
CHECKOUT_ORGANIZATION_PARAM = "org"

DEFAULT_FREE_ORGS_PER_USER = 2

_DEFAULT_BASE_URL = "http://localhost:5173"
_API_KEY_PREFIXES = ("sk_", "rk_")
_WEBHOOK_SECRET_PREFIX = "whsec_"
_PORTAL_CONFIGURATION_PREFIX = "bpc_"
# Bounds the digits before int() parses them; no real limit comes near it.
_MAX_FREE_ORGS_DIGITS = 6


class BillingTaxMode(StrEnum):
    NONE = "none"
    # Stripe Tax computes tax and Checkout collects VAT ids.
    AUTOMATIC = "automatic"
    # Stripe Managed Payments acts as merchant of record.
    MANAGED = "managed"


class CheckoutReturn(StrEnum):
    """The app page Stripe sends the owner back to; never a caller supplied address."""

    BILLING = "billing"
    # A pending entry flow keeps its owner on /onboarding, so a return to billing would be lost.
    ONBOARDING = "onboarding"


_RETURN_PATHS: dict[CheckoutReturn, str] = {
    CheckoutReturn.BILLING: BILLING_PAGE_PATH,
    CheckoutReturn.ONBOARDING: ONBOARDING_PAGE_PATH,
}


class BillingConfigError(RuntimeError):
    """Messages name the offending variable and never echo its value."""


@dataclass(frozen=True, slots=True)
class BillingConfig:
    api_key: str = field(repr=False)
    webhook_secret: str = field(repr=False)
    tax_mode: BillingTaxMode
    portal_configuration_id: str | None
    # Lifetime count of organizations a user may create that never held a paid or comp plan.
    free_orgs_per_user: int


@lru_cache(maxsize=1)
def load_billing_config() -> BillingConfig | None:
    """None when billing is off. Web and worker startup call it so bad settings fail the boot."""
    api_key = _env(API_KEY_ENV)
    webhook_secret = _env(WEBHOOK_SECRET_ENV)
    if not api_key and not webhook_secret:
        return None
    if not api_key or not webhook_secret:
        # Half set is refused: a hosted deployment that ran on without caps would fail open.
        missing = API_KEY_ENV if not api_key else WEBHOOK_SECRET_ENV
        raise BillingConfigError(
            f"{missing} is not set. Set both {API_KEY_ENV} and {WEBHOOK_SECRET_ENV} "
            "to enable billing, or neither to keep it off."
        )
    if not api_key.startswith(_API_KEY_PREFIXES):
        raise BillingConfigError(f"{API_KEY_ENV} must be a Stripe secret or restricted key")
    if not webhook_secret.startswith(_WEBHOOK_SECRET_PREFIX):
        raise BillingConfigError(f"{WEBHOOK_SECRET_ENV} must be a Stripe webhook signing secret")
    portal_configuration_id = _env(PORTAL_CONFIGURATION_ENV) or None
    if portal_configuration_id and not portal_configuration_id.startswith(
        _PORTAL_CONFIGURATION_PREFIX
    ):
        raise BillingConfigError(
            f"{PORTAL_CONFIGURATION_ENV} must be a Stripe portal configuration id"
        )
    return BillingConfig(
        api_key=api_key,
        webhook_secret=webhook_secret,
        tax_mode=_tax_mode(),
        portal_configuration_id=portal_configuration_id,
        free_orgs_per_user=_free_orgs_per_user(),
    )


def billing_enabled() -> bool:
    return load_billing_config() is not None


def require_billing_config() -> BillingConfig:
    config = load_billing_config()
    if config is None:
        raise BillingDisabledError()
    return config


def reset_billing_config() -> None:
    """Tests change the environment between cases; production reads it once."""
    load_billing_config.cache_clear()


def checkout_success_url(organization_id: UUID, return_to: CheckoutReturn) -> str:
    """Names the organization, so a return that lands in another one is not confirmed there."""
    # Stripe substitutes the literal {CHECKOUT_SESSION_ID} placeholder on redirect.
    return (
        f"{_base_url()}{_RETURN_PATHS[return_to]}?checkout=success&"
        f"{CHECKOUT_ORGANIZATION_PARAM}={organization_id}&session_id={{CHECKOUT_SESSION_ID}}"
    )


def checkout_cancel_url(organization_id: UUID, return_to: CheckoutReturn) -> str:
    return (
        f"{_base_url()}{_RETURN_PATHS[return_to]}?checkout=cancel&"
        f"{CHECKOUT_ORGANIZATION_PARAM}={organization_id}"
    )


def portal_return_url() -> str:
    return f"{_base_url()}{BILLING_PAGE_PATH}"


def _tax_mode() -> BillingTaxMode:
    raw = _env(TAX_MODE_ENV).lower() or BillingTaxMode.NONE.value
    try:
        return BillingTaxMode(raw)
    except ValueError:
        choices = ", ".join(mode.value for mode in BillingTaxMode)
        raise BillingConfigError(f"{TAX_MODE_ENV} must be one of {choices}") from None


def _free_orgs_per_user() -> int:
    raw = _env(FREE_ORGS_PER_USER_ENV)
    if not raw:
        return DEFAULT_FREE_ORGS_PER_USER
    if raw.isascii() and raw.isdecimal() and len(raw) <= _MAX_FREE_ORGS_DIGITS and int(raw) > 0:
        return int(raw)
    raise BillingConfigError(f"{FREE_ORGS_PER_USER_ENV} must be a positive whole number")


def _env(name: str) -> str:
    return env.text(name).strip()


def _base_url() -> str:
    return env.text("UNIFFY_BASE_URL", _DEFAULT_BASE_URL).rstrip("/")
