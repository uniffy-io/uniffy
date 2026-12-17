"""The user chat stream passes on only the events of the organization it serves."""

import asyncio
from collections.abc import AsyncIterator, Iterator
from types import SimpleNamespace
from typing import Any
from unittest.mock import MagicMock
from uuid import UUID

import pytest
from uniffy_proto.chat.v1.chat_stream_pb import (
    ChatEventType,
    StreamUserChatEventsRequest,
    UserChatEventType,
)

from uniffy.core.auth.principal import (
    AuthenticatedPrincipal,
    reset_current_principal,
    set_current_principal,
)
from uniffy.core.types import generate_id
from uniffy.domains.chat.streaming import events as evt
from uniffy.domains.chat.streaming import handlers as handlers_module
from uniffy.domains.chat.streaming.handlers import ChatStreamHandlers
from uniffy.domains.chat.streaming.scope import ChannelOrganizationFilter, ChannelOrganizations


class _Channels:
    def __init__(self, organizations: dict[UUID, UUID]) -> None:
        self._organizations = organizations
        self.calls: list[UUID] = []

    async def lookup(self, channel_id: UUID) -> UUID | None:
        self.calls.append(channel_id)
        return self._organizations.get(channel_id)


async def test_filter_admits_only_channels_of_its_organization() -> None:
    own_org, other_org = generate_id(), generate_id()
    own_channel, other_channel = generate_id(), generate_id()
    channels = _Channels({own_channel: own_org, other_channel: other_org})
    scope = ChannelOrganizationFilter(own_org, lookup=channels.lookup)

    assert await scope.admits({"channel_id": str(own_channel)})
    assert not await scope.admits({"channel_id": str(other_channel)})
    assert await scope.admits({"channel_id": str(own_channel)})
    assert not await scope.admits({"channel_id": str(other_channel)})
    assert channels.calls == [own_channel, other_channel]


async def test_filter_refuses_events_it_cannot_place() -> None:
    channels = _Channels({})
    scope = ChannelOrganizationFilter(generate_id(), lookup=channels.lookup)

    assert not await scope.admits({})
    assert not await scope.admits({"channel_id": ""})
    assert not await scope.admits({"channel_id": "not-a-uuid"})
    assert channels.calls == []


async def test_filter_looks_up_a_missing_channel_again() -> None:
    own_org, channel_id = generate_id(), generate_id()
    organizations: dict[UUID, UUID] = {}
    channels = _Channels(organizations)
    scope = ChannelOrganizationFilter(own_org, lookup=channels.lookup)

    assert not await scope.admits({"channel_id": str(channel_id)})
    organizations[channel_id] = own_org
    assert await scope.admits({"channel_id": str(channel_id)})
    assert channels.calls == [channel_id, channel_id]


class _HeldChannels(_Channels):
    """Answers only once released, so every caller is already waiting when the row arrives."""

    def __init__(self, organizations: dict[UUID, UUID]) -> None:
        super().__init__(organizations)
        self.release = asyncio.Event()
        self.failures = 0

    async def lookup(self, channel_id: UUID) -> UUID | None:
        self.calls.append(channel_id)
        await self.release.wait()
        if self.failures:
            self.failures -= 1
            raise ConnectionError("pool timeout")
        return self._organizations.get(channel_id)


async def test_streams_waiting_on_one_channel_share_one_read() -> None:
    org, channel_id = generate_id(), generate_id()
    channels = _HeldChannels({channel_id: org})
    shared = ChannelOrganizations(channels.lookup)
    scopes = [ChannelOrganizationFilter(org, lookup=shared.lookup) for _ in range(300)]

    waiting = [
        asyncio.create_task(scope.admits({"channel_id": str(channel_id)})) for scope in scopes
    ]
    await asyncio.sleep(0)
    channels.release.set()

    assert all(await asyncio.gather(*waiting))
    assert await ChannelOrganizationFilter(org, lookup=shared.lookup).admits({
        "channel_id": str(channel_id)
    })
    assert channels.calls == [channel_id]


