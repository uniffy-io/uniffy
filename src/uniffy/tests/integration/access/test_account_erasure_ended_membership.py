"""Someone who left an organization before erasing the account leaves their work with it."""

from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace as NS
from uuid import UUID

import pytest
import pytest_asyncio
from sqlalchemy import select, update

from uniffy.core.models.agents.agent import Agent
from uniffy.core.models.agents.cron_task import AgentCronTask
from uniffy.core.models.agents.message import AgentMessage, AgentMessageRole
from uniffy.core.models.agents.session import AgentSession, AgentSessionKind
from uniffy.core.models.calendar.calendar import Calendar
from uniffy.core.models.calendar.event import CalendarEvent
from uniffy.core.models.chat.channel import ChannelType, ChatChannel
from uniffy.core.models.chat.channel_member import ChannelRole, ChatChannelMember
from uniffy.core.models.chat.draft import ChatDraft
from uniffy.core.models.chat.message import ChatMessage, ChatMessageMetadataKey, SenderType
from uniffy.core.models.chat.message_revision import ChatMessageRevision
from uniffy.core.models.comments.comment import Comment, CommentAnchorType
from uniffy.core.models.comments.comment_reaction import CommentReaction
from uniffy.core.models.files.attachment import Attachment
from uniffy.core.models.files.file import ExtractionStatus, File
from uniffy.core.models.files.folder import Folder
from uniffy.core.models.login.organization import Organization
from uniffy.core.models.login.organization_member import OrganizationMember
from uniffy.core.models.login.user import User
from uniffy.core.models.notes.note import NodeType, Note
from uniffy.core.models.notifications.email_delivery import NotificationEmailDelivery
from uniffy.core.models.permissions.content_member import ContentMember
from uniffy.core.models.projects.project import Project
from uniffy.core.models.projects.task import Task
from uniffy.core.models.projects.view_config import (
    ProjectViewType,
    ProjectViewVisibility,
    ViewConfig,
)
from uniffy.core.models.rooms.booking import RoomBooking
from uniffy.core.models.rooms.room import Room
from uniffy.core.search.indexer import build_content_urn
from uniffy.core.types import (
    AccessMode,
    BookingStatus,
    ContentRole,
    ContentType,
    RoomType,
    SubjectType,
    generate_id,
)
from uniffy.core.users.erasure import (
    ERASED_DISPLAY_NAME,
    ErasureScope,
    ErasureServices,
    organization_erasers,
)
from uniffy.domains.organizations.purge import purge_organization
from uniffy.tests.integration.access.account_erasures import accounts as accounts
from uniffy.tests.integration.access.account_erasures import domain_erasers as domain_erasers
from uniffy.tests.integration.access.account_erasures import (
    erasure,
    load_user,
    schedule,
)
from uniffy.tests.integration.access.recording_search import recording_indexer
from uniffy.tests.integration.access.recording_storage import RecordingStorage

pytestmark = pytest.mark.asyncio(loop_scope="session")

_NAME = "Member Tester"
_PEER_NAME = "Peer Tester"
_WRITTEN = "written while they still worked here"
_FORWARD = ChatMessageMetadataKey.FORWARD.value
_SOON = (datetime.now(UTC) + timedelta(days=3)).replace(microsecond=0)
_TRASHED = {"is_deleted": True, "deleted_at": datetime.now(UTC)}
_SHARED = {"access_mode": AccessMode.EXPLICIT_MEMBERS}
_PRIVATE = {"access_mode": AccessMode.OWNER_ONLY}


@pytest_asyncio.fixture(loop_scope="session")
async def left(session, access) -> AsyncIterator[NS]:
    """The member left the organization; the account was locked when the erasure began."""
    await session.execute(
        update(OrganizationMember)
        .where(
            OrganizationMember.organization_id == access.org_id,
            OrganizationMember.user_id == access.member_id,
        )
        .values(is_active=False)
    )
    await session.execute(update(User).where(User.id == access.member_id).values(is_active=False))
    await session.commit()
    storage = RecordingStorage()
    mine = {"organization_id": access.org_id, "owner_id": access.member_id}
    try:
        yield NS(storage=storage, mine=mine)
    finally:
        await session.rollback()
        await session.execute(
            update(Organization)
            .where(Organization.id == access.org_id)
            .values(deleted_at=Organization.created_at)
        )
        await session.commit()
        await purge_organization(
            session,
            access.org_id,
            storage=RecordingStorage(),
            search_indexer=recording_indexer(),
            actor_user_id=None,
        )


