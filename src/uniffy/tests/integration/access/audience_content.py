"""One organization's people and, for every content type, items whose viewers are known by name."""

from collections.abc import Awaitable, Callable, Iterable
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any
from uuid import UUID

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.models.agents.agent import Agent
from uniffy.core.models.agents.cron_task import AgentCronTask
from uniffy.core.models.calendar.attendee import EventAttendee
from uniffy.core.models.calendar.calendar import Calendar
from uniffy.core.models.calendar.event import CalendarEvent
from uniffy.core.models.calls.call import Call, CallType
from uniffy.core.models.chat.agent_folder import ChatAgentFolder
from uniffy.core.models.chat.channel import ChannelType, ChatChannel
from uniffy.core.models.chat.channel_member import ChatChannelMember
from uniffy.core.models.chat.message import ChatMessage
from uniffy.core.models.files.attachment import Attachment
from uniffy.core.models.files.file import File
from uniffy.core.models.files.folder import Folder
from uniffy.core.models.login.group import Group, GroupKind
from uniffy.core.models.login.group_member import GroupMember
from uniffy.core.models.login.organization_member import OrganizationMember, OrganizationRole
from uniffy.core.models.login.user import User
from uniffy.core.models.notes.note import Note
from uniffy.core.models.permissions.content_member import ContentMember
from uniffy.core.models.permissions.domain_admin import DomainAdmin
from uniffy.core.models.platform.support_session import (
    SupportSession,
    SupportSessionScope,
    SupportSessionState,
)
from uniffy.core.models.projects.project import Project
from uniffy.core.models.projects.task import Task
from uniffy.core.models.rooms.room import Room
from uniffy.core.models.tags.tag import Tag, TagAssignment
from uniffy.core.types import (
    AccessMode,
    ContentRole,
    ContentType,
    DomainType,
    RoomType,
    SubjectType,
    generate_id,
)
from uniffy.domains.permissions.access import ResourceKey

NOBODY: frozenset[str] = frozenset()
MEMBERS = frozenset({
    "org_owner",
    "org_admin",
    "chat_admin",
    "owner",
    "granted",
    "grouped",
    "blocked",
    "group_blocked",
    "plain",
})
MODERATORS = frozenset({"org_owner", "org_admin", "chat_admin"})
# Who an EXPLICIT_MEMBERS item reaches: grants, never org or chat administration.
SHARED = frozenset({"owner", "granted", "grouped", "support"})
OPEN = MEMBERS - {"blocked", "group_blocked"} | {"support"}

_STRANGERS = ("deactivated", "disabled", "outsider", "support", "lapsed_support", "operator")


@dataclass
class Cast:
    session: AsyncSession
    org_id: UUID
    other_org_id: UUID
    people: dict[str, UUID]
    readers_id: UUID
    muted_id: UUID
    _numbers: Iterable[int] = field(default_factory=lambda: iter(range(1, 1000)))

    @property
    def owner(self) -> UUID:
        return self.people["owner"]

    async def add[T](self, row: T) -> T:
        self.session.add(row)
        await self.session.flush()
        return row

    async def share(self, content_type: ContentType, content_id: UUID) -> None:
        """Every kind of grant, two of which must confer nothing: expired and non-member."""
        expired = datetime.now(UTC) - timedelta(minutes=1)
        subjects = [
            (SubjectType.USER, self.people["granted"], ContentRole.VIEWER, None),
            (SubjectType.GROUP, self.readers_id, ContentRole.EDITOR, None),
            (SubjectType.USER, self.people["blocked"], ContentRole.BLOCKED, None),
            (SubjectType.GROUP, self.muted_id, ContentRole.BLOCKED, None),
            (SubjectType.USER, self.people["group_blocked"], ContentRole.EDITOR, None),
            (SubjectType.USER, self.people["plain"], ContentRole.EDITOR, expired),
            (SubjectType.USER, self.people["deactivated"], ContentRole.EDITOR, None),
            (SubjectType.USER, self.people["disabled"], ContentRole.EDITOR, None),
            (SubjectType.USER, self.people["outsider"], ContentRole.EDITOR, None),
            (SubjectType.USER, self.people["operator"], ContentRole.EDITOR, None),
        ]
        self.session.add_all([
            ContentMember(
                organization_id=self.org_id,
                content_type=content_type,
                content_id=content_id,
                subject_type=subject_type,
                subject_id=subject_id,
                role=role,
                expires_at=expires_at,
                added_by_user_id=self.owner,
            )
            for subject_type, subject_id, role, expires_at in subjects
        ])
        await self.session.flush()

    def number(self) -> int:
        return next(self._numbers)