async def test_a_stream_that_goes_away_does_not_cancel_the_shared_read() -> None:
    org, channel_id = generate_id(), generate_id()
    channels = _HeldChannels({channel_id: org})
    shared = ChannelOrganizations(channels.lookup)

    leaving = asyncio.create_task(shared.lookup(channel_id))
    staying = asyncio.create_task(shared.lookup(channel_id))
    await asyncio.sleep(0)
    leaving.cancel()
    channels.release.set()

    assert await staying == org
    with pytest.raises(asyncio.CancelledError):
        await leaving
    assert channels.calls == [channel_id]


async def test_a_failed_read_reaches_every_waiter_and_is_read_again() -> None:
    org, channel_id = generate_id(), generate_id()
    channels = _HeldChannels({channel_id: org})
    channels.failures = 1
    shared = ChannelOrganizations(channels.lookup)

    waiting = [asyncio.create_task(shared.lookup(channel_id)) for _ in range(3)]
    await asyncio.sleep(0)
    channels.release.set()
    outcomes = await asyncio.gather(*waiting, return_exceptions=True)

    assert all(isinstance(outcome, ConnectionError) for outcome in outcomes)
    assert await shared.lookup(channel_id) == org
    assert channels.calls == [channel_id, channel_id]


async def test_a_missing_channel_is_read_again_by_the_shared_lookup() -> None:
    org, channel_id = generate_id(), generate_id()
    organizations: dict[UUID, UUID] = {}
    channels = _Channels(organizations)
    shared = ChannelOrganizations(channels.lookup)

    assert await shared.lookup(channel_id) is None
    organizations[channel_id] = org
    assert await shared.lookup(channel_id) == org
    assert await shared.lookup(channel_id) == org
    assert channels.calls == [channel_id, channel_id]


async def test_the_shared_lookup_forgets_the_least_recent_channel_past_its_bound() -> None:
    org = generate_id()
    first, second, third = generate_id(), generate_id(), generate_id()
    channels = _Channels({first: org, second: org, third: org})
    shared = ChannelOrganizations(channels.lookup, capacity=2)

    for channel_id in (first, second, first, third, first, second):
        assert await shared.lookup(channel_id) == org

    # first stayed recent, so third pushed out second, which is read again.
    assert channels.calls == [first, second, third, second]


@pytest.fixture
def principal_org() -> Iterator[UUID]:
    organization_id = generate_id()
    token = set_current_principal(
        AuthenticatedPrincipal(
            user_id=generate_id(),
            organization_id=organization_id,
            session_id=None,
            token_version=1,
            full_name="Alice",
            avatar_key="",
        )
    )
    try:
        yield organization_id
    finally:
        reset_current_principal(token)


async def test_stream_drops_events_of_other_organizations(
    monkeypatch: pytest.MonkeyPatch,
    principal_org: UUID,
) -> None:
    own_channel, other_channel = generate_id(), generate_id()
    channels = _Channels({own_channel: principal_org, other_channel: generate_id()})
    payloads: list[dict[str, Any]] = [
        {"_type": evt.CHANNEL_CREATED, "channel_id": str(other_channel)},
        {
            "_type": evt.UNREAD_COUNT_CHANGED,
            "channel_id": str(other_channel),
            "unread_count": 1,
        },
        {"_type": evt.CHANNEL_CREATED, "channel_id": str(own_channel)},
        {
            "_type": evt.UNREAD_COUNT_CHANGED,
            "channel_id": str(own_channel),
            "unread_count": 2,
        },
    ]

    async def subscribe(
        *_channels: str, notify_subscriptions: bool = False
    ) -> AsyncIterator[dict[str, Any]]:
        for payload in payloads:
            yield payload

    monkeypatch.setattr(handlers_module, "subscribe_channels", subscribe)
    monkeypatch.setattr(
        handlers_module,
        "ChannelOrganizationFilter",
        lambda organization_id: ChannelOrganizationFilter(organization_id, lookup=channels.lookup),
    )

    received = [
        event
        async for event in ChatStreamHandlers().stream_user_chat_events(
            StreamUserChatEventsRequest(organization_id=str(principal_org)),
            MagicMock(),
        )
    ]

    assert [event.event_type for event in received] == [
        UserChatEventType.CHANNEL_EVENT,
        UserChatEventType.UNREAD_COUNT_CHANGED,
    ]
    assert [event.sequence for event in received] == [1, 2]
    assert received[0].stream_id == received[1].stream_id
    assert received[0].payload.value.event_type == ChatEventType.CHANNEL_CREATED
    assert received[0].payload.value.channel_id == str(own_channel)
    assert received[1].payload.value.channel_id == str(own_channel)


