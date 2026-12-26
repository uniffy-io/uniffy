"""Stripe calls go out form encoded with a pinned version, and fail typed without Stripe's text."""

from collections.abc import Callable
from typing import Any
from urllib.parse import parse_qs

import pytest
from pyqwest.testing import ASGITransport

from uniffy.core.json_codec import dumps_bytes
from uniffy.domains.billing.stripe import (
    STRIPE_API_VERSION,
    StripeClient,
    StripeError,
    flatten_form,
    form_digest,
    idempotency_key,
)
from uniffy.domains.billing.stripe import client as client_module
from uniffy.domains.billing.stripe.portal import find_marked_portal
from uniffy.tests.billing_settings import TEST_API_KEY

STRIPE_MESSAGE = "No such customer: 'cus_secret'; contact owner@example.com"


def _stripe(seen: list[dict[str, Any]], *, status: int = 200, body: Any = None):
    payload = dumps_bytes({"id": "obj_1", "object": "test"} if body is None else body)

    async def app(scope, receive, send):
        message = await receive()
        seen.append({
            "method": scope["method"],
            "path": scope["path"],
            "raw_path": (scope.get("raw_path") or b"").decode(),
            "query": parse_qs(scope["query_string"].decode()),
            "headers": {key.decode(): value.decode() for key, value in scope["headers"]},
            "form": parse_qs(message.get("body", b"").decode()),
        })
        await send({
            "type": "http.response.start",
            "status": status,
            "headers": [(b"content-type", b"application/json")],
        })
        await send({"type": "http.response.body", "body": payload})

    return app


@pytest.fixture
def fake_stripe(monkeypatch: pytest.MonkeyPatch) -> Callable[..., list[dict[str, Any]]]:
    def install(**answer: Any) -> list[dict[str, Any]]:
        seen: list[dict[str, Any]] = []
        app = _stripe(seen, **answer)
        monkeypatch.setattr(client_module, "TRANSPORT_FACTORY", lambda: ASGITransport(app))
        return seen

    return install


class TestFlattenForm:
    def test_nesting_is_spelled_with_brackets(self) -> None:
        form = flatten_form({
            "mode": "subscription",
            "metadata": {"organization_id": "org", "seats": 3},
            "line_items": [{"price": "price_1", "adjustable_quantity": {"enabled": False}}],
        })

        assert form == {
            "mode": "subscription",
            "metadata[organization_id]": "org",
            "metadata[seats]": "3",
            "line_items[0][price]": "price_1",
            "line_items[0][adjustable_quantity][enabled]": "false",
        }

    def test_none_is_dropped_and_an_empty_string_unsets(self) -> None:
        assert flatten_form({"customer": None, "cancel_at": ""}) == {"cancel_at": ""}

    def test_an_unencodable_value_is_refused(self) -> None:
        with pytest.raises(TypeError):
            flatten_form({"amount": 1.5})


class TestIdempotencyKey:
    def test_joins_natural_ids(self) -> None:
        assert idempotency_key("checkout", "org", "job") == "uniffy:checkout:org:job"

    def test_a_long_key_is_hashed_within_stripes_limit(self) -> None:
        key = idempotency_key("checkout", "x" * 400)

        assert len(key) <= 255
        assert key.startswith("uniffy:sha256:")
        assert key == idempotency_key("checkout", "x" * 400)