@dataclass(frozen=True)
class Item:
    name: str
    key: ResourceKey
    viewers: frozenset[str]
    # Who views the same id through the other organization.
    elsewhere: frozenset[str] = NOBODY


async def cast_for(session: AsyncSession, access: SimpleNamespace) -> Cast:
    suffix = generate_id().hex[-12:]

    def user(name: str, **flags: Any) -> User:
        return User(
            email=f"audience-{name}-{suffix}@test.local",
            username=f"audience-{name}-{suffix}",
            full_name=f"{name} Tester",
            hashed_password="x",
            **flags,
        )

    added = {
        name: user(name)
        for name in ("chat_admin", "granted", "grouped", "blocked", "group_blocked", "plain")
    }
    added["disabled"] = user("disabled", is_active=False)
    for name in ("support", "lapsed_support", "operator"):
        added[name] = user(name, is_system_admin=True)
    session.add_all(added.values())
    await session.flush()
    access.user_ids.extend(row.id for row in added.values())
    people = {
        "org_owner": access.owner_id,
        "org_admin": access.admin_id,
        "owner": access.member_id,
        "deactivated": access.ghost_id,
        "outsider": access.outsider_id,
        **{name: row.id for name, row in added.items()},
    }
    assert people.keys() == MEMBERS | set(_STRANGERS)

    groups = {
        name: Group(
            organization_id=access.org_id,
            name=f"{name} {suffix}",
            slug=f"{name}-{suffix}",
            kind=GroupKind.ACCESS,
            created_by_user_id=access.owner_id,
        )
        for name in ("audience-readers", "audience-muted")
    }
    session.add_all(groups.values())
    await session.flush()
    readers, muted = groups.values()
    now = datetime.now(UTC)

    def support(name: str, expires_at: datetime) -> SupportSession:
        return SupportSession(
            organization_id=access.org_id,
            support_user_id=people[name],
            requested_by_user_id=people[name],
            granted_by_user_id=access.owner_id,
            reason="Audience test",
            scope=SupportSessionScope.READ_ONLY,
            state=SupportSessionState.ACTIVE,
            requested_at=now,
            granted_at=now,
            expires_at=expires_at,
        )

    session.add_all([
        *(
            OrganizationMember(
                user_id=people[name], organization_id=access.org_id, role=OrganizationRole.MEMBER
            )
            for name in (
                "chat_admin",
                "granted",
                "grouped",
                "blocked",
                "group_blocked",
                "plain",
                "disabled",
            )
        ),
        GroupMember(group_id=readers.id, user_id=people["grouped"]),
        GroupMember(group_id=readers.id, user_id=people["deactivated"]),
        # An inactive group membership passes on neither the grant nor the block.
        GroupMember(group_id=readers.id, user_id=people["plain"], is_active=False),
        GroupMember(group_id=muted.id, user_id=people["granted"], is_active=False),
        GroupMember(group_id=muted.id, user_id=people["group_blocked"]),
        DomainAdmin(
            organization_id=access.org_id,
            user_id=people["chat_admin"],
            domain=DomainType.CHAT,
            granted_by=access.owner_id,
        ),
        support("support", now + timedelta(minutes=10)),
        # Still ACTIVE because the sweep that expires sessions has not run yet.
        support("lapsed_support", now - timedelta(seconds=1)),
    ])
    await session.commit()
    return Cast(
        session=session,
        org_id=access.org_id,
        other_org_id=access.other_org_id,
        people=people,
        readers_id=readers.id,
        muted_id=muted.id,
    )


