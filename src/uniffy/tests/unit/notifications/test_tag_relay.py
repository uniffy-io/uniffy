"""Tag and mention-state recipient projection tests."""

import asyncio
from contextlib import asynccontextmanager
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest
from loguru import logger

from uniffy.core.auth.permissions import batching
from uniffy.core.types import ContentType, generate_id
from uniffy.domains.notifications import recipients
from uniffy.domains.notifications.tags import (
    TagEventRelay,
    _normalize_tag_state,
)


def _make_relay() -> TagEventRelay:
    relay = TagEventRelay(generate_id(), generate_id(), MagicMock())
    relay._can_view_content = AsyncMock(return_value=True)
    relay._tag_visible = AsyncMock(return_value=True)
    relay._is_active_recipient = AsyncMock(return_value=True)
    return relay


class TestNormalizeTagState:
    def test_drops_none_values(self) -> None:
        out = _normalize_tag_state({"slug": "docs", "color": None})
        assert out == {"slug": "docs"}

    def test_coerces_numbers_to_string(self) -> None:
        out = _normalize_tag_state({"usage_count": 42})
        assert out == {"usage_count": "42"}


class TestProjection:
    async def test_assignment_changed_skips_when_content_not_viewable(self) -> None:
        relay = _make_relay()
        relay._can_view_content = AsyncMock(return_value=False)
        result = await relay.project({
            "_type": "tag.assignment.changed",
            "payload": {
                "content_urn": f"urn:uniffy:content:NOTE:{generate_id()}",
                "content_type": ContentType.NOTE.value,
                "added": [str(generate_id())],
                "removed": [],
            },
        })
        assert result == []
        relay._can_view_content.assert_awaited_once()

    async def test_assignment_changed_emits_content_urn_delta(self) -> None:
        relay = _make_relay()
        added = [str(generate_id()), str(generate_id())]
        removed = [str(generate_id())]
        content_urn = f"urn:uniffy:content:NOTE:{generate_id()}"
        result = await relay.project({
            "_type": "tag.assignment.changed",
            "payload": {
                "content_urn": content_urn,
                "content_type": ContentType.NOTE.value,
                "added": added,
                "removed": removed,
            },
        })
        assert len(result) == 1
        assert result[0]["urn"] == content_urn
        assert result[0]["tag_assignments_added"] == ",".join(added)
        assert result[0]["tag_assignments_removed"] == ",".join(removed)

    async def test_assignment_changed_skips_when_no_delta(self) -> None:
        relay = _make_relay()
        result = await relay.project({
            "_type": "tag.assignment.changed",
            "payload": {
                "content_urn": f"urn:uniffy:content:NOTE:{generate_id()}",
                "content_type": ContentType.NOTE.value,
                "added": [],
                "removed": [],
            },
        })
        assert result == []

    async def test_tag_deleted_emits_tombstone_for_all(self) -> None:
        relay = _make_relay()
        tag_id = generate_id()
        result = await relay.project({
            "_type": "tag.deleted",
            "payload": {"tag_id": str(tag_id)},
        })
        assert len(result) == 1
        assert result[0]["urn_status"] == "DELETED"
        assert result[0]["urn"] == f"urn:uniffy:content:TAG:{tag_id}"

    async def test_tag_deleted_skips_a_recipient_who_left(self) -> None:
        relay = _make_relay()
        relay._is_active_recipient = AsyncMock(return_value=False)
        result = await relay.project({
            "_type": "tag.deleted",
            "payload": {"tag_id": str(generate_id())},
        })
        assert result == []

    async def test_tag_updated_filters_invisible_tag(self) -> None:
        relay = _make_relay()
        relay._tag_visible = AsyncMock(return_value=False)
        tag_id = generate_id()
        result = await relay.project({
            "_type": "tag.updated",
            "payload": {
                "tag": {
                    "id": str(tag_id),
                    "urn": f"urn:uniffy:content:TAG:{tag_id}",
                    "name": "secret",
                }
            },
        })
        assert result == []


