"""An invoice's billed line past the ones Stripe embeds is read, within a budget per listing."""

from collections.abc import Callable
from itertools import count
from typing import Any
from urllib.parse import parse_qs

import pytest
from pyqwest.testing import ASGITransport

from uniffy.core.json_codec import dumps_bytes
from uniffy.domains.billing.stripe import StripeClient
from uniffy.domains.billing.stripe import client as client_module
from uniffy.domains.billing.stripe.client import LINE_PAGE_BUDGET
from uniffy.domains.billing.stripe.objects import billed_line_not_embedded, invoice_service_period
from uniffy.tests.billing_settings import TEST_API_KEY

CREATED = 1_800_000_000
DAY = 86_400
BILLED_SPAN = (CREATED, CREATED + 30 * DAY)

Answer = tuple[int, dict[str, Any]]
LinesPage = Callable[[str, str | None], Answer]
Seen = list[tuple[str, dict[str, list[str]]]]


def _line(line_id: str, start: int, end: int, *, proration: bool) -> dict[str, Any]:
    return {
        "id": line_id,
        "amount": -100 if proration else 3500,
        "period": {"start": start, "end": end},
        "parent": {
            "type": "subscription_item_details",
            "subscription_item_details": {"proration": proration},
        },
    }


def _proration(number: int) -> dict[str, Any]:
    return _line(f"il_p{number}", CREATED - number * DAY, CREATED, proration=True)


BILLED = _line("il_billed", *BILLED_SPAN, proration=False)
# Ten seat decreases in one period: each leaves a credit line on the renewal, and Stripe lists
# them before the line the renewal bills.
EMBEDDED = [_proration(number) for number in range(1, 11)]


def _invoice(invoice_id: str, lines: list[dict[str, Any]], *, has_more: bool) -> dict[str, Any]:
    return {
        "id": invoice_id,
        "currency": "eur",
        "created": CREATED,
        "period_start": CREATED - 30 * DAY,
        "period_end": CREATED,
        "lines": {"object": "list", "data": lines, "has_more": has_more},
    }


def _page(lines: list[dict[str, Any]], *, has_more: bool) -> Answer:
    return 200, {"object": "list", "data": lines, "has_more": has_more}


def _no_lines(invoice_id: str, after: str | None) -> Answer:
    return 404, {"error": {"type": "invalid_request_error", "code": "resource_missing"}}


@pytest.fixture
def stripe_invoices(
    monkeypatch: pytest.MonkeyPatch,
) -> Callable[[list[dict[str, Any]], LinesPage], Seen]:
    def install(invoices: list[dict[str, Any]], lines_page: LinesPage) -> Seen:
        seen: Seen = []

        async def app(scope, receive, send):
            await receive()
            path = scope["path"]
            query = parse_qs(scope["query_string"].decode())
            seen.append((path, query))
            if path == "/v1/invoices":
                status, body = _page(invoices, has_more=False)
            else:
                invoice_id = path.removeprefix("/v1/invoices/").removesuffix("/lines")
                status, body = lines_page(invoice_id, query.get("starting_after", [None])[0])
            await send({
                "type": "http.response.start",
                "status": status,
                "headers": [(b"content-type", b"application/json")],
            })
            await send({"type": "http.response.body", "body": dumps_bytes(body)})

        monkeypatch.setattr(client_module, "TRANSPORT_FACTORY", lambda: ASGITransport(app))
        return seen

    return install


async def _list(*, limit: int = 24) -> list[dict[str, Any]]:
    async with StripeClient(TEST_API_KEY) as stripe:
        return await stripe.list_invoices("cus_1", limit=limit)


def _line_reads(seen: Seen) -> list[str]:
    return [path for path, _ in seen if path.endswith("/lines")]


