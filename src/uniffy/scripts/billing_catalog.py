"""Bring Stripe's products, prices and portal in line with the current plan terms; safe to rerun."""

import asyncio
import sys
from collections.abc import Mapping
from typing import Any
from urllib.parse import quote

from dotenv import load_dotenv

from uniffy.domains.billing.catalog import BILLING_CATALOG, PlanSpec, PlanTerms
from uniffy.domains.billing.config import BillingConfig, BillingConfigError, load_billing_config
from uniffy.domains.billing.stripe import StripeClient, StripeError, form_digest, idempotency_key
from uniffy.domains.billing.stripe.objects import integer, metadata, ref_id, text
from uniffy.domains.billing.stripe.portal import PORTAL_MARKER, PORTAL_MARKER_KEY, find_marked_portal
from uniffy.domains.billing.stripe.prices import (
    LICENSED,
    PRICE_PLAN_METADATA_KEY,
    PRICE_TERMS_VERSION_METADATA_KEY,
    create_terms_price,
)
from uniffy.domains.billing.stripe.prices import product_id as plan_product_id
from uniffy.domains.billing.terms import (
    TermsVersion,
    ensure_plan_terms,
    load_terms_book,
    stage_terms_price_id,
)
from uniffy.infrastructure.database import close_db, init_db, open_session

# Card and billing details only: seats and plans change on the billing page, which knows the
# member count, so the portal never offers quantity or plan changes.
PORTAL_FEATURES: dict[str, Any] = {
    "payment_method_update": {"enabled": True},
    "invoice_history": {"enabled": True},
    "customer_update": {"enabled": True, "allowed_updates": ["email", "address", "name", "tax_id"]},
    "subscription_cancel": {
        "enabled": True,
        "mode": "at_period_end",
        "proration_behavior": "none",
    },
    "subscription_update": {"enabled": False},
}


async def ensure_product(stripe: StripeClient, spec: PlanSpec) -> str:
    product_id = plan_product_id(spec)
    form: dict[str, Any] = {
        "name": f"Uniffy {spec.name}",
        "tax_code": BILLING_CATALOG.tax_code,
        "metadata": {PRICE_PLAN_METADATA_KEY: spec.plan.value},
    }
    try:
        product = await stripe.get(f"/v1/products/{quote(product_id, safe='')}")
    except StripeError as exc:
        if not exc.not_found:
            raise
        await stripe.post(
            "/v1/products",
            {"id": product_id, **form},
            idempotency_key=idempotency_key("product", product_id, form_digest(form)),
        )
        return product_id
    current = (
        product.get("name"),
        ref_id(product.get("tax_code")),
        metadata(product).get(PRICE_PLAN_METADATA_KEY),
        product.get("active"),
    )
    if current != (form["name"], BILLING_CATALOG.tax_code, spec.plan.value, True):
        update = {**form, "active": True}
        await stripe.post(
            f"/v1/products/{quote(product_id, safe='')}",
            update,
            idempotency_key=idempotency_key("product-update", product_id, form_digest(update)),
        )
    return product_id


async def ensure_terms_price(
    stripe: StripeClient, spec: PlanSpec, version: TermsVersion, product_id: str
) -> str:
    """For a version stored without its price: the lookup key price when it sells the same
    amount, else a new price for the version that takes the lookup key over.
    """
    unit_amount = int(version.terms.unit_amount or 0)
    listed = await stripe.list_prices([str(spec.lookup_key)])
    current = listed[0] if listed else None
    if current is None or not _price_matches(current, version.terms, product_id):
        return await create_terms_price(stripe, spec, version.version, unit_amount)
    price_id = str(current["id"])
    tags = {
        PRICE_PLAN_METADATA_KEY: spec.plan.value,
        PRICE_TERMS_VERSION_METADATA_KEY: str(version.version),
    }
    if {key: metadata(current).get(key) for key in tags} != tags:
        await stripe.post(
            f"/v1/prices/{quote(price_id, safe='')}",
            {"metadata": tags},
            idempotency_key=idempotency_key("price-tag", price_id, form_digest(tags)),
        )
    return price_id


async def ensure_portal(stripe: StripeClient, configured_id: str | None) -> str:
    form: dict[str, Any] = {
        "features": PORTAL_FEATURES,
        "metadata": {PORTAL_MARKER_KEY: PORTAL_MARKER},
    }
    existing_id = configured_id or await find_marked_portal(stripe)
    if existing_id is not None:
        await stripe.post(
            f"/v1/billing_portal/configurations/{quote(existing_id, safe='')}",
            form,
            idempotency_key=idempotency_key("portal-update", existing_id, form_digest(form)),
        )
        return existing_id
    created = await stripe.post(
        "/v1/billing_portal/configurations",
        form,
        idempotency_key=idempotency_key("portal", form_digest(form)),
    )
    return str(created["id"])


async def provision(config: BillingConfig) -> list[str]:
    """Stores version 1 of every plan from the catalog when none is stored, then gives each
    paid plan's current version its Stripe price if it has none yet.
    """
    lines: list[str] = []
    await ensure_plan_terms()
    async with open_session() as session:
        book = await load_terms_book(session)
    async with StripeClient(config.api_key) as stripe:
        for spec in BILLING_CATALOG.paid:
            current = book.current_terms(spec.plan)
            product_id = await ensure_product(stripe, spec)
            price_id = current.stripe_price_id
            recorded = False
            if price_id is None:
                price_id = await ensure_terms_price(stripe, spec, current, product_id)
                recorded = await _record_price(current, price_id)
            lines.append(
                f"{spec.id} product={product_id} price={price_id} terms_version={current.version}"
                f"{' recorded' if recorded else ''}"
            )
        portal_id = await ensure_portal(stripe, config.portal_configuration_id)
        lines.append(f"portal_configuration={portal_id}")
    return lines


async def _record_price(version: TermsVersion, price_id: str) -> bool:
    async with open_session() as session:
        recorded = await stage_terms_price_id(
            session,
            version.plan,
            price_id=price_id,
            unit_amount=int(version.terms.unit_amount or 0),
        )
        await session.commit()
    return recorded


def _price_matches(price: Mapping[str, Any], terms: PlanTerms, product_id: str) -> bool:
    recurring = price.get("recurring")
    return (
        isinstance(recurring, Mapping)
        and integer(price.get("unit_amount")) == terms.unit_amount
        and text(price.get("currency")) == BILLING_CATALOG.currency
        and ref_id(price.get("product")) == product_id
        and recurring.get("interval") == BILLING_CATALOG.interval
        and recurring.get("interval_count") == 1
        and recurring.get("usage_type") == LICENSED
    )


async def _run(config: BillingConfig) -> list[str]:
    await init_db()
    try:
        return await provision(config)
    finally:
        await close_db()


def main() -> int:
    load_dotenv()
    try:
        config = load_billing_config()
    except BillingConfigError as exc:
        print(exc, file=sys.stderr)
        return 2
    if config is None:
        print(
            "Billing is off: set UNIFFY_STRIPE_API_KEY and UNIFFY_STRIPE_WEBHOOK_SECRET.",
            file=sys.stderr,
        )
        return 2
    try:
        lines = asyncio.run(_run(config))
    except StripeError as exc:
        print(f"Stripe refused the request: {exc} param={exc.param or '-'}", file=sys.stderr)
        return 1
    for line in lines:
        print(line)
    return 0


if __name__ == "__main__":
    sys.exit(main())