async def _erase(session, access, left: NS) -> None:
    """Every domain eraser in run order, since one domain's rows hang on another's."""
    scope = ErasureScope(
        user_id=access.member_id,
        organization_id=access.org_id,
        organization_continues=True,
        delete_authored_content=False,
        membership_ended=True,
    )
    services = ErasureServices(search_indexer=recording_indexer(), storage=left.storage)
    for eraser in organization_erasers().values():
        await eraser(session, scope, services)
    await session.rollback()


async def _seed(session, *rows) -> None:
    for row in rows:
        session.add(row)
        await session.flush()
    await session.commit()


def _share(access, content_type: ContentType, content_id: UUID) -> ContentMember:
    return ContentMember(
        organization_id=access.org_id,
        content_type=content_type,
        content_id=content_id,
        subject_type=SubjectType.USER,
        subject_id=access.peer_id,
        role=ContentRole.VIEWER,
        added_by_user_id=access.member_id,
    )


async def _columns(session, *columns, ids: list[UUID]) -> dict[UUID, tuple]:
    """The named columns of the rows with these ids; a row that is gone is missing."""
    key = columns[0].class_.id
    rows = await session.execute(select(key, *columns).where(key.in_(ids)))
    return {row[0]: tuple(row[1:]) for row in rows.all()}


class TestNotes:
    async def test_notes_folders_and_trash_stay_and_a_shared_note_passes_on(
        self, session, access, left
    ) -> None:
        def note(title: str, **fields) -> Note:
            return Note(
                **left.mine,
                title=title,
                slug=f"left-{generate_id().hex[-10:]}",
                content=_WRITTEN,
                **{**_PRIVATE, **fields},
            )

        folder = note("Folder", node_type=NodeType.FOLDER)
        await _seed(session, folder)
        private = note("Private", parent_id=folder.id)
        canvas = note("Canvas", node_type=NodeType.CANVAS, canvas_content={"elements": [1]})
        trashed = note("Trashed", **_TRASHED)
        shared = note("Shared", **_SHARED)
        await _seed(session, private, canvas, trashed, shared)
        await _seed(session, _share(access, ContentType.NOTE, shared.id))
        ids = [folder.id, private.id, canvas.id, trashed.id, shared.id]

        await _erase(session, access, left)

        kept = await _columns(
            session,
            Note.owner_id,
            Note.parent_id,
            Note.is_deleted,
            Note.content,
            ids=[*ids, access.private_note_id],
        )
        member = access.member_id
        assert kept.pop(access.private_note_id)[0] == member
        assert kept == {
            folder.id: (member, None, False, _WRITTEN),
            private.id: (member, folder.id, False, _WRITTEN),
            canvas.id: (member, None, False, _WRITTEN),
            trashed.id: (member, None, True, _WRITTEN),
            shared.id: (access.peer_id, None, False, _WRITTEN),
        }


class TestFiles:
    async def test_files_folders_attachments_and_trash_stay_with_their_bytes(
        self, session, access, left
    ) -> None:
        def file(**fields) -> File:
            name = f"left-{generate_id().hex[-10:]}.txt"
            return File(
                **left.mine,
                filename=name,
                original_filename=name,
                mime_type="text/plain",
                size_bytes=10,
                storage_key=f"{access.org_id}/{access.member_id}/{name}",
                storage_bucket="erasure-test",
                extraction_status=ExtractionStatus.SKIPPED,
                **{**_PRIVATE, **fields},
            )

        folder = Folder(**left.mine, name="Drawer", **_PRIVATE)
        trashed_folder = Folder(**left.mine, name="Old drawer", **_PRIVATE, **_TRASHED)
        await _seed(session, folder, trashed_folder)
        private = file(folder_id=folder.id)
        trashed = file(**_TRASHED)
        shared = file(**_SHARED)
        attached = file()
        await _seed(session, private, trashed, shared, attached)
        await _seed(
            session,
            _share(access, ContentType.FILE, shared.id),
            Attachment(
                organization_id=access.org_id,
                file_id=attached.id,
                source_file_id=attached.id,
                content_type=ContentType.NOTE,
                content_id=generate_id(),
                attached_by_user_id=access.member_id,
            ),
        )

        await _erase(session, access, left)

        files = await _columns(
            session,
            File.owner_id,
            File.folder_id,
            File.is_deleted,
            ids=[private.id, trashed.id, shared.id, attached.id],
        )
        assert files == {
            private.id: (access.member_id, folder.id, False),
            trashed.id: (access.member_id, None, True),
            shared.id: (access.peer_id, None, False),
            attached.id: (access.member_id, None, False),
        }
        folders = await _columns(
            session, Folder.owner_id, Folder.is_deleted, ids=[folder.id, trashed_folder.id]
        )
        assert folders == {
            folder.id: (access.member_id, False),
            trashed_folder.id: (access.member_id, True),
        }
        assert left.storage.deleted == []


