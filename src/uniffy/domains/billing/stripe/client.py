"""Stripe REST on the egress fleet: a pinned API version, typed errors and idempotent writes."""

import hashlib
from collections.abc import Callable, Mapping, Sequence
from types import TracebackType
from typing import Any, Self
from urllib.parse import quote

from loguru import logger

from uniffy.domains.billing.stripe.form import flatten_form
from uniffy.domains.billing.stripe.objects import billed_line_not_embedded, text
from uniffy.infrastructure.outbound import ApiClient, ApiError, ApiResponse

logger = logger.bind(component="billing.stripe.client")

STRIPE_API_BASE = "https://api.stripe.com"
# Every request names its version, so response shapes never follow the dashboard default.
STRIPE_API_VERSION = "2026-11-18.endive"
STRIPE_PROVIDER = "stripe"

_IDEMPOTENCY_PREFIX = "uniffy"
_MAX_IDEMPOTENCY_KEY = 255
_MAX_LIST_LIMIT = 100
# Each page of lines past the ones an invoice embeds is one more call inside a listing the
# billing page waits on, so a listing reads at most this many.
LINE_PAGE_BUDGET = 8
_CARD_ERROR = "card_error"

# Tests swap in an in-memory transport; production leaves it None for the real network.
TRANSPORT_FACTORY: Callable[[], Any] | None = None


class StripeError(Exception):
    """A failed Stripe call. Carries Stripe's error type and code, never its message,
    which can echo request values back.
    """

    def __init__(
        self,
        status: int | None,
        error_type: str | None,
        code: str | None,
        *,
        param: str | None = None,
    ) -> None:
        self.status = status
        self.error_type = error_type
        self.code = code
        # The request field Stripe objected to, a name and never a value.
        self.param = param
        super().__init__(f"stripe {status or '-'} {error_type or '-'} {code or '-'}")

    @property
    def transient(self) -> bool:
        """No answer, a rate limit, a concurrent idempotent request, or a Stripe fault."""
        return self.status is None or self.status in (409, 429) or self.status >= 500  # noqa: PLR2004 - HTTP status

    @property
    def not_found(self) -> bool:
        return self.status == 404  # noqa: PLR2004 - HTTP status

    @property
    def payment_failed(self) -> bool:
        """A charge Stripe tried and the card refused, or one that needs the customer present."""
        return self.status == 402 or self.error_type == _CARD_ERROR  # noqa: PLR2004 - HTTP status

    @property
    def short_code(self) -> str:
        """Fits a 40 character error column."""
        if self.status is None:
            return f"stripe_{self.code or self.error_type or 'unreachable'}"[:40]
        return f"stripe_{self.status}_{self.code or self.error_type or 'error'}"[:40]


def idempotency_key(*parts: str) -> str:
    """Stripe replays the first answer for a repeated key within 24 hours."""
    key = ":".join((_IDEMPOTENCY_PREFIX, *parts))
    if len(key) <= _MAX_IDEMPOTENCY_KEY:
        return key
    return f"{_IDEMPOTENCY_PREFIX}:sha256:{hashlib.sha256(key.encode()).hexdigest()}"


def _path(collection: str, object_id: str, suffix: str = "") -> str:
    return f"{collection}/{quote(object_id, safe='')}{suffix}"


def _error(response: ApiResponse) -> StripeError:
    body = response.json()
    detail = body.get("error") if isinstance(body, dict) else None
    if not isinstance(detail, dict):
        return StripeError(response.status, None, None)

    def text(name: str) -> str | None:
        value = detail.get(name)
        return value[:80] if isinstance(value, str) else None

    return StripeError(response.status, text("type"), text("code"), param=text("param"))


