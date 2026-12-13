"""Stripe's webhook: a verified event is stored once, then applied by a durable egress job."""

import time
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from fastapi import APIRouter, Request, Response, status
from loguru import logger
from sqlalchemy.dialects.postgresql import insert as pg_insert

from uniffy.core.jobs import JobEnqueueOutcome, enqueue_job_reconnecting
from uniffy.core.json_codec import JSONDecodeError, loads
from uniffy.core.models.billing import BillingEvent
from uniffy.core.types import generate_id
from uniffy.domains.billing.config import load_billing_config
from uniffy.domains.billing.jobs.contracts import APPLY_EVENT, ApplyEventArgs, apply_event_job_id
from uniffy.domains.billing.metrics import (
    BILLING_WEBHOOK_RECEIVED,
    BILLING_WEBHOOK_REJECTED,
    OTHER_EVENT_TYPE,
    WebhookRejection,
)
from uniffy.domains.billing.stripe import verify_signature
from uniffy.domains.billing.stripe.objects import handled_event_type, text
from uniffy.infrastructure.database import open_session

logger = logger.bind(component="billing.routes")

WEBHOOK_PATH = "/stripe/webhook"
# Stripe caps an event payload well below this; a larger body is not Stripe.
MAX_BODY_BYTES = 512 * 1024
# A declared length with more digits than the cap has is over the cap.
_MAX_LENGTH_DIGITS = len(str(MAX_BODY_BYTES))
_EVENT_ID_PREFIX = "evt_"
_MAX_ID_LENGTH = 255
_MAX_TYPE_LENGTH = 100


@dataclass(frozen=True, slots=True)
class _Envelope:
    event_id: str
    type: str
    object_id: str


async def receive_stripe_event(request: Request) -> Response:
    """Answers 2xx only once the event is stored, so Stripe redelivers anything we lost."""
    config = load_billing_config()
    if config is None:
        return Response(status_code=status.HTTP_404_NOT_FOUND)
    body = await _bounded_body(request)
    if isinstance(body, WebhookRejection):
        too_large = body is WebhookRejection.TOO_LARGE
        return _reject(
            body,
            status.HTTP_413_CONTENT_TOO_LARGE if too_large else status.HTTP_400_BAD_REQUEST,
        )
    signed = verify_signature(
        body, request.headers.get("stripe-signature"), config.webhook_secret, now=time.time()
    )
    if not signed:
        return _reject(WebhookRejection.SIGNATURE, status.HTTP_400_BAD_REQUEST)
    envelope = _envelope(body)
    if envelope is None:
        return _reject(WebhookRejection.MALFORMED, status.HTTP_400_BAD_REQUEST)
    kind = handled_event_type(envelope.type)
    BILLING_WEBHOOK_RECEIVED.labels(type=kind.value if kind else OTHER_EVENT_TYPE).inc()
    if kind is None:
        return Response(status_code=status.HTTP_200_OK)
    try:
        billing_event_id = await _store(envelope)
    except Exception as exc:
        logger.error("Stripe event not stored", error_type=type(exc).__name__)
        return Response(status_code=status.HTTP_503_SERVICE_UNAVAILABLE)
    if billing_event_id is not None:
        await _enqueue(billing_event_id)
    return Response(status_code=status.HTTP_200_OK)


def create_billing_router() -> APIRouter:
    router = APIRouter(prefix="/billing", tags=["billing"])
    # Called by Stripe, so no session: the signature over the raw body is the credential.
    router.add_api_route(
        WEBHOOK_PATH, receive_stripe_event, methods=["POST"], include_in_schema=False
    )
    return router


def _reject(reason: WebhookRejection, status_code: int) -> Response:
    BILLING_WEBHOOK_REJECTED.labels(reason=reason).inc()
    return Response(status_code=status_code)


async def _bounded_body(request: Request) -> bytes | WebhookRejection:
    declared = request.headers.get("content-length")
    if declared is not None:
        # ASCII digits only: `str.isdigit` also takes "²", which `int` refuses.
        if not (declared.isascii() and declared.isdigit()):
            return WebhookRejection.MALFORMED
        # Length first, since `int` refuses more than 4,300 digits.
        if len(declared) > _MAX_LENGTH_DIGITS or int(declared) > MAX_BODY_BYTES:
            return WebhookRejection.TOO_LARGE
    # Read in pieces so a chunked body without a length is cut off at the cap, not buffered.
    body = bytearray()
    async for piece in request.stream():
        body.extend(piece)
        if len(body) > MAX_BODY_BYTES:
            return WebhookRejection.TOO_LARGE
    return bytes(body)


def _envelope(body: bytes) -> _Envelope | None:
    """Only the event id, type and object id are kept; the payload may hold names and addresses."""
    try:
        payload: Any = loads(body)
    except JSONDecodeError:
        return None
    if not isinstance(payload, dict):
        return None
    data = payload.get("data")
    obj = data.get("object") if isinstance(data, dict) else None
    event_id = text(payload.get("id"))
    event_type = text(payload.get("type"))
    object_id = text(obj.get("id")) if isinstance(obj, dict) else None
    if (
        event_id is None
        or event_type is None
        or object_id is None
        or not event_id.startswith(_EVENT_ID_PREFIX)
        or len(event_id) > _MAX_ID_LENGTH
        or len(event_type) > _MAX_TYPE_LENGTH
        or len(object_id) > _MAX_ID_LENGTH
    ):
        return None
    return _Envelope(event_id=event_id, type=event_type, object_id=object_id)


async def _store(envelope: _Envelope) -> UUID | None:
    """The new row's id, or None for a redelivery of an event already stored."""
    async with open_session() as session:
        stored = await session.scalar(
            pg_insert(BillingEvent)
            .values(
                id=generate_id(),
                stripe_event_id=envelope.event_id,
                type=envelope.type,
                stripe_object_id=envelope.object_id,
                received_at=datetime.now(UTC),
                attempts=0,
            )
            .on_conflict_do_nothing(index_elements=["stripe_event_id"])
            .returning(BillingEvent.id)
        )
        await session.commit()
    return stored


async def _enqueue(billing_event_id: UUID) -> None:
    try:
        result = await enqueue_job_reconnecting(
            APPLY_EVENT,
            _job_id=apply_event_job_id(billing_event_id),
            **ApplyEventArgs(billing_event_id=str(billing_event_id)),
        )
    except Exception as exc:
        # The row is committed; the reconcile schedule applies it within a minute or two.
        logger.warning("Stripe event apply not queued", error_type=type(exc).__name__)
        return
    if result.outcome == JobEnqueueOutcome.UNAVAILABLE:
        logger.warning("Stripe event apply not queued", reason=result.outcome.value)
