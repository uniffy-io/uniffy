"""Every stream of a process reads the same decoded payload, so building an event may not touch it."""

from copy import deepcopy
from typing import Any

import pytest

from uniffy.core.types import generate_id
from uniffy.domains.chat.streaming import events as evt
from uniffy.domains.chat.streaming.handlers import (
    _CHANNEL_EVENT_TYPES,
    _payload_to_channel_event,
    _payload_to_user_event,
)

_USER_EVENT_TYPES = {
    evt.UNREAD_COUNT_CHANGED,
    evt.THREAD_ACTIVITY,
    evt.MENTION_RECEIVED,
    evt.DRAFT_CHANGED,
}
NOW = "2026-01-01T00:00:00+00:00"


def _payload(event_type: str) -> dict[str, Any]:
    """Every nested value any event type carries."""
    person = {"user_id": str(generate_id()), "display_name": "Ada", "joined_at": NOW}
    return {
        "_type": event_type,
        "id": str(generate_id()),
        "channel_id": str(generate_id()),
        "message_id": str(generate_id()),
        "root_id": str(generate_id()),
        "root_message_id": str(generate_id()),
        "user_id": str(generate_id()),
        "call_id": str(generate_id()),
        "display_name": "Ada",
        "reaction": 1,
        "user_ids": [str(generate_id())],
        "content": "hello",
        "created_at": NOW,
        "updated_at": NOW,
        "last_reply_at": NOW,
        "expires_at": NOW,
        "decided_at": NOW,
        "metadata": {"key": "value"},
        "participant": person,
        "call": {"id": str(generate_id()), "participants": [person], "started_at": NOW},
    }


@pytest.mark.parametrize("event_type", sorted(_CHANNEL_EVENT_TYPES | _USER_EVENT_TYPES))
def test_building_an_event_leaves_the_payload_unchanged(event_type: str) -> None:
    payload = _payload(event_type)
    published = deepcopy(payload)
    build = _payload_to_user_event if event_type in _USER_EVENT_TYPES else _payload_to_channel_event

    first, second = build(payload), build(payload)

    assert first is not None
    assert second is not None
    assert payload == published