class StripeClient:
    """One client per job; the secret key lives only in the Authorization header."""

    def __init__(self, api_key: str) -> None:
        self._api_key = api_key
        self._api = ApiClient(STRIPE_PROVIDER, STRIPE_API_BASE, transport_factory=TRANSPORT_FACTORY)

    def __repr__(self) -> str:
        return "StripeClient()"

    async def __aenter__(self) -> Self:
        return self

    async def __aexit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        traceback: TracebackType | None,
    ) -> None:
        await self.aclose()

    async def aclose(self) -> None:
        await self._api.aclose()

    async def get(self, path: str, params: Mapping[str, Any] | None = None) -> dict[str, Any]:
        return await self._call("GET", path, params=params)

    async def post(
        self, path: str, form: Mapping[str, Any], *, idempotency_key: str
    ) -> dict[str, Any]:
        return await self._call("POST", path, form=form, idempotency_key=idempotency_key)

    async def delete(self, path: str) -> dict[str, Any]:
        return await self._call("DELETE", path)

    async def create_customer(
        self, form: Mapping[str, Any], *, idempotency_key: str
    ) -> dict[str, Any]:
        return await self.post("/v1/customers", form, idempotency_key=idempotency_key)

    async def retrieve_customer(self, customer_id: str) -> dict[str, Any] | None:
        """None for one Stripe no longer has, which it reports as missing or as deleted."""
        try:
            customer = await self.get(_path("/v1/customers", customer_id))
        except StripeError as exc:
            if exc.not_found:
                return None
            raise
        return None if customer.get("deleted") is True else customer

    async def delete_customer(self, customer_id: str) -> dict[str, Any]:
        return await self.delete(_path("/v1/customers", customer_id))

    async def update_customer(
        self, customer_id: str, form: Mapping[str, Any], *, idempotency_key: str
    ) -> dict[str, Any]:
        return await self.post(
            _path("/v1/customers", customer_id), form, idempotency_key=idempotency_key
        )

    async def create_checkout_session(
        self, form: Mapping[str, Any], *, idempotency_key: str
    ) -> dict[str, Any]:
        return await self.post("/v1/checkout/sessions", form, idempotency_key=idempotency_key)

    async def retrieve_checkout_session(self, session_id: str) -> dict[str, Any]:
        return await self.get(_path("/v1/checkout/sessions", session_id))

    async def expire_checkout_session(
        self, session_id: str, *, idempotency_key: str
    ) -> dict[str, Any]:
        return await self.post(
            _path("/v1/checkout/sessions", session_id, "/expire"),
            {},
            idempotency_key=idempotency_key,
        )

    async def create_portal_session(
        self, form: Mapping[str, Any], *, idempotency_key: str
    ) -> dict[str, Any]:
        return await self.post("/v1/billing_portal/sessions", form, idempotency_key=idempotency_key)

    async def list_portal_configurations(self) -> list[dict[str, Any]]:
        body = await self.get(
            "/v1/billing_portal/configurations", {"active": True, "limit": _MAX_LIST_LIMIT}
        )
        return _rows(body)

    async def retrieve_subscription(self, subscription_id: str) -> dict[str, Any]:
        # Items carry their price inline, lookup key included, so nothing needs expanding.
        return await self.get(_path("/v1/subscriptions", subscription_id))

    async def update_subscription(
        self, subscription_id: str, form: Mapping[str, Any], *, idempotency_key: str
    ) -> dict[str, Any]:
        return await self.post(
            _path("/v1/subscriptions", subscription_id), form, idempotency_key=idempotency_key
        )

    async def cancel_subscription(self, subscription_id: str) -> dict[str, Any]:
        """Ends the subscription now, without a final invoice or proration."""
        return await self.delete(_path("/v1/subscriptions", subscription_id))

    async def list_prices(self, lookup_keys: Sequence[str]) -> list[dict[str, Any]]:
        if not lookup_keys:
            return []
        body = await self.get(
            "/v1/prices",
            {"lookup_keys": list(lookup_keys), "active": True, "limit": _MAX_LIST_LIMIT},
        )
        return _rows(body)

    async def create_price(self, form: Mapping[str, Any], *, idempotency_key: str) -> dict[str, Any]:
        return await self.post("/v1/prices", form, idempotency_key=idempotency_key)

    async def create_invoice_preview(
        self, form: Mapping[str, Any], *, idempotency_key: str
    ) -> dict[str, Any]:
        return await self.post("/v1/invoices/create_preview", form, idempotency_key=idempotency_key)

    async def retrieve_invoice(
        self, invoice_id: str, *, expand: Sequence[str] = ()
    ) -> dict[str, Any]:
        params = {"expand": list(expand)} if expand else None
        return await self.get(_path("/v1/invoices", invoice_id), params)

    async def void_invoice(self, invoice_id: str, *, idempotency_key: str) -> dict[str, Any]:
        """Voiding the invoice of an unpaid subscription change drops the change as well."""
        return await self.post(
            _path("/v1/invoices", invoice_id, "/void"), {}, idempotency_key=idempotency_key
        )

    async def list_invoices(self, customer_id: str, *, limit: int) -> list[dict[str, Any]]:
        """An invoice whose billed line did not fit in its embedded lines has the rest read, so
        the period it bills for is known; past the budget it keeps what was embedded.
        """
        body = await self.get(
            "/v1/invoices",
            {"customer": customer_id, "limit": max(1, min(limit, _MAX_LIST_LIMIT))},
        )
        invoices = _rows(body)
        budget = LINE_PAGE_BUDGET
        for index, invoice in enumerate(invoices):
            if budget == 0:
                break
            if not billed_line_not_embedded(invoice):
                continue
            try:
                completed, spent = await self._with_all_lines(invoice, budget)
            except StripeError as exc:
                # The listing still answers; this invoice and the rest show their embedded span.
                logger.warning(
                    "Invoice lines unread", invoice_id=text(invoice.get("id")), code=exc.short_code
                )
                break
            invoices[index] = completed
            budget -= spent
        return invoices

    async def has_invoices(self, customer_id: str) -> bool:
        """Any status counts, a draft included."""
        body = await self.get("/v1/invoices", {"customer": customer_id, "limit": 1})
        return bool(_rows(body))

    async def list_invoice_lines(
        self, invoice_id: str, *, starting_after: str | None = None
    ) -> dict[str, Any]:
        return await self.get(
            _path("/v1/invoices", invoice_id, "/lines"),
            {"limit": _MAX_LIST_LIMIT, "starting_after": starting_after},
        )

    async def _with_all_lines(
        self, invoice: dict[str, Any], budget: int
    ) -> tuple[dict[str, Any], int]:
        """Reads from the first line rather than after the embedded ones, so the result holds
        them even when the budget stops it early.
        """
        invoice_id = text(invoice.get("id"))
        if invoice_id is None:
            return invoice, 0
        lines: list[dict[str, Any]] = []
        after: str | None = None
        spent = 0
        has_more = True
        while has_more and spent < budget:
            page = await self.list_invoice_lines(invoice_id, starting_after=after)
            spent += 1
            rows = _rows(page)
            lines.extend(rows)
            has_more = page.get("has_more") is True
            after = text(rows[-1].get("id")) if rows else None
            if after is None:
                break
        return {**invoice, "lines": {"data": lines, "has_more": has_more}}, spent

    async def _call(
        self,
        method: str,
        path: str,
        *,
        params: Mapping[str, Any] | None = None,
        form: Mapping[str, Any] | None = None,
        idempotency_key: str | None = None,
    ) -> dict[str, Any]:
        headers = {
            "authorization": f"Bearer {self._api_key}",
            "stripe-version": STRIPE_API_VERSION,
        }
        if idempotency_key is not None:
            headers["idempotency-key"] = idempotency_key
        try:
            response = await self._api.request(
                method,
                path,
                params=flatten_form(params) if params else None,
                form=flatten_form(form) if form is not None else None,
                headers=headers,
            )
        except ApiError as exc:
            raise StripeError(None, "connection", exc.reason) from None
        if not response.ok:
            raise _error(response)
        body = response.json()
        if not isinstance(body, dict):
            # Retried like an outage: a 2xx without a JSON object is Stripe's fault, not ours.
            raise StripeError(None, "invalid_response", None)
        return body


def _rows(body: Mapping[str, Any]) -> list[dict[str, Any]]:
    data = body.get("data")
    if not isinstance(data, list):
        raise StripeError(None, "invalid_response", None)
    return [row for row in data if isinstance(row, dict)]