class TestMentionStateGate:
    async def test_forwards_when_recipient_can_view(self) -> None:
        relay = _make_relay()
        urn = f"urn:uniffy:content:FOLDER:{generate_id()}"
        assert await relay.allows_mention_state({"urn": urn}) is True
        relay._can_view_content.assert_awaited_once_with(
            ContentType.FOLDER, relay._can_view_content.await_args.args[1]
        )

    async def test_drops_when_recipient_cannot_view(self) -> None:
        relay = _make_relay()
        relay._can_view_content = AsyncMock(return_value=False)
        urn = f"urn:uniffy:content:FOLDER:{generate_id()}"
        assert await relay.allows_mention_state({"urn": urn}) is False

    async def test_drops_malformed_urn(self) -> None:
        relay = _make_relay()
        assert await relay.allows_mention_state({"urn": "urn:uniffy:content:FOLDER"}) is False
        assert await relay.allows_mention_state({"urn": ""}) is False
        assert await relay.allows_mention_state({}) is False
        relay._can_view_content.assert_not_awaited()

    async def test_fails_closed_when_permission_check_errors(self) -> None:
        relay = _make_relay()
        relay._can_view_content = AsyncMock(side_effect=RuntimeError("valkey down"))
        urn = f"urn:uniffy:content:ROOM:{generate_id()}"
        assert await relay.allows_mention_state({"urn": urn}) is False

    async def test_drops_directory_event_without_current_access(self) -> None:
        relay = _make_relay()
        relay._can_view_content = AsyncMock(return_value=False)
        urn = f"urn:uniffy:content:USER:{generate_id()}"

        assert await relay.allows_mention_state({"urn": urn}) is False
        relay._can_view_content.assert_awaited_once()

    async def test_user_and_team_state_is_visible_to_active_members(self) -> None:
        relay = _make_relay()

        for content_type in (ContentType.USER, ContentType.TEAM):
            urn = f"urn:uniffy:content:{content_type.value}:{generate_id()}"
            assert await relay.allows_mention_state({"urn": urn}) is True

        assert relay._can_view_content.await_count == 2

    async def test_type_only_tombstone_does_not_require_current_access(self) -> None:
        relay = _make_relay()
        relay._can_view_content = AsyncMock(return_value=False)
        urn = f"urn:uniffy:content:NOTE:{generate_id()}"

        assert (
            await relay.allows_mention_state(
                {"urn": urn, "changes": {"urn_status": "DELETED"}}
            )
            is True
        )
        relay._can_view_content.assert_not_awaited()
        relay._is_active_recipient.assert_awaited_once()

    async def test_tombstone_with_extra_metadata_still_requires_access(self) -> None:
        relay = _make_relay()
        relay._can_view_content = AsyncMock(return_value=False)
        urn = f"urn:uniffy:content:NOTE:{generate_id()}"

        assert (
            await relay.allows_mention_state(
                {
                    "urn": urn,
                    "changes": {"urn_status": "DELETED", "name": "private"},
                }
            )
            is False
        )


NOTE_URN = f"urn:uniffy:content:NOTE:{generate_id()}"
TAG_ID = generate_id()
EVENTS = {
    "mention": lambda relay: relay.allows_mention_state({
        "urn": NOTE_URN,
        "changes": {"title": "N"},
    }),
    "tombstone": lambda relay: relay.allows_mention_state({
        "urn": NOTE_URN,
        "changes": {"urn_status": "DELETED"},
    }),
    "assignment": lambda relay: relay.project({
        "_type": "tag.assignment.changed",
        "payload": {
            "content_urn": NOTE_URN,
            "content_type": ContentType.NOTE.value,
            "added": [str(TAG_ID)],
        },
    }),
    "tag created": lambda relay: relay.project({
        "_type": "tag.created",
        "payload": {"tag": {"id": str(TAG_ID), "urn": f"urn:uniffy:content:TAG:{TAG_ID}"}},
    }),
    "tag updated": lambda relay: relay.project({
        "_type": "tag.updated",
        "payload": {"tag": {"id": str(TAG_ID), "urn": f"urn:uniffy:content:TAG:{TAG_ID}"}},
    }),
    "tag deleted": lambda relay: relay.project({
        "_type": "tag.deleted",
        "payload": {"tag_id": str(TAG_ID)},
    }),
}