async def discard_content(session: AsyncSession, organization_id: UUID) -> None:
    """Remove what the shared organization teardown does not know about."""
    await session.rollback()
    channels = select(ChatChannel.id).where(ChatChannel.organization_id == organization_id)
    await session.execute(delete(ChatMessage).where(ChatMessage.channel_id.in_(channels)))
    for model in (Call, Attachment, File, AgentCronTask, Agent, Room):
        await session.execute(delete(model).where(model.organization_id == organization_id))
    await session.commit()


def _policy(access_mode: AccessMode) -> dict[str, Any]:
    baseline = ContentRole.VIEWER if access_mode == AccessMode.OPEN_TO_ORG else None
    return {"access_mode": access_mode, "baseline_role": baseline}


def _slug() -> str:
    return f"aud-{generate_id().hex[-12:]}"


def _note(cast: Cast, **values: Any) -> Note:
    return Note(
        organization_id=cast.org_id, owner_id=cast.owner, title="Note", slug=_slug(), **values
    )


def _file(cast: Cast, **values: Any) -> File:
    return File(
        organization_id=cast.org_id,
        owner_id=cast.owner,
        filename="plan.pdf",
        original_filename="plan.pdf",
        mime_type="application/pdf",
        size_bytes=1,
        storage_key=_slug(),
        storage_bucket="test",
        **values,
    )


def _folder(cast: Cast, **values: Any) -> Folder:
    return Folder(organization_id=cast.org_id, owner_id=cast.owner, name=_slug(), **values)


def _project(cast: Cast, **values: Any) -> Project:
    return Project(
        organization_id=cast.org_id, owner_id=cast.owner, name="Project", slug=_slug(), **values
    )


def _agent(cast: Cast, **values: Any) -> Agent:
    return Agent(organization_id=cast.org_id, owner_id=cast.owner, name=_slug(), **values)


def _room(cast: Cast, **values: Any) -> Room:
    return Room(
        organization_id=cast.org_id,
        owner_id=cast.owner,
        name=_slug(),
        room_type=RoomType.MEETING_ROOM,
        **values,
    )


def _calendar(cast: Cast, **values: Any) -> Calendar:
    return Calendar(organization_id=cast.org_id, owner_id=cast.owner, name=_slug(), **values)


def _standard(
    content_type: ContentType, build: Callable[..., Any]
) -> Callable[[Cast], Awaitable[list[Item]]]:
    """The access-mode policy: shared with named people, open to all, trashed."""

    async def items(cast: Cast) -> list[Item]:
        rows = [
            ("shared", await cast.add(build(cast, **_policy(AccessMode.EXPLICIT_MEMBERS))), SHARED),
            ("open", await cast.add(build(cast, **_policy(AccessMode.OPEN_TO_ORG))), OPEN),
            (
                "trashed",
                await cast.add(build(cast, **_policy(AccessMode.OPEN_TO_ORG), is_deleted=True)),
                NOBODY,
            ),
        ]
        for _name, row, _viewers in rows:
            await cast.share(content_type, row.id)
        return [
            Item(name, ResourceKey(content_type, row.id), viewers) for name, row, viewers in rows
        ]

    return items


async def _files(cast: Cast) -> list[Item]:
    items = await _standard(ContentType.FILE, _file)(cast)
    note = await cast.add(_note(cast, **_policy(AccessMode.EXPLICIT_MEMBERS)))
    await cast.share(ContentType.NOTE, note.id)
    for name, viewers in (("attached", SHARED), ("attached, blocked itself", SHARED - {"granted"})):
        copy = await cast.add(_file(cast, access_mode=AccessMode.OWNER_ONLY))
        cast.session.add(
            Attachment(
                organization_id=cast.org_id,
                file_id=copy.id,
                content_type=ContentType.NOTE,
                content_id=note.id,
                attached_by_user_id=cast.owner,
            )
        )
        if viewers != SHARED:
            cast.session.add(
                ContentMember(
                    organization_id=cast.org_id,
                    content_type=ContentType.FILE,
                    content_id=copy.id,
                    subject_type=SubjectType.USER,
                    subject_id=cast.people["granted"],
                    role=ContentRole.BLOCKED,
                    added_by_user_id=cast.owner,
                )
            )
        items.append(Item(name, ResourceKey(ContentType.FILE, copy.id), viewers))
    # A file reached through a file it hangs on, whose own attachment does not carry further.
    chained = await cast.add(_file(cast, access_mode=AccessMode.OWNER_ONLY))
    cast.session.add(
        Attachment(
            organization_id=cast.org_id,
            file_id=chained.id,
            content_type=ContentType.FILE,
            content_id=items[-1].key.content_id,
            attached_by_user_id=cast.owner,
        )
    )
    items.append(
        Item(
            "attached to an attachment",
            ResourceKey(ContentType.FILE, chained.id),
            frozenset({"owner", "support"}),
        )
    )
    return items


