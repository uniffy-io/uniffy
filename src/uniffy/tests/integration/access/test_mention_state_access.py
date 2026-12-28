"""Live event delivery uses each recipient's current PostgreSQL access."""

import asyncio
from collections.abc import AsyncGenerator, AsyncIterator
from contextlib import asynccontextmanager
from types import SimpleNamespace
from uuid import UUID

import pytest
import pytest_asyncio
from sqlalchemy import delete, update
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.models.login.organization_member import OrganizationMember
from uniffy.core.models.permissions.content_member import ContentMember
from uniffy.core.models.platform.support_session import SupportSession, SupportSessionState
from uniffy.core.models.tags.tag import Tag, TagAssignment
from uniffy.core.types import ContentType, generate_id
from uniffy.domains.notifications import recipients
from uniffy.domains.notifications.recipients import recipient_can_view, recipient_is_active_member
from uniffy.domains.notifications.tags import TagEventRelay
from uniffy.domains.permissions.access import (
    ResourceAccessPurpose,
    ResourceAccessResolver,
    ResourceAudienceResolver,
    ResourceKey,
)
from uniffy.infrastructure.database import open_session
from uniffy.tests.integration.access.audience_content import (
    CONTENT,
    MEMBERS,
    Cast,
    cast_for,
    discard_content,
)

pytestmark = pytest.mark.asyncio(loop_scope="session")


@pytest.fixture(autouse=True)
def failed_reads_surface(monkeypatch: pytest.MonkeyPatch) -> None:
    """A broken query denies everyone, which must not pass for an item nobody may view."""

    def reraise(_user_ids: list[UUID]) -> None:
        raise  # noqa: PLE0704 - called while the failed read is being handled

    monkeypatch.setattr(recipients, "_denied", reraise)


@pytest_asyncio.fixture(loop_scope="session")
async def cast(session: AsyncSession, access: SimpleNamespace) -> AsyncIterator[Cast]:
    try:
        yield await cast_for(session, access)
    finally:
        await discard_content(session, access.org_id)


async def _batched(cast: Cast, organization_id: UUID, key: ResourceKey) -> set[str]:
    allowed = await asyncio.gather(
        *(
            recipient_can_view(
                open_session, organization_id=organization_id, user_id=user_id, key=key
            )
            for user_id in cast.people.values()
        )
    )
    return {name for name, can_view in zip(cast.people, allowed, strict=True) if can_view}


async def _one_by_one(cast: Cast, organization_id: UUID, key: ResourceKey) -> set[str]:
    viewers = set()
    for name, user_id in cast.people.items():
        async with open_session() as session:
            decisions = await ResourceAccessResolver(session).resolve(
                actor_id=user_id,
                organization_id=organization_id,
                keys=[key],
                purpose=ResourceAccessPurpose.REFERENCE,
            )
        if decisions[key].can_view:
            viewers.add(name)
    return viewers


@pytest.mark.parametrize("content_type", list(ContentType))
async def test_waiting_recipients_get_the_decision_each_would_get_alone(
    cast: Cast, content_type: ContentType
) -> None:
    assert content_type in CONTENT, f"describe who can view {content_type.value} in CONTENT"
    items = await CONTENT[content_type](cast)
    await cast.session.commit()
    assert items

    for item in items:
        batched = await _batched(cast, cast.org_id, item.key)
        assert batched == item.viewers, item.name
        assert batched == await _one_by_one(cast, cast.org_id, item.key), item.name

        elsewhere = await _batched(cast, cast.other_org_id, item.key)
        assert elsewhere == item.elsewhere, item.name
        assert elsewhere == await _one_by_one(cast, cast.other_org_id, item.key), item.name


async def test_other_audiences_never_reach_a_support_operator(cast: Cast) -> None:
    """Mail and notifications address members; a SupportSession only opens content to look at."""
    (shared, *_) = await CONTENT[ContentType.NOTE](cast)
    await cast.session.commit()

    async with open_session() as session:
        audience = await ResourceAudienceResolver(session).filter_resource(
            organization_id=cast.org_id,
            key=shared.key,
            candidate_user_ids=cast.people.values(),
        )

    assert {name for name, user_id in cast.people.items() if user_id in audience} == (
        shared.viewers - {"support"}
    )