async def test_stream_heartbeats_during_foreign_organization_traffic(
    monkeypatch: pytest.MonkeyPatch,
    principal_org: UUID,
) -> None:
    other_channel = generate_id()
    channels = _Channels({other_channel: generate_id()})
    elapsed = 0.0

    async def subscribe(
        *_channels: str, notify_subscriptions: bool = False
    ) -> AsyncIterator[dict[str, Any]]:
        nonlocal elapsed
        for tick in range(1, 181):
            elapsed = tick * 0.5
            yield {"_type": evt.CHANNEL_CREATED, "channel_id": str(other_channel)}

    monkeypatch.setattr(handlers_module, "time", SimpleNamespace(monotonic=lambda: elapsed))
    monkeypatch.setattr(handlers_module, "subscribe_channels", subscribe)
    monkeypatch.setattr(
        handlers_module,
        "ChannelOrganizationFilter",
        lambda organization_id: ChannelOrganizationFilter(organization_id, lookup=channels.lookup),
    )

    received = [
        event
        async for event in ChatStreamHandlers().stream_user_chat_events(
            StreamUserChatEventsRequest(organization_id=str(principal_org)), MagicMock()
        )
    ]

    assert [event.event_type for event in received] == [UserChatEventType.HEARTBEAT] * 3
    assert [event.sequence for event in received] == [1, 2, 3]


async def test_subscription_readiness_rotates_epoch_without_sequence_gaps(
    monkeypatch: pytest.MonkeyPatch,
    principal_org: UUID,
) -> None:
    channel_id = generate_id()
    channels = _Channels({channel_id: principal_org})

    async def subscribe(
        *_channels: str, notify_subscriptions: bool = False
    ) -> AsyncIterator[dict[str, Any]]:
        assert notify_subscriptions
        yield {"_subscription_ready": True}
        yield {"_type": evt.CHANNEL_CREATED, "channel_id": str(channel_id)}
        yield {"_type": evt.UNREAD_COUNT_CHANGED, "channel_id": str(channel_id), "unread_count": 1}
        yield {"_subscription_ready": True}
        yield {"_type": evt.CHANNEL_CREATED, "channel_id": str(channel_id)}

    monkeypatch.setattr(handlers_module, "subscribe_channels", subscribe)
    monkeypatch.setattr(
        handlers_module,
        "ChannelOrganizationFilter",
        lambda org: ChannelOrganizationFilter(org, lookup=channels.lookup),
    )
    received = [
        event
        async for event in ChatStreamHandlers().stream_user_chat_events(
            StreamUserChatEventsRequest(organization_id=str(principal_org)), MagicMock()
        )
    ]
    assert [event.sequence for event in received] == [1, 2, 3, 1, 2]
    assert received[0].event_type == received[3].event_type == UserChatEventType.READY
    assert received[0].stream_id == received[1].stream_id == received[2].stream_id
    assert received[3].stream_id == received[4].stream_id != received[0].stream_id