async def _tasks(cast: Cast) -> list[Item]:
    items = []
    for project in await _standard(ContentType.PROJECT, _project)(cast):
        for name, deleted in ((project.name, False), (f"{project.name}, task trashed", True)):
            task = await cast.add(
                Task(
                    organization_id=cast.org_id,
                    owner_id=cast.owner,
                    project_id=project.key.content_id,
                    title="Task",
                    number=cast.number(),
                    is_deleted=deleted,
                )
            )
            items.append(
                Item(
                    name,
                    ResourceKey(ContentType.TASK, task.id),
                    NOBODY if deleted else project.viewers,
                )
            )
    return items


async def _cron_tasks(cast: Cast) -> list[Item]:
    agent = await cast.add(_agent(cast, access_mode=AccessMode.OWNER_ONLY))

    def build(cast: Cast, **values: Any) -> AgentCronTask:
        return AgentCronTask(
            organization_id=cast.org_id,
            owner_id=cast.owner,
            agent_id=agent.id,
            execution_user_id=cast.owner,
            name="Digest",
            prompt="Summarize",
            cron_expression="0 9 * * *",
            is_enabled=False,
            **values,
        )

    return await _standard(ContentType.AGENT_CRON_TASK, build)(cast)


async def _events(cast: Cast) -> list[Item]:
    private = await cast.add(_calendar(cast, access_mode=AccessMode.OWNER_ONLY))
    shared = await cast.add(_calendar(cast, **_policy(AccessMode.EXPLICIT_MEMBERS)))
    await cast.share(ContentType.CALENDAR, shared.id)
    now = datetime.now(UTC)

    def build(cast: Cast, calendar: Calendar = private, **values: Any) -> CalendarEvent:
        return CalendarEvent(
            organization_id=cast.org_id,
            organizer_id=cast.owner,
            calendar_id=calendar.id,
            title="Event",
            start_time=now,
            end_time=now + timedelta(hours=1),
            **values,
        )

    items = await _standard(ContentType.CALENDAR_EVENT, build)(cast)
    attended = await cast.add(build(cast, access_mode=AccessMode.OWNER_ONLY))
    cast.session.add_all([
        *(
            EventAttendee(event_id=attended.id, user_id=cast.people[name])
            for name in ("plain", "blocked", "deactivated", "outsider")
        ),
        ContentMember(
            organization_id=cast.org_id,
            content_type=ContentType.CALENDAR_EVENT,
            content_id=attended.id,
            subject_type=SubjectType.USER,
            subject_id=cast.people["blocked"],
            role=ContentRole.BLOCKED,
            added_by_user_id=cast.owner,
        ),
    ])
    occurrence = await cast.add(
        build(cast, recurrence_id=attended.id, **_policy(AccessMode.OPEN_TO_ORG))
    )
    filed = await cast.add(build(cast, shared, access_mode=AccessMode.OWNER_ONLY))
    edited = await cast.add(build(cast, recurrence_id=attended.id))
    cast.session.add(EventAttendee(event_id=edited.id, user_id=cast.people["org_admin"]))
    cast.session.add_all([
        ContentMember(
            organization_id=cast.org_id,
            content_type=ContentType.CALENDAR_EVENT,
            content_id=edited.id,
            subject_type=SubjectType.USER,
            subject_id=cast.people[name],
            role=role,
            added_by_user_id=cast.owner,
        )
        for name, role in (
            ("granted", ContentRole.VIEWER),
            ("blocked", ContentRole.VIEWER),
            ("plain", ContentRole.BLOCKED),
            ("outsider", ContentRole.VIEWER),
        )
    ])
    invited = frozenset({"owner", "plain", "support"})
    return [
        *items,
        Item("attended", ResourceKey(ContentType.CALENDAR_EVENT, attended.id), invited),
        Item(
            "occurrence of attended",
            ResourceKey(ContentType.CALENDAR_EVENT, occurrence.id),
            invited,
        ),
        Item(
            "occurrence with people of its own",
            ResourceKey(ContentType.CALENDAR_EVENT, edited.id),
            frozenset({"owner", "granted", "org_admin", "support"}),
        ),
        Item("filed on shared calendar", ResourceKey(ContentType.CALENDAR_EVENT, filed.id), SHARED),
    ]