async def test_type_only_tombstone_reaches_exactly_the_active_members(cast: Cast) -> None:
    payload = {
        "urn": f"urn:uniffy:content:NOTE:{generate_id()}",
        "changes": {"urn_status": "DELETED"},
    }
    relays = {
        name: TagEventRelay(user_id, cast.org_id, open_session)
        for name, user_id in cast.people.items()
    }

    allowed = await asyncio.gather(
        *(relay.allows_mention_state(payload) for relay in relays.values())
    )

    assert {name for name, ok in zip(relays, allowed, strict=True) if ok} == MEMBERS
    async with open_session() as session:
        for name, user_id in cast.people.items():
            subject = await ResourceAccessResolver(session).subject(
                actor_id=user_id, organization_id=cast.org_id
            )
            assert subject.is_active_member is (name in MEMBERS)


async def test_private_update_reaches_owner_but_not_peer(session, access) -> None:
    urn = f"urn:uniffy:content:NOTE:{access.private_note_id}"
    payload = {"urn": urn, "changes": {"title": "private update"}}

    assert (
        await TagEventRelay(access.peer_id, access.org_id, open_session).allows_mention_state(
            payload
        )
        is False
    )
    assert (
        await TagEventRelay(
            access.member_id,
            access.org_id,
            open_session,
        ).allows_mention_state(payload)
        is True
    )


async def test_many_streams_share_the_connection_that_authorizes_one_event(
    session: AsyncSession, access: SimpleNamespace
) -> None:
    opened = 0

    @asynccontextmanager
    async def counted() -> AsyncGenerator[AsyncSession]:
        nonlocal opened
        opened += 1
        async with open_session() as db:
            yield db

    tag = Tag(organization_id=access.org_id, name="shared", slug="shared")
    session.add(tag)
    await session.flush()
    session.add(
        TagAssignment(
            tag_id=tag.id,
            content_urn=f"urn:uniffy:content:NOTE:{access.shared_note_id}",
            content_type=ContentType.NOTE.value,
        )
    )
    await session.commit()
    note_urn = f"urn:uniffy:content:NOTE:{access.shared_note_id}"
    tag_urn = f"urn:uniffy:content:TAG:{tag.id}"
    relays = [
        TagEventRelay(user_id, access.org_id, counted)
        for user_id in access.user_ids
        for _stream in range(40)
    ]
    readers = {access.member_id, access.peer_id}
    members = readers | {access.owner_id, access.admin_id}

    async def reached(deliver) -> set[UUID]:
        nonlocal opened
        opened = 0
        delivered = await asyncio.gather(*(deliver(relay) for relay in relays))
        assert opened == 1
        return {relay.user_id for relay, sent in zip(relays, delivered, strict=True) if sent}

    assert readers == await reached(
        lambda relay: relay.allows_mention_state({"urn": note_urn, "changes": {"title": "New"}})
    )
    assert members == await reached(
        lambda relay: relay.allows_mention_state({
            "urn": note_urn,
            "changes": {"urn_status": "DELETED"},
        })
    )
    assert readers == await reached(
        lambda relay: relay.project({
            "_type": "tag.assignment.changed",
            "payload": {
                "content_urn": note_urn,
                "content_type": ContentType.NOTE.value,
                "added": [str(tag.id)],
            },
        })
    )
    assert readers == await reached(
        lambda relay: relay.project({
            "_type": "tag.updated",
            "payload": {"tag": {"id": str(tag.id), "urn": tag_urn, "title": "shared"}},
        })
    )
    assert members == await reached(
        lambda relay: relay.project({"_type": "tag.deleted", "payload": {"tag_id": str(tag.id)}})
    )


async def test_an_event_after_a_committed_revocation_is_never_delivered(
    session: AsyncSession, cast: Cast
) -> None:
    (note, *_) = await CONTENT[ContentType.NOTE](cast)
    await session.commit()

    async def viewers() -> set[str]:
        return await _batched(cast, cast.org_id, note.key)

    assert await viewers() == {"owner", "granted", "grouped", "support"}

    await session.execute(
        delete(ContentMember).where(
            ContentMember.content_id == note.key.content_id,
            ContentMember.subject_id == cast.people["granted"],
        )
    )
    await session.commit()
    assert await viewers() == {"owner", "grouped", "support"}

    await session.execute(
        update(SupportSession)
        .where(SupportSession.support_user_id == cast.people["support"])
        .values(state=SupportSessionState.REVOKED)
    )
    await session.commit()
    assert await viewers() == {"owner", "grouped"}

    await session.execute(
        update(OrganizationMember)
        .where(
            OrganizationMember.organization_id == cast.org_id,
            OrganizationMember.user_id == cast.owner,
        )
        .values(is_active=False)
    )
    await session.commit()
    assert await viewers() == {"grouped"}
    assert not await recipient_is_active_member(
        open_session, organization_id=cast.org_id, user_id=cast.owner
    )
