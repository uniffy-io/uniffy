"""A task change is broadcast to the organization, so each stream asks before passing it on."""

from unittest.mock import AsyncMock, MagicMock

import pytest

from uniffy.core.converters.common_proto import content_type_to_proto
from uniffy.core.events.realtime import ContentAccessAction
from uniffy.core.types import ContentType, generate_id
from uniffy.domains.notifications import content
from uniffy.domains.notifications.content import project_access_change
from uniffy.domains.permissions.access import ResourceKey

ORG, USER, PROJECT = generate_id(), generate_id(), generate_id()


@pytest.fixture
def gate(monkeypatch: pytest.MonkeyPatch) -> AsyncMock:
    gate = AsyncMock(return_value=True)
    monkeypatch.setattr(content, "recipient_can_view", gate)
    return gate


def _payload(action: str, content_type: ContentType = ContentType.PROJECT, **changes) -> dict:
    return {
        "content_type": content_type_to_proto(content_type),
        "content_id": str(PROJECT),
        "action": action,
        **changes,
    }


async def _relay(payload: dict):
    return await project_access_change(payload, USER, ORG, MagicMock())


async def test_a_viewer_hears_that_tasks_changed(gate) -> None:
    event = await _relay(_payload(ContentAccessAction.TASKS_CHANGED))

    assert (event.content_id, event.action) == (str(PROJECT), "tasks_changed")
    asked = gate.await_args.kwargs
    assert asked["user_id"] == USER and asked["organization_id"] == ORG
    assert asked["key"] == ResourceKey(ContentType.PROJECT, PROJECT)


async def test_everyone_else_hears_nothing(gate) -> None:
    gate.return_value = False
    assert await _relay(_payload(ContentAccessAction.TASKS_CHANGED)) is None


@pytest.mark.parametrize(
    "payload",
    [
        _payload(ContentAccessAction.TASKS_CHANGED, content_id="no id"),
        _payload(ContentAccessAction.TASKS_CHANGED, ContentType.NOTE),
        {"action": ContentAccessAction.TASKS_CHANGED},
    ],
)
async def test_a_task_change_it_cannot_check_is_dropped(gate, payload) -> None:
    assert await _relay(payload) is None


async def test_an_event_already_addressed_to_its_audience_is_not_asked_about(gate) -> None:
    """A revoked member must still learn that the item left their sidebar."""
    gate.return_value = False
    event = await _relay(_payload(ContentAccessAction.REVOKED, ContentType.NOTE))

    assert event.action == "revoked"
    gate.assert_not_awaited()


async def test_a_change_that_may_reach_any_item_of_a_type_names_none(gate) -> None:
    payload = _payload(ContentAccessAction.ACCESS_MODE_CHANGED, ContentType.NOTE, content_id="")
    event = await _relay(payload)

    assert (event.content_id, event.action) == ("", "access_mode_changed")
    gate.assert_not_awaited()