@dataclass(frozen=True)
class _Conversation:
    name: str
    channel: ChatChannel
    viewers: frozenset[str]


async def _conversations(cast: Cast) -> list[_Conversation]:
    member_only = frozenset({"owner", "granted"}) | MODERATORS
    shapes: list[tuple[str, dict[str, Any], frozenset[str]]] = [
        ("private", {"channel_type": ChannelType.PRIVATE}, member_only),
        ("public", {"channel_type": ChannelType.PUBLIC}, MEMBERS),
        (
            "self",
            {"channel_type": ChannelType.PRIVATE, "is_self_dm": True},
            frozenset({"owner"}),
        ),
        ("agent", {"channel_type": ChannelType.DIRECT, "is_agent_dm": True}, member_only),
        ("deleted", {"channel_type": ChannelType.PUBLIC, "is_deleted": True}, NOBODY),
    ]
    conversations = []
    for name, values, viewers in shapes:
        channel = await cast.add(
            ChatChannel(
                organization_id=cast.org_id, owner_id=cast.owner, name=name, slug=_slug(), **values
            )
        )
        cast.session.add_all([
            ChatChannelMember(
                channel_id=channel.id,
                subject_type=SubjectType.USER,
                subject_id=cast.people[person],
                user_id=cast.people[person],
            )
            for person in ("owner", "granted", "deactivated", "disabled", "outsider", "operator")
        ])
        conversations.append(_Conversation(name, channel, viewers))
    return conversations


async def _channels(cast: Cast) -> list[Item]:
    return [
        Item(
            chat.name,
            ResourceKey(ContentType.CHAT, chat.channel.id),
            NOBODY if chat.channel.is_agent_dm else chat.viewers,
        )
        for chat in await _conversations(cast)
    ]


async def _agent_chats(cast: Cast) -> list[Item]:
    return [
        Item(
            chat.name,
            ResourceKey(ContentType.AGENT_CHAT, chat.channel.id),
            chat.viewers if chat.channel.is_agent_dm else NOBODY,
        )
        for chat in await _conversations(cast)
    ]


async def _messages(cast: Cast) -> list[Item]:
    items = []
    for chat in await _conversations(cast):
        for deleted in (False, True):
            message = await cast.add(
                ChatMessage(
                    channel_id=chat.channel.id,
                    sender_id=cast.owner,
                    content="Hello",
                    is_deleted=deleted,
                )
            )
            items.append(
                Item(
                    f"{chat.name}, message deleted" if deleted else chat.name,
                    ResourceKey(ContentType.CHAT_MESSAGE, message.id),
                    NOBODY if deleted else chat.viewers,
                )
            )
    return items


async def _calls(cast: Cast) -> list[Item]:
    items = []
    for chat in await _conversations(cast):
        call = await cast.add(
            Call(
                organization_id=cast.org_id,
                channel_id=chat.channel.id,
                call_type=CallType.CHANNEL,
                initiator_user_id=cast.owner,
                host_user_id=cast.owner,
                livekit_room_name=_slug(),
                search_pending=False,
            )
        )
        items.append(
            Item(
                chat.name,
                ResourceKey(ContentType.CALL, call.id),
                NOBODY if chat.channel.is_agent_dm else chat.viewers,
            )
        )
    return items


async def _users(cast: Cast) -> list[Item]:
    viewers = {
        "plain": MEMBERS,
        "org_owner": MEMBERS,
        "deactivated": NOBODY,
        "disabled": NOBODY,
        "outsider": NOBODY,
        "support": NOBODY,
    }
    return [
        Item(
            name,
            ResourceKey(ContentType.USER, cast.people[name]),
            seen_by,
            elsewhere=frozenset({"outsider"}) if name == "outsider" else NOBODY,
        )
        for name, seen_by in viewers.items()
    ]