class TestWireFormat:
    async def test_a_write_is_form_encoded_and_idempotent(self, fake_stripe) -> None:
        seen = fake_stripe()

        async with StripeClient(TEST_API_KEY) as stripe:
            await stripe.update_subscription(
                "sub_1",
                {
                    "items": [{"id": "si_1", "quantity": 4}],
                    "proration_behavior": "create_prorations",
                },
                idempotency_key="uniffy:subscription:sub_1:change:job",
            )

        request = seen[0]
        assert request["method"] == "POST"
        assert request["path"] == "/v1/subscriptions/sub_1"
        assert request["headers"]["authorization"] == f"Bearer {TEST_API_KEY}"
        assert request["headers"]["stripe-version"] == STRIPE_API_VERSION
        assert request["headers"]["idempotency-key"] == "uniffy:subscription:sub_1:change:job"
        assert request["headers"]["content-type"] == "application/x-www-form-urlencoded"
        assert request["form"] == {
            "items[0][id]": ["si_1"],
            "items[0][quantity]": ["4"],
            "proration_behavior": ["create_prorations"],
        }

    async def test_a_read_carries_no_idempotency_key(self, fake_stripe) -> None:
        seen = fake_stripe(body={"data": [{"id": "price_1"}, "junk"]})

        async with StripeClient(TEST_API_KEY) as stripe:
            prices = await stripe.list_prices(["uniffy_team_monthly", "uniffy_business_monthly"])

        assert prices == [{"id": "price_1"}]
        request = seen[0]
        assert request["method"] == "GET"
        assert "idempotency-key" not in request["headers"]
        assert request["headers"]["stripe-version"] == STRIPE_API_VERSION
        assert request["query"]["lookup_keys[0]"] == ["uniffy_team_monthly"]
        assert request["query"]["lookup_keys[1]"] == ["uniffy_business_monthly"]
        assert request["query"]["active"] == ["true"]

    @pytest.mark.parametrize(
        ("status", "body", "found"),
        [
            (200, {"id": "cus_1", "email": "owner@example.com"}, True),
            (200, {"id": "cus_1", "deleted": True}, False),
            (404, {"error": {"type": "invalid_request_error", "code": "resource_missing"}}, False),
        ],
        ids=["live", "deleted", "missing"],
    )
    async def test_a_customer_stripe_no_longer_has_reads_as_none(
        self, fake_stripe, status: int, body: dict[str, Any], found: bool
    ) -> None:
        fake_stripe(status=status, body=body)

        async with StripeClient(TEST_API_KEY) as stripe:
            customer = await stripe.retrieve_customer("cus_1")

        assert (customer is not None) is found

    async def test_a_refused_read_is_not_taken_for_a_missing_customer(self, fake_stripe) -> None:
        fake_stripe(status=403, body={"error": {"type": "invalid_request_error"}})

        async with StripeClient(TEST_API_KEY) as stripe:
            with pytest.raises(StripeError):
                await stripe.retrieve_customer("cus_1")

    async def test_invoices_are_looked_up_for_the_customer_alone(self, fake_stripe) -> None:
        seen = fake_stripe(body={"data": [{"id": "in_1"}]})

        async with StripeClient(TEST_API_KEY) as stripe:
            assert await stripe.has_invoices("cus_1") is True

        assert seen[0]["path"] == "/v1/invoices"
        assert seen[0]["query"] == {"customer": ["cus_1"], "limit": ["1"]}

    async def test_a_customer_is_deleted_by_its_id(self, fake_stripe) -> None:
        seen = fake_stripe(body={"id": "cus_1", "deleted": True})

        async with StripeClient(TEST_API_KEY) as stripe:
            await stripe.delete_customer("cus_1")

        assert (seen[0]["method"], seen[0]["path"]) == ("DELETE", "/v1/customers/cus_1")

    async def test_an_object_id_cannot_escape_its_path(self, fake_stripe) -> None:
        seen = fake_stripe()

        async with StripeClient(TEST_API_KEY) as stripe:
            await stripe.retrieve_checkout_session("cs_1/../../v1/customers")

        assert seen[0]["raw_path"] == "/v1/checkout/sessions/cs_1%2F..%2F..%2Fv1%2Fcustomers"

    def test_the_key_stays_out_of_the_repr(self) -> None:
        assert TEST_API_KEY not in repr(StripeClient(TEST_API_KEY))