class TestProjects:
    async def test_projects_tasks_and_trash_stay_while_personal_views_go(
        self, session, access, left
    ) -> None:
        def project(slug: str, **fields) -> Project:
            return Project(**left.mine, name=f"Left {slug}", slug=slug, **{**_PRIVATE, **fields})

        def task(number: int, **fields) -> Task:
            return Task(
                **left.mine,
                project_id=private.id,
                title=f"Task {number}",
                description=_WRITTEN,
                number=number,
                **fields,
            )

        def view(visibility: ProjectViewVisibility) -> ViewConfig:
            return ViewConfig(
                **left.mine,
                id=f"view_{generate_id().hex[-12:]}",
                project_id=private.id,
                name="Mine",
                type=ProjectViewType.TABLE,
                visibility=visibility,
                definition={},
            )

        private, trashed, shared = project("LP"), project("LT", **_TRASHED), project("LS", **_SHARED)
        await _seed(session, private, trashed, shared)
        live_task, trashed_task = task(1), task(2, **_TRASHED)
        personal, common = view(ProjectViewVisibility.PERSONAL), view(ProjectViewVisibility.SHARED)
        await _seed(
            session,
            live_task,
            trashed_task,
            personal,
            common,
            _share(access, ContentType.PROJECT, shared.id),
        )
        views = [personal.id, common.id]

        await _erase(session, access, left)

        projects = await _columns(
            session, Project.owner_id, Project.is_deleted, ids=[private.id, trashed.id, shared.id]
        )
        assert projects == {
            private.id: (access.member_id, False),
            trashed.id: (access.member_id, True),
            shared.id: (access.peer_id, False),
        }
        tasks = await _columns(
            session, Task.is_deleted, Task.description, ids=[live_task.id, trashed_task.id]
        )
        assert tasks == {live_task.id: (False, _WRITTEN), trashed_task.id: (True, _WRITTEN)}
        assert list(await _columns(session, ViewConfig.name, ids=views)) == [common.id]


class TestComments:
    async def test_comments_keep_their_text_and_only_the_reactions_go(
        self, session, access, left
    ) -> None:
        def comment(content_id: UUID, **fields) -> Comment:
            return Comment(
                organization_id=access.org_id,
                content_type=ContentType.NOTE,
                content_id=content_id,
                author_id=access.member_id,
                body=_WRITTEN,
                anchor_type=CommentAnchorType.PAGE,
                **fields,
            )

        live = comment(access.admin_note_id)
        withdrawn = comment(access.admin_note_id, **_TRASHED)
        on_nothing = comment(generate_id())
        await _seed(session, live, withdrawn, on_nothing)
        await _seed(
            session,
            CommentReaction(comment_id=live.id, user_id=access.member_id, emoji="ok"),
            CommentReaction(comment_id=live.id, user_id=access.peer_id, emoji="ok"),
        )

        await _erase(session, access, left)

        kept = await _columns(
            session, Comment.is_deleted, Comment.body, ids=[live.id, withdrawn.id, on_nothing.id]
        )
        assert kept == {
            live.id: (False, _WRITTEN),
            withdrawn.id: (True, _WRITTEN),
            on_nothing.id: (False, _WRITTEN),
        }
        reactors = await session.scalars(
            select(CommentReaction.user_id).where(CommentReaction.comment_id == live.id)
        )
        assert reactors.all() == [access.peer_id]


