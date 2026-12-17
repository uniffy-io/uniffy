"""Bind the user-scoped chat stream to the one organization its client serves."""

import asyncio
from collections import OrderedDict
from collections.abc import Awaitable, Callable
from functools import partial
from typing import Any
from uuid import UUID

from sqlalchemy import select

from uniffy.core.models.chat.channel import ChatChannel
from uniffy.infrastructure.database import open_session

ChannelOrganizationLookup = Callable[[UUID], Awaitable[UUID | None]]

# About 5 MB per process. A channel never moves between organizations, so an answer only
# leaves the cache to bound memory, never because it went stale.
_KNOWN_CHANNELS = 20_000


async def load_channel_organization(channel_id: UUID) -> UUID | None:
    async with open_session() as session:
        return await session.scalar(
            select(ChatChannel.organization_id).where(ChatChannel.id == channel_id)
        )


class ChannelOrganizations:
    """Process-wide channel to organization answers, read from the database once per channel.

    An event in a busy channel reaches every open stream at the same moment; without one shared
    read, each stream would check out its own pooled connection for the same row.
    """

    def __init__(
        self,
        load: ChannelOrganizationLookup = load_channel_organization,
        capacity: int = _KNOWN_CHANNELS,
    ) -> None:
        self._load = load
        self._capacity = capacity
        self._known: OrderedDict[UUID, UUID] = OrderedDict()
        self._loading: dict[UUID, asyncio.Task[UUID | None]] = {}

    async def lookup(self, channel_id: UUID) -> UUID | None:
        organization_id = self._known.get(channel_id)
        if organization_id is not None:
            self._known.move_to_end(channel_id)
            return organization_id
        loading = self._loading.get(channel_id)
        if loading is None or loading.get_loop() is not asyncio.get_running_loop():
            loading = asyncio.create_task(self._load(channel_id))
            self._loading[channel_id] = loading
            loading.add_done_callback(partial(self._settle, channel_id))
        # Shielded: a stream that goes away must not cancel the read other streams wait on.
        return await asyncio.shield(loading)

    def _settle(self, channel_id: UUID, loading: asyncio.Task[UUID | None]) -> None:
        if self._loading.get(channel_id) is loading:
            del self._loading[channel_id]
        # A failed read is not remembered; its waiters raise and their streams end and resync.
        if loading.cancelled() or loading.exception() is not None:
            return
        organization_id = loading.result()
        # A missing row is not remembered either, so a later event can still resolve the
        # channel once its creating transaction is visible.
        if organization_id is None:
            return
        self._known[channel_id] = organization_id
        self._known.move_to_end(channel_id)
        while len(self._known) > self._capacity:
            self._known.popitem(last=False)


_CHANNEL_ORGANIZATIONS = ChannelOrganizations()


class ChannelOrganizationFilter:
    """Admits events of the stream organization's channels; `chat:user:{user_id}` carries every org.

    A channel never moves between organizations, so each answer holds for the stream's life.
    """

    def __init__(
        self,
        organization_id: UUID,
        lookup: ChannelOrganizationLookup | None = None,
    ) -> None:
        self._organization_id = organization_id
        self._lookup = lookup or _CHANNEL_ORGANIZATIONS.lookup
        self._admitted: dict[str, bool] = {}

    async def admits(self, payload: dict[str, Any]) -> bool:
        raw_channel_id = payload.get("channel_id")
        if not isinstance(raw_channel_id, str) or not raw_channel_id:
            return False
        known = self._admitted.get(raw_channel_id)
        if known is not None:
            return known
        try:
            channel_id = UUID(raw_channel_id)
        except ValueError:
            return False
        organization_id = await self._lookup(channel_id)
        if organization_id is None:
            return False
        admitted = organization_id == self._organization_id
        self._admitted[raw_channel_id] = admitted
        return admitted
