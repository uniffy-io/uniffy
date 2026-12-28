"""A tag is visible exactly where its content is, on every tag read path.

Each tagged item carries its own tag plus one shared tag, and every path is asserted on the
rows it returns: the visible set, candidate checks, paged lists, suggest, get and the explorer.
"""

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace as NS

import pytest
import pytest_asyncio

from uniffy.core.auth.permissions.visible_sets import compute_visible_tag_ids, filter_tag_viewers
from uniffy.core.errors import NotFoundError
from uniffy.core.models.chat.channel import ChannelType, ChatChannel
from uniffy.core.models.chat.channel_member import ChatChannelMember
from uniffy.core.models.login.user import User
from uniffy.core.models.platform.support_session import (
    SupportSession,
    SupportSessionScope,
    SupportSessionState,
)
from uniffy.core.models.projects.project import Project
from uniffy.core.models.projects.task import Task
from uniffy.core.models.tags.tag import Tag, TagAssignment
from uniffy.core.types import AccessMode, ContentRole, ContentType, SubjectType, generate_id
from uniffy.domains.tags.reader import TagReader, TagSort

pytestmark = pytest.mark.asyncio(loop_scope="session")

ACTORS = ["member", "peer", "admin", "owner", "support", "ghost", "outsider"]
MEMBERS = {"member", "peer", "admin", "owner"}
# Org owners and admins moderate chat; a support session never reaches chat.
MODERATORS = {"admin", "owner"}

VIEWERS = {
    "private-note": {"member", "support"},
    "shared-note": {"member", "peer", "support"},
    "org-note": MEMBERS | {"support"},
    "blocked-note": MEMBERS - {"peer"} | {"support"},
    "admin-note": {"admin", "support"},
    "group-note": {"member", "peer", "support"},
    "private-task": {"member", "support"},
    "open-task": MEMBERS | {"support"},
    "public-channel": MEMBERS,
    "private-channel": {"member"} | MODERATORS,
    "self-conversation": {"member"},
    "deleted-channel": set(),
}
SHARED_TAG = "everything"
PEER_TAG = "peer-own"


def _urn(content_type: ContentType, content_id) -> str:
    return f"urn:uniffy:content:{content_type.value}:{content_id}"


def _channel(access: NS, channel_type: ChannelType, **flags) -> ChatChannel:
    suffix = generate_id().hex[-12:]
    return ChatChannel(
        organization_id=access.org_id,
        owner_id=access.member_id,
        name=f"room-{suffix}",
        slug=f"room-{suffix}",
        channel_type=channel_type,
        **flags,
    )


def _project(access: NS, access_mode: AccessMode, baseline_role=None) -> Project:
    return Project(
        organization_id=access.org_id,
        owner_id=access.member_id,
        name=f"Tagged {access_mode.value}",
        access_mode=access_mode,
        baseline_role=baseline_role,
        slug=f"tagged-{generate_id().hex[-12:]}",
    )


@pytest_asyncio.fixture(loop_scope="session")
async def tagged(session, access) -> NS:
    support = User(
        email=f"tags-support-{generate_id().hex[-12:]}@test.local",
        username=f"tags-support-{generate_id().hex[-12:]}",
        full_name="Support Tester",
        hashed_password="x",
        is_system_admin=True,
    )
    private_project = _project(access, AccessMode.OWNER_ONLY)
    open_project = _project(access, AccessMode.OPEN_TO_ORG, ContentRole.VIEWER)
    channels = {
        "public-channel": _channel(access, ChannelType.PUBLIC),
        "private-channel": _channel(access, ChannelType.PRIVATE),
        "self-conversation": _channel(access, ChannelType.PRIVATE, is_self_dm=True),
        "deleted-channel": _channel(access, ChannelType.PUBLIC, is_deleted=True),
    }
    session.add_all([support, private_project, open_project, *channels.values()])
    await session.flush()
    access.user_ids.append(support.id)
    now = datetime.now(UTC)
    tasks = {
        "private-task": Task(
            organization_id=access.org_id,
            owner_id=access.member_id,
            project_id=private_project.id,
            title="Private task",
            number=1,
        ),
        "open-task": Task(
            organization_id=access.org_id,
            owner_id=access.member_id,
            project_id=open_project.id,
            title="Open task",
            number=1,
        ),
    }
    session.add_all([
        *tasks.values(),
        SupportSession(
            organization_id=access.org_id,
            support_user_id=support.id,
            requested_by_user_id=support.id,
            granted_by_user_id=access.owner_id,
            reason="Tag visibility test",
            scope=SupportSessionScope.READ_ONLY,
            state=SupportSessionState.ACTIVE,
            requested_at=now,
            granted_at=now,
            expires_at=now + timedelta(minutes=10),
        ),
        *(
            ChatChannelMember(
                channel_id=channel.id,
                subject_type=SubjectType.USER,
                subject_id=access.member_id,
                user_id=access.member_id,
            )
            for channel in channels.values()
        ),
    ])
    await session.flush()

    urns = {
        "private-note": _urn(ContentType.NOTE, access.private_note_id),
        "shared-note": _urn(ContentType.NOTE, access.shared_note_id),
        "org-note": _urn(ContentType.NOTE, access.org_note_id),
        "blocked-note": _urn(ContentType.NOTE, access.blocked_note_id),
        "admin-note": _urn(ContentType.NOTE, access.admin_note_id),
        "group-note": _urn(ContentType.NOTE, access.group_note_id),
        **{name: _urn(ContentType.TASK, task.id) for name, task in tasks.items()},
        **{name: _urn(ContentType.CHAT, channel.id) for name, channel in channels.items()},
    }
    tags = {
        name: Tag(organization_id=access.org_id, name=name, slug=name)
        for name in [*VIEWERS, SHARED_TAG]
    }
    tags[PEER_TAG] = Tag(
        organization_id=access.org_id, name=PEER_TAG, slug=PEER_TAG, created_by=access.peer_id
    )
    session.add_all(tags.values())
    await session.flush()
    for name, urn in urns.items():
        content_type = urn.split(":")[3]
        session.add_all([
            TagAssignment(tag_id=tags[name].id, content_urn=urn, content_type=content_type),
            TagAssignment(tag_id=tags[SHARED_TAG].id, content_urn=urn, content_type=content_type),
        ])
    await session.commit()

    actors = {
        "member": access.member_id,
        "peer": access.peer_id,
        "admin": access.admin_id,
        "owner": access.owner_id,
        "support": support.id,
        "ghost": access.ghost_id,
        "outsider": access.outsider_id,
    }
    return NS(
        org_id=access.org_id, actors=actors, tags={n: t.id for n, t in tags.items()}, urns=urns
    )