class TestBilledLineNotEmbedded:
    @pytest.mark.parametrize(
        ("lines", "has_more", "cut_off"),
        [
            (EMBEDDED, True, True),
            ([], True, True),
            ([*EMBEDDED[:9], BILLED], True, False),
            (EMBEDDED, False, False),
        ],
    )
    def test_only_a_cut_list_of_prorations_hides_it(
        self, lines: list[dict[str, Any]], has_more: bool, cut_off: bool
    ) -> None:
        assert billed_line_not_embedded(_invoice("in_1", lines, has_more=has_more)) is cut_off

    def test_an_invoice_without_lines_has_nothing_to_read(self) -> None:
        assert billed_line_not_embedded({"id": "in_1"}) is False


class TestListInvoices:
    async def test_a_billed_line_past_the_embedded_ones_sets_the_period(
        self, stripe_invoices
    ) -> None:
        cut = _invoice("in_cut", EMBEDDED, has_more=True)
        pages = {
            None: _page([_proration(number) for number in range(1, 13)], has_more=True),
            "il_p12": _page([BILLED], has_more=False),
        }
        seen = stripe_invoices([cut], lambda invoice_id, after: pages[after])

        [invoice] = await _list()

        # The embedded lines alone give the span of the credits, not the month billed.
        assert invoice_service_period(cut) == (CREATED - 10 * DAY, CREATED)
        assert invoice_service_period(invoice) == BILLED_SPAN
        assert invoice["lines"]["has_more"] is False
        assert [(path, query.get("starting_after")) for path, query in seen[1:]] == [
            ("/v1/invoices/in_cut/lines", None),
            ("/v1/invoices/in_cut/lines", ["il_p12"]),
        ]
        assert seen[1][1]["limit"] == ["100"]

    async def test_an_invoice_showing_its_billed_line_costs_no_call(self, stripe_invoices) -> None:
        whole = _invoice("in_whole", EMBEDDED[:3], has_more=False)
        shown = _invoice("in_shown", [*EMBEDDED[:9], BILLED], has_more=True)
        seen = stripe_invoices([whole, shown], _no_lines)

        assert await _list() == [whole, shown]
        assert _line_reads(seen) == []

    async def test_a_listing_reads_at_most_its_budget(self, stripe_invoices) -> None:
        invoices = [
            _invoice(f"in_{number}", EMBEDDED, has_more=True)
            for number in range(LINE_PAGE_BUDGET + 2)
        ]
        seen = stripe_invoices(
            invoices, lambda invoice_id, after: _page([*EMBEDDED, BILLED], has_more=False)
        )

        listed = await _list()

        assert _line_reads(seen) == [
            f"/v1/invoices/in_{number}/lines" for number in range(LINE_PAGE_BUDGET)
        ]
        assert [invoice_service_period(invoice) == BILLED_SPAN for invoice in listed] == [
            *([True] * LINE_PAGE_BUDGET),
            False,
            False,
        ]
        assert listed[LINE_PAGE_BUDGET:] == invoices[LINE_PAGE_BUDGET:]

    async def test_the_budget_also_stops_one_long_invoice(self, stripe_invoices) -> None:
        numbers = count(11)

        def endless(invoice_id: str, after: str | None) -> Answer:
            if after is None:
                return _page(EMBEDDED, has_more=True)
            return _page([_proration(next(numbers))], has_more=True)

        seen = stripe_invoices([_invoice("in_long", EMBEDDED, has_more=True)], endless)

        [invoice] = await _list()

        assert len(_line_reads(seen)) == LINE_PAGE_BUDGET
        assert invoice["lines"]["data"][: len(EMBEDDED)] == EMBEDDED
        assert len(invoice["lines"]["data"]) == len(EMBEDDED) + LINE_PAGE_BUDGET - 1
        assert invoice["lines"]["has_more"] is True

    async def test_a_failed_line_read_keeps_the_listing(self, stripe_invoices) -> None:
        invoices = [
            _invoice("in_a", EMBEDDED, has_more=True),
            _invoice("in_b", EMBEDDED, has_more=True),
        ]
        seen = stripe_invoices(invoices, lambda *_: (500, {"error": {"type": "api_error"}}))

        assert await _list() == invoices
        # An outage answers every call alike, so the rest are not tried.
        assert _line_reads(seen) == ["/v1/invoices/in_a/lines"]