class TestChat:
    async def _channel(self, session, access, left: NS, *others: UUID, **fields) -> ChatChannel:
        fields = {
            "name": f"left-{generate_id().hex[-10:]}",
            "channel_type": ChannelType.PRIVATE,
            **fields,
        }
        channel = ChatChannel(**left.mine, slug=f"left-{generate_id().hex[-10:]}", **fields)
        await _seed(session, channel)
        await _seed(
            session,
            *(
                ChatChannelMember(
                    channel_id=channel.id,
                    subject_type=SubjectType.USER,
                    subject_id=user_id,
                    user_id=user_id,
                    role=ChannelRole.OWNER if user_id == access.member_id else ChannelRole.MEMBER,
                )
                for user_id in (access.member_id, *others)
            ),
        )
        return channel

    async def _message(self, session, channel_id: UUID, sender_id: UUID, **fields) -> ChatMessage:
        message = ChatMessage(
            channel_id=channel_id,
            sender_id=sender_id,
            sender_type=SenderType.USER,
            content=_WRITTEN,
            **fields,
        )
        await _seed(session, message)
        return message

    async def test_channels_and_messages_stay_with_the_trash_and_every_earlier_version(
        self, session, access, left
    ) -> None:
        alone = await self._channel(session, access, left)
        trashed = await self._channel(session, access, left, access.peer_id, **_TRASHED)
        shared = await self._channel(session, access, left, access.peer_id)
        sent = await self._message(session, shared.id, access.member_id)
        withdrawn = await self._message(session, shared.id, access.member_id, **_TRASHED)
        unread = await self._message(session, alone.id, access.member_id)
        hidden = await self._message(session, trashed.id, access.member_id)
        revision = ChatMessageRevision(
            message_id=withdrawn.id,
            revision_no=1,
            content="first version",
            edited_by=access.member_id,
        )
        await _seed(session, revision)

        await _erase(session, access, left)

        channels = await _columns(
            session,
            ChatChannel.owner_id,
            ChatChannel.is_deleted,
            ids=[alone.id, trashed.id, shared.id],
        )
        assert channels == {
            alone.id: (access.member_id, False),
            trashed.id: (access.member_id, True),
            shared.id: (access.peer_id, False),
        }
        messages = await _columns(
            session,
            ChatMessage.is_deleted,
            ChatMessage.content,
            ids=[sent.id, withdrawn.id, unread.id, hidden.id],
        )
        assert messages == {
            sent.id: (False, _WRITTEN),
            withdrawn.id: (True, _WRITTEN),
            unread.id: (False, _WRITTEN),
            hidden.id: (False, _WRITTEN),
        }
        assert await _columns(session, ChatMessageRevision.content, ids=[revision.id]) == {
            revision.id: ("first version",)
        }

    async def test_a_conversation_stays_without_the_name_even_when_nobody_can_open_it(
        self, session, access, left
    ) -> None:
        conversation = await self._channel(
            session,
            access,
            left,
            name=f"{_NAME}, {_PEER_NAME}",
            channel_type=ChannelType.DIRECT,
        )
        message = await self._message(session, conversation.id, access.member_id)

        await _erase(session, access, left)

        ((name,),) = (await _columns(session, ChatChannel.name, ids=[conversation.id])).values()
        assert _NAME not in name
        assert ERASED_DISPLAY_NAME in name
        assert await _columns(session, ChatMessage.content, ids=[message.id]) == {
            message.id: (_WRITTEN,)
        }

    async def test_a_forwarded_copy_keeps_the_words_of_a_withdrawn_message(
        self, session, access, left
    ) -> None:
        channel = await self._channel(session, access, left, access.peer_id)
        source = await self._message(session, channel.id, access.member_id, **_TRASHED)
        snapshot = {
            "sender_id": str(access.member_id),
            "sender_type": SenderType.USER.value,
            "sender_name": _NAME,
            "content": _WRITTEN,
            "attachments": [],
        }
        forward = await self._message(
            session,
            channel.id,
            access.peer_id,
            message_metadata={
                _FORWARD: {
                    "message_id": str(source.id),
                    "channel_id": str(channel.id),
                    "channel_name": channel.name,
                    "snapshot": snapshot,
                }
            },
        )

        await _erase(session, access, left)

        ((metadata,),) = (
            await _columns(session, ChatMessage.message_metadata, ids=[forward.id])
        ).values()
        assert metadata[_FORWARD]["snapshot"] == {**snapshot, "sender_name": ERASED_DISPLAY_NAME}

    async def test_what_was_only_ever_theirs_goes(self, session, access, left) -> None:
        notes_to_self = await self._channel(
            session, access, left, channel_type=ChannelType.DIRECT, is_self_dm=True
        )
        with_agent = await self._channel(
            session, access, left, channel_type=ChannelType.DIRECT, is_agent_dm=True
        )
        shared = await self._channel(session, access, left, access.peer_id)
        messages = [
            (await self._message(session, channel.id, access.member_id)).id
            for channel in (notes_to_self, with_agent)
        ]

        await _erase(session, access, left)

        ids = [notes_to_self.id, with_agent.id, shared.id]
        assert list(await _columns(session, ChatChannel.name, ids=ids)) == [shared.id]
        assert await _columns(session, ChatMessage.content, ids=messages) == {}


