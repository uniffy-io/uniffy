"""The two event streams every device holds, on one shared connection of the live server."""

import asyncio
from collections.abc import AsyncIterator, Callable, Generator
from contextlib import contextmanager
from dataclasses import dataclass, field
from unittest.mock import AsyncMock, MagicMock
from uuid import UUID

import pytest
from uniffy_proto.chat.v1.chat_stream_pb import (
    ChatEventType,
    StreamUserChatEventsRequest,
    UserChatEventType,
)
from uniffy_proto.notifications.v1.notifications_pb import (
    StreamNotificationsRequest,
    StreamNotificationsResponse,
)

from uniffy.core.auth.principal import (
    AuthenticatedPrincipal,
    reset_current_principal,
    set_current_principal,
)
from uniffy.core.events.realtime import (
    ContentAccessAction,
    NotificationPayloadType,
    publish_content_access_changed,
    publish_notification,
    publish_storage_key_changed,
)
from uniffy.core.types import generate_id
from uniffy.domains.chat.streaming import events as evt
from uniffy.domains.chat.streaming import handlers as chat_handlers
from uniffy.domains.chat.streaming.handlers import ChatStreamHandlers
from uniffy.domains.chat.streaming.scope import ChannelOrganizationFilter
from uniffy.domains.notifications import handlers as notification_handlers
from uniffy.domains.notifications.handlers import NotificationsHandlers
from uniffy.infrastructure.valkey import pubsub
from uniffy.infrastructure.valkey.subscribers import SubscriberPool
from uniffy.tests.integration.internal.valkey.conftest import Lab, becomes, client_ids

EventType = StreamNotificationsResponse.EventType
READY = "ready"
LAST = "last"
STORAGE_KEY = "storage key"


@dataclass
class Device:
    """One signed in device; ``seen`` lists what its two streams delivered, in order."""

    user_id: UUID
    organization_id: UUID
    seen: list[str] = field(default_factory=list)
    chat: list[str] = field(default_factory=list)

    @contextmanager
    def signed_in(self) -> Generator[None]:
        token = set_current_principal(
            AuthenticatedPrincipal(
                user_id=self.user_id,
                organization_id=self.organization_id,
                session_id=None,
                token_version=1,
                full_name="Someone",
                avatar_key="",
            )
        )
        try:
            yield
        finally:
            reset_current_principal(token)

    async def follow_notifications(self) -> None:
        request = StreamNotificationsRequest(organization_id=str(self.organization_id))
        with self.signed_in():
            async for event in NotificationsHandlers().stream_notifications(request, MagicMock()):
                if event.event_type == EventType.READY:
                    self.seen.append(READY)
                elif event.event_type == EventType.NEW_NOTIFICATION:
                    self.seen.append(event.notification.title)
                elif event.event_type == EventType.CONTENT_ACCESS_CHANGED:
                    self.seen.append(event.content_access_changed.content_id)
                elif event.event_type == EventType.STORAGE_KEY_CHANGED:
                    self.seen.append(STORAGE_KEY)

    async def follow_chat(self) -> None:
        request = StreamUserChatEventsRequest(organization_id=str(self.organization_id))
        with self.signed_in():
            async for event in ChatStreamHandlers().stream_user_chat_events(request, MagicMock()):
                if event.event_type == UserChatEventType.READY:
                    self.chat.append(READY)
                elif event.event_type == UserChatEventType.CHANNEL_EVENT:
                    assert event.payload.value.event_type == ChatEventType.CHANNEL_CREATED
                    self.chat.append(event.payload.value.channel_id)


@pytest.fixture
def pool(process_pool: SubscriberPool, monkeypatch: pytest.MonkeyPatch) -> SubscriberPool:
    monkeypatch.setattr(notification_handlers, "is_active_member", AsyncMock(return_value=True))
    return process_pool


@pytest.fixture
async def follow() -> AsyncIterator[Callable[[Device], None]]:
    running: list[asyncio.Task[None]] = []

    def start(device: Device) -> None:
        running.append(asyncio.create_task(device.follow_notifications()))
        running.append(asyncio.create_task(device.follow_chat()))

    yield start
    for task in running:
        task.cancel()
    await asyncio.wait(running)