async def _teams(cast: Cast) -> list[Item]:
    team = await cast.add(
        Group(
            organization_id=cast.org_id,
            name=_slug(),
            slug=_slug(),
            kind=GroupKind.TEAM,
            created_by_user_id=cast.owner,
        )
    )
    return [
        Item("team", ResourceKey(ContentType.TEAM, team.id), MEMBERS),
        Item("access group", ResourceKey(ContentType.TEAM, cast.readers_id), NOBODY),
    ]


async def _tags(cast: Cast) -> list[Item]:
    """One tag on each taggable item, and one its creator has not used yet."""
    names = {
        ContentType.NOTE: {"shared", "open"},
        ContentType.FILE: {"shared"},
        ContentType.FOLDER: {"shared"},
        ContentType.PROJECT: {"shared"},
        ContentType.TASK: {"shared"},
        ContentType.AGENT: {"shared"},
        ContentType.ROOM: {"shared"},
        ContentType.CALENDAR_EVENT: {"shared", "attended", "filed on shared calendar"},
        ContentType.CHAT: {"private", "public"},
    }
    tagged = [
        item
        for content_type, wanted in names.items()
        for item in await CONTENT[content_type](cast)
        if item.name in wanted
    ]
    items = []
    for item in tagged:
        content_type, content_id = item.key.content_type, item.key.content_id
        tag = await cast.add(Tag(organization_id=cast.org_id, name=_slug(), slug=_slug()))
        cast.session.add(
            TagAssignment(
                tag_id=tag.id,
                content_urn=f"urn:uniffy:content:{content_type.value}:{content_id}",
                content_type=content_type.value,
            )
        )
        items.append(
            Item(
                f"on {content_type.value} {item.name}",
                ResourceKey(ContentType.TAG, tag.id),
                # A tag reference resolves for members only.
                item.viewers - {"support"},
            )
        )
    unused = await cast.add(
        Tag(
            organization_id=cast.org_id,
            name=_slug(),
            slug=_slug(),
            created_by=cast.people["plain"],
        )
    )
    items.append(Item("unused", ResourceKey(ContentType.TAG, unused.id), frozenset({"plain"})))
    return items


async def _agent_folders(cast: Cast) -> list[Item]:
    items = []
    for name in ("owner", "plain", "deactivated"):
        folder = await cast.add(
            ChatAgentFolder(organization_id=cast.org_id, user_id=cast.people[name], name=_slug())
        )
        items.append(Item(name, ResourceKey(ContentType.AGENT_FOLDER, folder.id), MEMBERS & {name}))
    return items


async def _provider_keys(cast: Cast) -> list[Item]:
    # Keys carry no access policy, so no id of this type is ever viewable.
    return [Item("any", ResourceKey(ContentType.PROVIDER_KEY, generate_id()), NOBODY)]


CONTENT: dict[ContentType, Callable[[Cast], Awaitable[list[Item]]]] = {
    ContentType.NOTE: _standard(ContentType.NOTE, _note),
    ContentType.FILE: _files,
    ContentType.FOLDER: _standard(ContentType.FOLDER, _folder),
    ContentType.PROJECT: _standard(ContentType.PROJECT, _project),
    ContentType.AGENT: _standard(ContentType.AGENT, _agent),
    ContentType.ROOM: _standard(ContentType.ROOM, _room),
    ContentType.CALENDAR: _standard(ContentType.CALENDAR, _calendar),
    ContentType.TASK: _tasks,
    ContentType.AGENT_CRON_TASK: _cron_tasks,
    ContentType.CALENDAR_EVENT: _events,
    ContentType.CHAT: _channels,
    ContentType.AGENT_CHAT: _agent_chats,
    ContentType.CHAT_MESSAGE: _messages,
    ContentType.CALL: _calls,
    ContentType.USER: _users,
    ContentType.TEAM: _teams,
    ContentType.TAG: _tags,
    ContentType.AGENT_FOLDER: _agent_folders,
    ContentType.PROVIDER_KEY: _provider_keys,
}