class TestAgents:
    async def test_agents_automations_and_their_runs_stay_and_direct_conversations_go(
        self, session, access, left
    ) -> None:
        agent = Agent(**left.mine, name="Theirs", **_PRIVATE)
        await _seed(session, agent)

        def task(name: str, **fields) -> AgentCronTask:
            return AgentCronTask(
                **left.mine,
                agent_id=agent.id,
                execution_user_id=access.member_id,
                name=name,
                prompt=_WRITTEN,
                cron_expression="0 9 * * *",
                **{"is_enabled": False, **_PRIVATE, **fields},
            )

        live, trashed = task("Live", is_enabled=True), task("Trashed", **_TRASHED)
        sessions = {
            kind: AgentSession(
                organization_id=access.org_id,
                agent_id=agent.id,
                user_id=access.member_id,
                kind=kind,
            )
            for kind in AgentSessionKind
        }
        await _seed(session, live, trashed, *sessions.values())
        messages = {
            kind: AgentMessage(session_id=row.id, role=AgentMessageRole.USER, content=_WRITTEN)
            for kind, row in sessions.items()
        }
        await _seed(session, *messages.values())

        await _erase(session, access, left)

        assert await _columns(session, Agent.owner_id, Agent.is_deleted, ids=[agent.id]) == {
            agent.id: (access.owner_id, False)
        }
        tasks = await _columns(
            session,
            AgentCronTask.owner_id,
            AgentCronTask.is_deleted,
            AgentCronTask.is_enabled,
            AgentCronTask.prompt,
            ids=[live.id, trashed.id],
        )
        # A task runs with its owner's access, so the new one turns it on again on purpose.
        assert tasks == {
            live.id: (access.owner_id, False, False, _WRITTEN),
            trashed.id: (access.member_id, True, False, _WRITTEN),
        }
        kept = await _columns(
            session, AgentMessage.content, ids=[message.id for message in messages.values()]
        )
        assert set(kept) == {
            message.id for kind, message in messages.items() if kind is not AgentSessionKind.DIRECT
        }


class TestCalendar:
    async def test_calendars_events_and_trash_stay_and_nobody_is_told_of_a_cancellation(
        self, session, access, left
    ) -> None:
        def calendar(name: str, **fields) -> Calendar:
            return Calendar(**left.mine, name=name, **{**_PRIVATE, **fields})

        def event(on: Calendar, title: str, **fields) -> CalendarEvent:
            return CalendarEvent(
                organization_id=access.org_id,
                organizer_id=access.member_id,
                calendar_id=on.id,
                title=title,
                description=_WRITTEN,
                start_time=_SOON,
                end_time=_SOON + timedelta(hours=1),
                **_PRIVATE,
                **fields,
            )

        default = calendar("Default", is_default=True)
        trashed = calendar("Trashed", **_TRASHED)
        shared = calendar("Shared", **_SHARED)
        colleagues = Calendar(
            organization_id=access.org_id, owner_id=access.peer_id, name="Peer", **_PRIVATE
        )
        await _seed(session, default, trashed, shared, colleagues)
        events = {
            "on their own": event(default, "Review"),
            "withdrawn": event(default, "Old", **_TRASHED),
            "in the trash": event(trashed, "Gone"),
            "shared": event(shared, "Standup"),
            "at a colleague's": event(colleagues, "Lunch"),
        }
        await _seed(session, *events.values(), _share(access, ContentType.CALENDAR, shared.id))

        await _erase(session, access, left)

        calendars = await _columns(
            session,
            Calendar.owner_id,
            Calendar.is_deleted,
            ids=[default.id, trashed.id, shared.id],
        )
        assert calendars == {
            default.id: (access.member_id, False),
            trashed.id: (access.member_id, True),
            shared.id: (access.peer_id, False),
        }
        kept = await _columns(
            session,
            CalendarEvent.organizer_id,
            CalendarEvent.is_deleted,
            CalendarEvent.description,
            ids=[row.id for row in events.values()],
        )
        assert {label: kept.get(row.id) for label, row in events.items()} == {
            "on their own": (access.member_id, False, _WRITTEN),
            "withdrawn": (access.member_id, True, _WRITTEN),
            "in the trash": (access.member_id, False, _WRITTEN),
            "shared": (access.peer_id, False, _WRITTEN),
            "at a colleague's": (access.peer_id, False, _WRITTEN),
        }
        told = await session.scalars(
            select(NotificationEmailDelivery.id).where(
                NotificationEmailDelivery.organization_id == access.org_id
            )
        )
        assert told.all() == []