class _Database:
    """Counts connections and answers every audience question with ``allowed``."""

    def __init__(self) -> None:
        self.allowed: set = set()
        self.failure: Exception | None = None
        self.opened = 0
        self.open = 0
        self.most_open = 0
        self.answering = asyncio.Event()
        self.answering.set()

    @asynccontextmanager
    async def session(self):
        self.opened += 1
        self.open += 1
        self.most_open = max(self.most_open, self.open)
        try:
            await self.answering.wait()
            yield self
        finally:
            self.open -= 1

    def answer(self, candidates) -> list:
        if self.failure is not None:
            raise self.failure
        return [user_id for user_id in candidates if user_id in self.allowed]


@pytest.fixture
def database(monkeypatch) -> _Database:
    async def filter_resource(*, candidate_user_ids, include_support, **_scope):
        assert include_support
        return database.answer(candidate_user_ids)

    async def active_roles(_organization_id, user_ids):
        return dict.fromkeys(database.answer(user_ids))

    database = _Database()
    monkeypatch.setattr(
        recipients,
        "ResourceAudienceResolver",
        lambda _session: SimpleNamespace(filter_resource=filter_resource, active_roles=active_roles),
    )
    return database


@pytest.mark.parametrize("event", EVENTS)
class TestSharedAuthorization:
    async def test_a_thousand_streams_take_one_connection_at_a_time(self, database, event) -> None:
        organization_id = generate_id()
        relays = [
            TagEventRelay(generate_id(), organization_id, database.session) for _ in range(1000)
        ]
        database.allowed = {relay.user_id for relay in relays[::2]}

        async def wake_up(index: int, relay: TagEventRelay):
            for _ in range(index % 7):
                await asyncio.sleep(0)
            return await EVENTS[event](relay)

        database.answering.clear()
        streams = [asyncio.create_task(wake_up(*stream)) for stream in enumerate(relays)]
        for _ in range(20):
            await asyncio.sleep(0)
        assert database.opened == 1
        database.answering.set()
        delivered = await asyncio.gather(*streams)

        assert [bool(sent) for sent in delivered] == [True, False] * 500
        assert database.most_open == 1
        # The streams that woke up first, then batches of 256.
        assert database.opened == 5

    async def test_a_failed_read_delivers_to_nobody_and_is_not_remembered(
        self, database, event
    ) -> None:
        organization_id = generate_id()
        relays = [TagEventRelay(generate_id(), organization_id, database.session) for _ in range(20)]
        database.allowed = {relay.user_id for relay in relays}
        database.failure = OSError("database unavailable")
        logged: list[str] = []
        sink = logger.add(lambda line: logged.append(line.record["message"]), level="WARNING")

        try:
            delivered = await asyncio.gather(*(EVENTS[event](relay) for relay in relays))
        finally:
            logger.remove(sink)
        assert not any(delivered)
        assert logged == ["recipient authorization failed; dropping the event for 20 streams"]

        database.failure = None
        delivered = await asyncio.gather(*(EVENTS[event](relay) for relay in relays))
        assert all(delivered)

    async def test_streams_past_the_waiting_limit_miss_the_event(
        self, database, event, monkeypatch
    ) -> None:
        monkeypatch.setattr(batching, "MAX_PENDING_RECIPIENTS", 5)
        organization_id = generate_id()
        relays = [TagEventRelay(generate_id(), organization_id, database.session) for _ in range(20)]
        database.allowed = {relay.user_id for relay in relays}

        delivered = await asyncio.gather(*(EVENTS[event](relay) for relay in relays))

        assert [bool(sent) for sent in delivered] == [True] * 5 + [False] * 15

    async def test_a_revocation_between_two_events_is_honored(self, database, event) -> None:
        relay = TagEventRelay(generate_id(), generate_id(), database.session)
        database.allowed = {relay.user_id}
        assert await EVENTS[event](relay)

        database.allowed = set()
        assert not await EVENTS[event](relay)


async def test_an_unknown_content_type_reaches_nobody(database) -> None:
    relay = TagEventRelay(generate_id(), generate_id(), database.session)
    database.allowed = {relay.user_id}
    urn = f"urn:uniffy:content:HOLOGRAM:{generate_id()}"

    assert not await relay.allows_mention_state({"urn": urn, "changes": {"title": "N"}})
    assert not await relay.project({
        "_type": "tag.assignment.changed",
        "payload": {"content_urn": urn, "content_type": "HOLOGRAM", "added": [str(TAG_ID)]},
    })
    assert database.opened == 0
