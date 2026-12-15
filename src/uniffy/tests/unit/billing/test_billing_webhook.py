"""The Stripe webhook exists only with billing on, stores a verified event once, then queues it."""

import hashlib
import hmac
import time
from collections.abc import AsyncGenerator, Callable, Iterator
from contextlib import asynccontextmanager
from dataclasses import dataclass
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

from uniffy.core.jobs import JobEnqueueOutcome, JobEnqueueResult
from uniffy.core.json_codec import dumps_bytes
from uniffy.core.realtime.buffer import UpdateBuffer
from uniffy.core.realtime.ydoc_manager import YDocManager
from uniffy.core.search import SearchIndexer, WorkspaceSearch
from uniffy.core.search.engine import SearchEngine
from uniffy.core.storage import ObjectStorage
from uniffy.core.types import generate_id
from uniffy.domains.billing.config import API_KEY_ENV, WEBHOOK_SECRET_ENV, reset_billing_config
from uniffy.domains.billing.jobs.contracts import APPLY_EVENT, apply_event_job_id
from uniffy.domains.billing.routes import (
    MAX_BODY_BYTES,
    create_billing_router,
    receive_stripe_event,
)
from uniffy.factory import _create_api_dispatcher
from uniffy.transport.routing import ConnectRPCDispatcher
from uniffy.tests.billing_settings import TEST_WEBHOOK_SECRET

_MODULE = "uniffy.domains.billing.routes"
WEBHOOK = "/billing/stripe/webhook"
CUSTOMER_EMAIL = "owner@customer.example"


def _event(event_type: str = "customer.subscription.updated", **fields: Any) -> bytes:
    payload = {
        "id": "evt_1",
        "type": event_type,
        "data": {"object": {"id": "sub_1", "customer_email": CUSTOMER_EMAIL}},
    }
    payload.update(fields)
    return dumps_bytes(payload)


def _signed(body: bytes, secret: str = TEST_WEBHOOK_SECRET) -> dict[str, str]:
    timestamp = int(time.time())
    digest = hmac.new(secret.encode(), f"{timestamp}.".encode() + body, hashlib.sha256)
    return {"stripe-signature": f"t={timestamp},v1={digest.hexdigest()}"}


@dataclass
class Webhook:
    client: TestClient
    session: MagicMock
    opened: MagicMock
    enqueue: AsyncMock

    def post(self, body: bytes, headers: dict[str, str] | None = None) -> int:
        return self.client.post(WEBHOOK, content=body, headers=headers or {}).status_code


@pytest.fixture
def webhook(enable_billing: Callable[..., None]) -> Iterator[Webhook]:
    enable_billing()
    session = MagicMock()
    session.scalar = AsyncMock(return_value=generate_id())
    session.commit = AsyncMock()
    opened = MagicMock()

    @asynccontextmanager
    async def open_session() -> AsyncGenerator[MagicMock]:
        opened()
        yield session

    enqueue = AsyncMock(
        return_value=JobEnqueueResult(job=MagicMock(), outcome=JobEnqueueOutcome.ENQUEUED)
    )
    app = FastAPI()
    app.include_router(create_billing_router())
    with (
        patch(f"{_MODULE}.open_session", open_session),
        patch(f"{_MODULE}.enqueue_job_reconnecting", enqueue),
    ):
        yield Webhook(TestClient(app), session, opened, enqueue)


def _dispatcher() -> ConnectRPCDispatcher:
    search = WorkspaceSearch(MagicMock(spec=SearchEngine))
    buffer = UpdateBuffer()
    return _create_api_dispatcher(
        MagicMock(spec=ObjectStorage),
        search,
        SearchIndexer(search),
        buffer,
        YDocManager(buffer=buffer),
    )


