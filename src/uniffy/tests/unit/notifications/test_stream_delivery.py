"""What the notification stream does with a shared subscription: readiness, loss, shared payloads."""

import asyncio
from collections.abc import AsyncIterator, Iterator
from copy import deepcopy
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import UUID

import pytest
from connectrpc.code import Code
from uniffy_proto.notifications.v1.notifications_pb import (
    StreamNotificationsRequest,
    StreamNotificationsResponse,
)

from uniffy.core.auth.principal import (
    AuthenticatedPrincipal,
    reset_current_principal,
    set_current_principal,
)
from uniffy.core.events.realtime import ContentAccessAction, NotificationPayloadType
from uniffy.core.types import generate_id
from uniffy.domains.notifications import tags
from uniffy.domains.notifications.handlers import NotificationsHandlers
from uniffy.domains.tags.events import (
    EVENT_TAG_ASSIGNMENT_CHANGED,
    EVENT_TAG_CREATED,
    EVENT_TAG_DELETED,
    EVENT_TAG_UPDATED,
)
from uniffy.infrastructure.valkey.subscription import SubscriptionLostError
from uniffy.transport.rpc import code_for_domain_error

_HANDLERS = "uniffy.domains.notifications.handlers"
EventType = StreamNotificationsResponse.EventType
ORGANIZATION = generate_id()
NOW = "2026-01-01T00:00:00+00:00"


@pytest.fixture(autouse=True)
def member_of_the_organization() -> Iterator[None]:
    token = set_current_principal(
        AuthenticatedPrincipal(
            user_id=generate_id(),
            organization_id=ORGANIZATION,
            session_id=None,
            token_version=1,
            full_name="Alice",
            avatar_key="",
        )
    )
    try:
        with patch(f"{_HANDLERS}.is_active_member", AsyncMock(return_value=True)):
            yield
    finally:
        reset_current_principal(token)


def _notification(title: str, organization_id: UUID = ORGANIZATION) -> dict[str, Any]:
    return {"id": str(generate_id()), "title": title, "organization_id": str(organization_id)}


async def _received(
    payloads: list[dict[str, Any]], *, lost: bool = False
) -> list[StreamNotificationsResponse]:
    received: list[StreamNotificationsResponse] = []

    async def subscribe(
        *_channels: str, notify_subscriptions: bool = False
    ) -> AsyncIterator[dict[str, Any]]:
        assert notify_subscriptions
        for payload in payloads:
            yield payload
        if lost:
            raise SubscriptionLostError("gone")

    with patch(f"{_HANDLERS}.subscribe_channels", subscribe):
        try:
            async for event in NotificationsHandlers().stream_notifications(
                StreamNotificationsRequest(organization_id=str(ORGANIZATION)), MagicMock()
            ):
                received.append(event)
        except SubscriptionLostError as error:
            assert lost
            assert code_for_domain_error(error) is Code.UNAVAILABLE
        else:
            assert not lost
    return received


async def test_every_subscription_readiness_reaches_the_client_in_its_place() -> None:
    received = await _received([
        {"_subscription_ready": True},
        _notification("before"),
        {"_subscription_ready": True},
        _notification("after"),
    ])

    assert [event.event_type for event in received] == [
        EventType.READY,
        EventType.NEW_NOTIFICATION,
        EventType.READY,
        EventType.NEW_NOTIFICATION,
    ]
    assert received[0].timestamp is not None
    assert [event.notification.title for event in received[1::2]] == ["before", "after"]


async def test_a_lost_subscription_ends_the_stream_with_a_retryable_error() -> None:
    received = await _received([_notification("before")], lost=True)

    assert [event.event_type for event in received] == [EventType.NEW_NOTIFICATION]


def _one_of_each() -> list[dict[str, Any]]:
    urn = f"urn:uniffy:content:TASK:{generate_id()}"
    tag_id = str(generate_id())
    tag = {"id": tag_id, "urn": f"urn:uniffy:content:TAG:{tag_id}", "name": "Red", "count": 2}
    own = {"organization_id": str(ORGANIZATION)}
    content = {"content_type": 8, "content_id": str(generate_id())}
    return [
        {**_notification("hi"), "metadata": {"a": "b"}, "created_at": NOW},
        {"_type": NotificationPayloadType.CONTENT_CHANGED, **content},
        {"_type": NotificationPayloadType.FILE_UPDATED, "file_id": "f", **own},
        {
            "_type": NotificationPayloadType.PRESENCE_CHANGED,
            "user_id": "u",
            "status": "online",
            "last_active": NOW,
            "custom_status": {"emoji": "x", "text": "busy", "expires_at": NOW},
        },
        {"_type": NotificationPayloadType.TIMER_CHANGED, **own},
        {"_type": NotificationPayloadType.STORAGE_KEY_CHANGED},
        {"_type": NotificationPayloadType.PERMISSIONS_CHANGED, **own},
        {
            "_type": NotificationPayloadType.CONTENT_ACCESS_CHANGED,
            "action": ContentAccessAction.GRANTED,
            **content,
            **own,
        },
        {
            "_type": NotificationPayloadType.ACCESS_REQUEST_CHANGED,
            "request_id": "r",
            "requested_urn": urn,
            "state": 1,
            "can_request_again_at": NOW,
            **own,
        },
        {
            "_type": NotificationPayloadType.MENTION_STATE_CHANGED,
            "urn": urn,
            "changes": {"title": "New"},
        },
        {"_type": EVENT_TAG_CREATED, "payload": {"tag": tag}},
        {"_type": EVENT_TAG_UPDATED, "payload": {"tag": tag}},
        {"_type": EVENT_TAG_DELETED, "payload": {"tag_id": tag_id}},
        {
            "_type": EVENT_TAG_ASSIGNMENT_CHANGED,
            "payload": {
                "content_urn": urn,
                "content_type": "TASK",
                "added": [tag_id],
                "removed": [],
                "tag_counts": {tag_id: 3},
                "tag_urns": {tag_id: tag["urn"]},
            },
        },
    ]


async def test_streams_leave_the_payloads_they_share_unchanged(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    for gate in ("recipient_can_view", "recipient_is_active_member"):
        monkeypatch.setattr(tags, gate, AsyncMock(return_value=True))
    payloads = _one_of_each()
    published = deepcopy(payloads)
    assert {payload.get("_type") for payload in payloads} >= set(NotificationPayloadType)

    with patch("uniffy.domains.notifications.content.recipient_can_view", return_value=True):
        first, second = await asyncio.gather(_received(payloads), _received(payloads))

    assert payloads == published
    assert first == second
    assert {event.event_type for event in first} == set(EventType) - {
        EventType.UNSPECIFIED,
        EventType.HEARTBEAT,
        EventType.READY,
    }