async def test_a_device_gets_only_events_of_its_person_and_organization(
    lab: Lab,
    pool: SubscriberPool,
    follow: Callable[[Device], None],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    acme, globex = generate_id(), generate_id()
    ada, ben = generate_id(), generate_id()
    acme_room, globex_room = generate_id(), generate_id()
    rooms = {acme_room: acme, globex_room: globex}

    async def organization_of(channel_id: UUID) -> UUID | None:
        return rooms.get(channel_id)

    monkeypatch.setattr(
        chat_handlers,
        "ChannelOrganizationFilter",
        lambda organization_id: ChannelOrganizationFilter(organization_id, organization_of),
    )
    # Ada has two devices in one organization and a third one in another.
    devices = {
        "ada laptop": Device(ada, acme),
        "ada phone": Device(ada, acme),
        "ada globex": Device(ada, globex),
        "ben": Device(ben, acme),
        "ben globex": Device(ben, globex),
    }
    for device in devices.values():
        follow(device)

    async def everyone_ready() -> bool:
        return all(device.seen == device.chat == [READY] for device in devices.values())

    await becomes(True, everyone_ready)
    assert len(client_ids(pool)) == 1

    people = {"ada": ada, "ben": ben}
    organizations = {"acme": acme, "globex": globex}
    shared = {name: generate_id() for name in organizations}
    for person, user_id in people.items():
        for name, organization_id in organizations.items():
            await publish_notification(
                user_id,
                {"id": str(generate_id()), "title": f"{person} {name}"},
                organization_id=organization_id,
            )
        for room in rooms:
            await pubsub.publish_to_channel(
                f"chat:user:{user_id}", {"_type": evt.CHANNEL_CREATED, "channel_id": str(room)}
            )
    for name, organization_id in organizations.items():
        await publish_content_access_changed(
            content_type=8,
            content_id=shared[name],
            action=ContentAccessAction.GRANTED,
            organization_id=organization_id,
        )
    for user_id in people.values():
        for organization_id in organizations.values():
            await publish_notification(
                user_id,
                {"id": str(generate_id()), "title": LAST},
                organization_id=organization_id,
            )

    async def everyone_done() -> bool:
        return all(device.seen[-1] == LAST for device in devices.values())

    await becomes(True, everyone_done)
    assert {name: device.seen for name, device in devices.items()} == {
        "ada laptop": [READY, "ada acme", str(shared["acme"]), LAST],
        "ada phone": [READY, "ada acme", str(shared["acme"]), LAST],
        "ada globex": [READY, "ada globex", str(shared["globex"]), LAST],
        "ben": [READY, "ben acme", str(shared["acme"]), LAST],
        "ben globex": [READY, "ben globex", str(shared["globex"]), LAST],
    }

    async def chat_done() -> bool:
        return all(len(device.chat) == 2 for device in devices.values())

    await becomes(True, chat_done)
    for name, device in devices.items():
        room = globex_room if device.organization_id == globex else acme_room
        assert device.chat == [READY, str(room)], name


async def test_a_storage_key_change_reaches_every_device_of_that_person_only(
    lab: Lab, pool: SubscriberPool, follow: Callable[[Device], None]
) -> None:
    acme, globex, ada = generate_id(), generate_id(), generate_id()
    here, elsewhere = Device(ada, acme), Device(ada, globex)
    colleague = Device(generate_id(), acme)
    devices = (here, elsewhere, colleague)
    for device in devices:
        follow(device)

    async def seen() -> list[list[str]]:
        return [device.seen for device in devices]

    await becomes([[READY]] * 3, seen)
    await publish_storage_key_changed(ada)
    for device in devices:
        await publish_notification(
            device.user_id,
            {"id": str(generate_id()), "title": LAST},
            organization_id=device.organization_id,
        )

    told = [READY, STORAGE_KEY, LAST]
    await becomes([told, told, [READY, LAST]], seen)


async def test_both_streams_of_a_device_say_ready_after_a_drop(
    lab: Lab, pool: SubscriberPool, follow: Callable[[Device], None]
) -> None:
    device = Device(generate_id(), generate_id())
    follow(device)

    async def seen() -> tuple[list[str], list[str]]:
        return device.seen, device.chat

    await becomes(([READY], [READY]), seen)
    await lab.drop(pool)
    await becomes(([READY] * 2, [READY] * 2), seen)

    await publish_notification(
        device.user_id,
        {"_type": NotificationPayloadType.TIMER_CHANGED},
        organization_id=device.organization_id,
    )
    await publish_notification(
        device.user_id,
        {"id": str(generate_id()), "title": "after"},
        organization_id=device.organization_id,
    )
    await becomes(([READY, READY, "after"], [READY] * 2), seen)
