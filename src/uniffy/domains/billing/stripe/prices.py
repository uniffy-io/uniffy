"""The Stripe prices plans sell at: one per paid terms version, and one per custom price."""

from collections.abc import Mapping
from typing import Any
from uuid import UUID

from uniffy.domains.billing.catalog import BILLING_CATALOG, PlanSpec
from uniffy.domains.billing.stripe.client import StripeClient, StripeError, idempotency_key
from uniffy.domains.billing.stripe.form import form_digest
from uniffy.domains.billing.stripe.objects import text

PRODUCT_ID_PREFIX = "uniffy_"
# Every price billing creates names its plan, so a subscription still maps to the plan after the
# lookup key moved on or on a custom price that never had one.
PRICE_PLAN_METADATA_KEY = "uniffy_plan"
PRICE_TERMS_VERSION_METADATA_KEY = "uniffy_terms_version"
PRICE_ORGANIZATION_METADATA_KEY = "uniffy_organization_id"
LICENSED = "licensed"
_PRICE_ID_PREFIX = "price_"


def product_id(spec: PlanSpec) -> str:
    """Products carry a fixed id, so the script and the price jobs find them without searching."""
    return f"{PRODUCT_ID_PREFIX}{spec.id}"


def terms_price_form(spec: PlanSpec, version: int, unit_amount: int) -> dict[str, Any]:
    """The lookup key moves to the new price; subscriptions on the old one keep paying it."""
    return {
        **_recurring(spec, unit_amount),
        "lookup_key": spec.lookup_key,
        "transfer_lookup_key": True,
        "nickname": f"{spec.name} monthly, terms version {version}",
        "metadata": {
            PRICE_PLAN_METADATA_KEY: spec.plan.value,
            PRICE_TERMS_VERSION_METADATA_KEY: str(version),
        },
    }


def custom_price_form(spec: PlanSpec, organization_id: UUID, unit_amount: int) -> dict[str, Any]:
    """No lookup key: only the organization's own checkout and price moves ever name it."""
    return {
        **_recurring(spec, unit_amount),
        "nickname": f"{spec.name} monthly, custom",
        "metadata": {
            PRICE_PLAN_METADATA_KEY: spec.plan.value,
            PRICE_ORGANIZATION_METADATA_KEY: str(organization_id),
        },
    }


async def create_terms_price(
    stripe: StripeClient, spec: PlanSpec, version: int, unit_amount: int
) -> str:
    """Keyed on the version and the form, so a publish retried after its store failed, or the
    provisioning script for the same version, gets the same price back instead of a second one.
    """
    form = terms_price_form(spec, version, unit_amount)
    price = await stripe.create_price(
        form,
        idempotency_key=idempotency_key(
            "terms-price", spec.plan.value, str(version), form_digest(form)
        ),
    )
    return _price_id(price)


async def create_custom_price(
    stripe: StripeClient, spec: PlanSpec, organization_id: UUID, unit_amount: int, *, nonce: str
) -> str:
    """A fresh price per request: a subscription never moves back to a price id it left, so
    the key of a later price move never replays an earlier one.
    """
    price = await stripe.create_price(
        custom_price_form(spec, organization_id, unit_amount),
        idempotency_key=idempotency_key(
            "custom-price", str(organization_id), spec.plan.value, nonce
        ),
    )
    return _price_id(price)


def _recurring(spec: PlanSpec, unit_amount: int) -> dict[str, Any]:
    # The product carries the catalog tax code, so every price on it is taxed alike.
    return {
        "product": product_id(spec),
        "currency": BILLING_CATALOG.currency,
        "unit_amount": unit_amount,
        "recurring": {"interval": BILLING_CATALOG.interval, "usage_type": LICENSED},
    }


def _price_id(price: Mapping[str, Any]) -> str:
    price_id = text(price.get("id"))
    if price_id is None or not price_id.startswith(_PRICE_ID_PREFIX):
        raise StripeError(None, "invalid_response", None)
    return price_id