class TestMount:
    def test_a_self_hosted_deployment_has_no_webhook_route(self) -> None:
        dispatcher = _dispatcher()

        assert "/billing" not in dict(dispatcher.services)
        response = TestClient(dispatcher).post(WEBHOOK, content=_event(), headers=_signed(_event()))
        assert response.status_code == 404

    def test_a_billing_deployment_mounts_it_beside_the_rpc_service(
        self, enable_billing: Callable[..., None]
    ) -> None:
        enable_billing()
        dispatcher = _dispatcher()

        services = dict(dispatcher.services)
        assert "/billing" in services
        assert "/billing.v1.BillingService" in services
        # Reached, and refused for the missing signature before anything is stored.
        assert TestClient(dispatcher).post(WEBHOOK, content=b"{}").status_code == 400

    def test_the_route_answers_404_if_billing_turns_off_after_mounting(
        self, webhook: Webhook, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        monkeypatch.delenv(API_KEY_ENV)
        monkeypatch.delenv(WEBHOOK_SECRET_ENV)
        reset_billing_config()

        assert webhook.post(_event(), _signed(_event())) == 404
        webhook.opened.assert_not_called()


class TestStore:
    def test_a_verified_event_is_stored_once_and_queued(self, webhook: Webhook) -> None:
        body = _event()
        row_id = webhook.session.scalar.return_value

        assert webhook.post(body, _signed(body)) == 200

        # What the row holds, and that a redelivery stores nothing, is proven against
        # PostgreSQL in the billing events integration suite.
        webhook.session.scalar.assert_awaited_once()
        webhook.session.commit.assert_awaited_once()
        webhook.enqueue.assert_awaited_once_with(
            APPLY_EVENT,
            _job_id=apply_event_job_id(row_id),
            billing_event_id=str(row_id),
        )

    def test_a_redelivery_is_acknowledged_without_queueing_again(self, webhook: Webhook) -> None:
        webhook.session.scalar.return_value = None
        body = _event()

        assert webhook.post(body, _signed(body)) == 200

        webhook.enqueue.assert_not_awaited()

    def test_an_event_type_billing_ignores_is_acknowledged_and_not_stored(
        self, webhook: Webhook
    ) -> None:
        body = _event("customer.created")

        assert webhook.post(body, _signed(body)) == 200

        webhook.opened.assert_not_called()
        webhook.enqueue.assert_not_awaited()

    def test_a_failed_store_asks_stripe_to_redeliver(self, webhook: Webhook) -> None:
        webhook.session.scalar.side_effect = OSError("database down")
        body = _event()

        assert webhook.post(body, _signed(body)) == 503

        webhook.enqueue.assert_not_awaited()

    def test_a_queue_outage_still_acknowledges_the_stored_event(self, webhook: Webhook) -> None:
        webhook.enqueue.side_effect = OSError("valkey down")
        body = _event()

        assert webhook.post(body, _signed(body)) == 200

        webhook.session.commit.assert_awaited_once()


class TestRefusals:
    @pytest.mark.parametrize(
        "headers",
        [
            {},
            {"stripe-signature": "t=1,v1=00"},
            _signed(_event(), secret="whsec_another_endpoint"),
        ],
    )
    def test_an_unsigned_or_forged_event_is_refused(
        self, webhook: Webhook, headers: dict[str, str]
    ) -> None:
        assert webhook.post(_event(), headers) == 400

        webhook.opened.assert_not_called()

    @pytest.mark.parametrize(
        "body",
        [
            b"not json",
            b"[]",
            dumps_bytes({"id": "evt_1", "type": "invoice.paid", "data": {}}),
            dumps_bytes({"id": "ch_1", "type": "invoice.paid", "data": {"object": {"id": "in_1"}}}),
        ],
    )
    def test_a_signed_body_that_is_not_an_event_is_refused(
        self, webhook: Webhook, body: bytes
    ) -> None:
        assert webhook.post(body, _signed(body)) == 400

        webhook.opened.assert_not_called()

    def test_an_oversized_body_is_refused_before_verification(self, webhook: Webhook) -> None:
        body = b"x" * (MAX_BODY_BYTES + 1)

        assert webhook.post(body, _signed(body)) == 413

        webhook.opened.assert_not_called()

    @pytest.mark.parametrize(
        "timestamp", ["²", "1" * 4301], ids=["superscript-digit", "4301-digits"]
    )
    def test_a_timestamp_that_is_not_plain_seconds_is_refused(
        self, webhook: Webhook, timestamp: str
    ) -> None:
        # Latin-1 on the wire, as the server decodes header bytes.
        header = f"t={timestamp},v1={'0' * 64}".encode("latin-1")

        response = webhook.client.post(
            WEBHOOK, content=_event(), headers={"stripe-signature": header}
        )

        assert response.status_code == 400
        webhook.opened.assert_not_called()

    @pytest.mark.parametrize(
        ("declared", "expected"),
        [("²", 400), ("-1", 400), ("1" * 4301, 413), (str(MAX_BODY_BYTES + 1), 413)],
        ids=["superscript-digit", "signed", "4301-digits", "over-the-cap"],
    )
    async def test_a_declared_length_is_read_as_plain_digits_only(
        self, webhook: Webhook, declared: str, expected: int
    ) -> None:
        body = _event()

        async def receive() -> dict[str, Any]:
            return {"type": "http.request", "body": body, "more_body": False}

        headers = [(b"content-length", declared.encode("latin-1"))]
        headers += [(name.encode(), value.encode()) for name, value in _signed(body).items()]
        request = Request(
            {"type": "http", "method": "POST", "path": WEBHOOK, "headers": headers}, receive
        )

        response = await receive_stripe_event(request)

        assert response.status_code == expected
        webhook.opened.assert_not_called()
