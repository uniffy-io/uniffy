"""The provisioning script finds the portal configuration the way the portal session does, and
gives a stored terms version without a Stripe price the price it sells at.
"""

from unittest.mock import AsyncMock, MagicMock

from uniffy.core.models.billing import BillingPlan
from uniffy.domains.billing.catalog import BILLING_CATALOG
from uniffy.domains.billing.stripe.portal import PORTAL_MARKER, PORTAL_MARKER_KEY
from uniffy.scripts.billing_catalog import ensure_portal, ensure_terms_price
from uniffy.tests.unit.billing.fakes import terms_version

TEAM = BILLING_CATALOG.plan(BillingPlan.TEAM)


def _stripe(configurations: list[dict]) -> MagicMock:
    stripe = MagicMock()
    stripe.list_portal_configurations = AsyncMock(return_value=configurations)
    stripe.get = AsyncMock(return_value={"data": []})
    stripe.post = AsyncMock(return_value={"id": "bpc_created"})
    return stripe


async def test_a_rerun_updates_the_marked_configuration() -> None:
    stripe = _stripe([
        {"id": "bpc_default", "metadata": {}},
        {"id": "bpc_marked", "metadata": {PORTAL_MARKER_KEY: PORTAL_MARKER}},
    ])

    assert await ensure_portal(stripe, None) == "bpc_marked"

    path, form = stripe.post.await_args.args
    assert path == "/v1/billing_portal/configurations/bpc_marked"
    assert form["metadata"] == {PORTAL_MARKER_KEY: PORTAL_MARKER}


async def test_a_first_run_creates_a_configuration_the_portal_session_finds() -> None:
    stripe = _stripe([])

    assert await ensure_portal(stripe, None) == "bpc_created"

    path, form = stripe.post.await_args.args
    assert path == "/v1/billing_portal/configurations"
    assert form["metadata"] == {PORTAL_MARKER_KEY: PORTAL_MARKER}
    assert form["features"]["subscription_update"] == {"enabled": False}


def _listed(unit_amount: int, tags: dict[str, str]) -> dict:
    return {
        "id": "price_listed",
        "unit_amount": unit_amount,
        "currency": "eur",
        "product": "uniffy_team",
        "recurring": {"interval": "month", "interval_count": 1, "usage_type": "licensed"},
        "metadata": tags,
    }


async def test_a_lookup_key_price_of_the_same_amount_is_kept_and_named_for_the_version() -> None:
    stripe = _stripe([])
    stripe.list_prices = AsyncMock(return_value=[_listed(700, {"uniffy_plan": "TEAM"})])
    stripe.create_price = AsyncMock()

    price_id = await ensure_terms_price(
        stripe, TEAM, terms_version(BillingPlan.TEAM, 1), "uniffy_team"
    )

    assert price_id == "price_listed"
    stripe.create_price.assert_not_awaited()
    path, form = stripe.post.await_args.args
    assert path == "/v1/prices/price_listed"
    assert form == {"metadata": {"uniffy_plan": "TEAM", "uniffy_terms_version": "1"}}


async def test_another_amount_creates_the_version_price_and_moves_the_lookup_key() -> None:
    stripe = _stripe([])
    stripe.list_prices = AsyncMock(return_value=[_listed(900, {})])
    stripe.create_price = AsyncMock(return_value={"id": "price_v1"})

    price_id = await ensure_terms_price(
        stripe, TEAM, terms_version(BillingPlan.TEAM, 1), "uniffy_team"
    )

    assert price_id == "price_v1"
    form = stripe.create_price.await_args.args[0]
    assert (form["unit_amount"], form["transfer_lookup_key"]) == (700, True)
    assert form["metadata"] == {"uniffy_plan": "TEAM", "uniffy_terms_version": "1"}
    stripe.post.assert_not_awaited()