class TestErrors:
    async def test_a_refusal_keeps_type_and_code_but_never_the_message(self, fake_stripe) -> None:
        fake_stripe(
            status=404,
            body={
                "error": {
                    "type": "invalid_request_error",
                    "code": "resource_missing",
                    "param": "customer",
                    "message": STRIPE_MESSAGE,
                }
            },
        )

        async with StripeClient(TEST_API_KEY) as stripe:
            with pytest.raises(StripeError) as failure:
                await stripe.retrieve_subscription("sub_gone")

        error = failure.value
        assert (error.status, error.error_type, error.code, error.param) == (
            404,
            "invalid_request_error",
            "resource_missing",
            "customer",
        )
        assert error.not_found is True
        assert error.transient is False
        assert error.short_code == "stripe_404_resource_missing"
        assert STRIPE_MESSAGE not in str(error)
        assert "cus_secret" not in str(error)
        assert TEST_API_KEY not in str(error)

    @pytest.mark.parametrize(
        ("status", "transient"), [(None, True), (409, True), (429, True), (500, True), (400, False)]
    )
    def test_outages_and_rate_limits_are_transient(
        self, status: int | None, transient: bool
    ) -> None:
        assert StripeError(status, None, None).transient is transient

    def test_the_short_code_fits_the_event_column(self) -> None:
        assert len(StripeError(500, "api_error", "x" * 80).short_code) == 40

    async def test_an_unreachable_stripe_is_a_transient_error(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        async def refuse(scope, receive, send):
            raise ConnectionError("refused")

        monkeypatch.setattr(client_module, "TRANSPORT_FACTORY", lambda: ASGITransport(refuse))

        async with StripeClient(TEST_API_KEY) as stripe:
            with pytest.raises(StripeError) as failure:
                await stripe.retrieve_invoice("in_1")

        assert failure.value.status is None
        assert failure.value.transient is True

    async def test_a_success_without_a_json_object_is_transient(self, fake_stripe) -> None:
        fake_stripe(body=["not", "an", "object"])

        async with StripeClient(TEST_API_KEY) as stripe:
            with pytest.raises(StripeError) as failure:
                await stripe.retrieve_invoice("in_1")

        assert failure.value.transient is True


class TestRefusedPayment:
    @pytest.mark.parametrize(
        ("status", "error_type", "refused"),
        [
            (402, "card_error", True),
            (402, None, True),
            (400, "card_error", True),
            (400, "invalid_request_error", False),
            (503, "api_error", False),
        ],
    )
    def test_a_refused_charge_reads_as_a_failed_payment(
        self, status: int, error_type: str | None, refused: bool
    ) -> None:
        assert StripeError(status, error_type, "card_declined").payment_failed is refused


class TestFormDigest:
    def test_the_same_body_gives_the_same_digest_in_any_key_order(self) -> None:
        first = form_digest({"name": "Acme", "metadata": {"organization_id": "org", "a": "1"}})
        second = form_digest({"metadata": {"a": "1", "organization_id": "org"}, "name": "Acme"})

        assert first == second
        assert len(first) == 16

    def test_a_changed_value_changes_it(self) -> None:
        assert form_digest({"name": "Acme"}) != form_digest({"name": "Acme Labs"})


class TestMarkedPortal:
    async def test_the_marked_configuration_is_found(self, fake_stripe) -> None:
        seen = fake_stripe(
            body={
                "data": [
                    {"id": "bpc_default", "metadata": {}},
                    {"id": "bpc_uniffy", "metadata": {"uniffy_config": "billing_portal"}},
                ]
            }
        )

        async with StripeClient(TEST_API_KEY) as stripe:
            assert await find_marked_portal(stripe) == "bpc_uniffy"

        assert seen[0]["path"] == "/v1/billing_portal/configurations"
        assert seen[0]["query"]["active"] == ["true"]

    async def test_no_marked_configuration_finds_none(self, fake_stripe) -> None:
        fake_stripe(body={"data": [{"id": "bpc_default", "is_default": True, "metadata": {}}]})

        async with StripeClient(TEST_API_KEY) as stripe:
            assert await find_marked_portal(stripe) is None