class TestRooms:
    async def test_rooms_trash_and_upcoming_bookings_stay(self, session, access, left) -> None:
        def room(name: str, **fields) -> Room:
            return Room(
                **left.mine, name=name, room_type=RoomType.MEETING_ROOM, **{**_PRIVATE, **fields}
            )

        private, trashed, shared = room("Den"), room("Closed", **_TRASHED), room("Hall", **_SHARED)
        await _seed(session, private, trashed, shared)
        booking = RoomBooking(
            room_id=shared.id,
            organization_id=access.org_id,
            user_id=access.member_id,
            title="Planning",
            start_time=_SOON,
            end_time=_SOON + timedelta(hours=1),
        )
        await _seed(session, booking, _share(access, ContentType.ROOM, shared.id))

        await _erase(session, access, left)

        rooms = await _columns(
            session, Room.owner_id, Room.is_deleted, ids=[private.id, trashed.id, shared.id]
        )
        assert rooms == {
            private.id: (access.member_id, False),
            trashed.id: (access.member_id, True),
            shared.id: (access.peer_id, False),
        }
        assert await _columns(session, RoomBooking.status, RoomBooking.title, ids=[booking.id]) == {
            booking.id: (BookingStatus.CONFIRMED, "Planning")
        }


class TestWholeErasure:
    async def test_the_account_goes_and_the_work_stays_without_the_name(
        self, session, access, accounts, left
    ) -> None:
        urn = build_content_urn(ContentType.USER, access.member_id)
        note = Note(
            **left.mine,
            title="Kept",
            slug="kept",
            content=f"{_WRITTEN} by [[[{_NAME}|{urn}]]]",
            **_PRIVATE,
        )
        channel = ChatChannel(
            organization_id=access.org_id,
            owner_id=access.peer_id,
            name="Kept",
            slug="kept",
            channel_type=ChannelType.PUBLIC,
        )
        await _seed(session, note, channel)
        draft = ChatDraft(
            user_id=access.member_id,
            organization_id=access.org_id,
            channel_id=channel.id,
            content="not sent yet",
            updated_at=datetime.now(UTC),
        )
        await _seed(session, draft)
        note_id, draft_id = note.id, draft.id
        deletion = await schedule(session, access.member_id, delete_authored_content=True)

        assert await erasure(session).run(deletion.id) is True

        assert (await load_user(session, access.member_id)).full_name == ERASED_DISPLAY_NAME
        assert await _columns(session, Note.owner_id, Note.content, ids=[note_id]) == {
            note_id: (access.member_id, f"{_WRITTEN} by [[[{ERASED_DISPLAY_NAME}|{urn}]]]")
        }
        assert await _columns(session, ChatDraft.content, ids=[draft_id]) == {}

    async def test_a_second_run_changes_nothing(self, session, access, left) -> None:
        note = Note(**left.mine, title="Kept", slug="kept", content=_WRITTEN, **_PRIVATE, **_TRASHED)
        await _seed(session, note)

        for _ in range(2):
            await _erase(session, access, left)
            kept = await _columns(session, Note.owner_id, Note.content, ids=[note.id])
            assert kept == {note.id: (access.member_id, _WRITTEN)}