def _visible_items(actor: str) -> set[str]:
    return {item for item, viewers in VIEWERS.items() if actor in viewers}


def _visible_tags(tagged: NS, actor: str) -> set:
    names = _visible_items(actor)
    if names:
        names.add(SHARED_TAG)
    if actor == "peer":
        names.add(PEER_TAG)
    return {tagged.tags[name] for name in names}


@pytest.mark.parametrize("actor", ACTORS)
async def test_the_visible_set_follows_the_tagged_content(session, tagged, actor) -> None:
    visible = await compute_visible_tag_ids(
        session, user_id=tagged.actors[actor], organization_id=tagged.org_id
    )

    assert visible == _visible_tags(tagged, actor)


@pytest.mark.parametrize("actor", ACTORS)
async def test_candidates_narrow_the_visible_set(session, tagged, actor) -> None:
    candidates = {tagged.tags[name] for name in list(tagged.tags)[::2]} | {generate_id()}

    visible = await compute_visible_tag_ids(
        session,
        user_id=tagged.actors[actor],
        organization_id=tagged.org_id,
        candidate_tag_ids=candidates,
    )

    assert visible == _visible_tags(tagged, actor) & candidates


async def test_the_audience_of_a_tag_is_every_member_who_sees_it(session, tagged) -> None:
    for name, tag_id in tagged.tags.items():
        viewers = await filter_tag_viewers(
            session,
            organization_id=tagged.org_id,
            tag_id=tag_id,
            member_ids=[tagged.actors[actor] for actor in MEMBERS],
        )

        expected = {
            tagged.actors[actor] for actor in MEMBERS if tag_id in _visible_tags(tagged, actor)
        }
        assert viewers == expected, name


@pytest.mark.parametrize("actor", ACTORS)
async def test_tag_pages_hold_exactly_the_visible_tags(session, tagged, actor) -> None:
    reader = TagReader(session)
    seen: list = []
    token = None
    while True:
        tags, _counts, token = await reader.list_tags(
            organization_id=tagged.org_id,
            sort=TagSort.ALPHA_ASC,
            page_size=4,
            page_token=token,
            actor_id=tagged.actors[actor],
        )
        seen.extend(tag.id for tag in tags)
        if token is None:
            break

    assert len(seen) == len(set(seen))
    assert set(seen) == _visible_tags(tagged, actor)


@pytest.mark.parametrize("actor", ACTORS)
async def test_suggest_and_get_hide_tags_the_actor_cannot_see(session, tagged, actor) -> None:
    reader = TagReader(session)
    user_id = tagged.actors[actor]
    visible = _visible_tags(tagged, actor)

    suggested = await reader.suggest(
        organization_id=tagged.org_id, prefix="pri", limit=50, actor_id=user_id
    )

    private = {tagged.tags[name] for name in ("private-note", "private-task", "private-channel")}
    assert {tag.id for tag in suggested} == private & visible
    for name, tag_id in tagged.tags.items():
        if tag_id in visible:
            found = await reader.get(
                organization_id=tagged.org_id, tag_or_slug=name, actor_id=user_id
            )
            assert found.id == tag_id
        else:
            with pytest.raises(NotFoundError):
                await reader.get(organization_id=tagged.org_id, tag_or_slug=name, actor_id=user_id)


@pytest.mark.parametrize("actor", ACTORS)
async def test_the_explorer_lists_only_content_the_actor_can_view(session, tagged, actor) -> None:
    reader = TagReader(session)
    user_id = tagged.actors[actor]
    expected = {tagged.urns[item] for item in _visible_items(actor)}
    if not expected:
        with pytest.raises(NotFoundError):
            await reader.list_content(
                organization_id=tagged.org_id, tag_or_slug=SHARED_TAG, actor_id=user_id
            )
        return

    seen: list[str] = []
    token = None
    while True:
        assignments, token = await reader.list_content(
            organization_id=tagged.org_id,
            tag_or_slug=SHARED_TAG,
            page_size=3,
            page_token=token,
            actor_id=user_id,
        )
        seen.extend(assignment.content_urn for assignment in assignments)
        if token is None:
            break

    assert len(seen) == len(set(seen))
    assert set(seen) == expected
