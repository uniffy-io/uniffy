"""A mention freezes a name into other people's text, their search documents and their notices."""

from collections.abc import AsyncIterator
from datetime import UTC, date, datetime, timedelta
from types import SimpleNamespace as NS
from unittest.mock import AsyncMock

import pytest
import pytest_asyncio
from sqlalchemy import select, update

from uniffy.core.json_codec import dumps_str
from uniffy.core.models.calendar.calendar import Calendar
from uniffy.core.models.calendar.event import CalendarEvent
from uniffy.core.models.chat.channel import ChannelType
from uniffy.core.models.comments.comment import Comment, CommentAnchorType
from uniffy.core.models.login.group import GroupKind
from uniffy.core.models.login.organization import Organization
from uniffy.core.models.notifications.notification import Notification
from uniffy.core.models.projects.field_definition import TaskStatusSemantic
from uniffy.core.models.projects.project import Project
from uniffy.core.models.projects.task import Task
from uniffy.core.models.projects.timesheet import Timesheet
from uniffy.core.models.shared import RecurrencePattern
from uniffy.core.models.tags.tag import Tag
from uniffy.core.realtime.adapter import register_realtime_adapter
from uniffy.core.realtime.buffer import UpdateBuffer
from uniffy.core.search.indexer import build_content_urn
from uniffy.core.types import AccessMode, ContentRole, ContentType
from uniffy.core.users.erasure import (
    ERASED_DISPLAY_NAME,
    ErasureScope,
    ErasureServices,
    organization_erasers,
)
from uniffy.core.users.erasure_text import TextKind
from uniffy.domains.comments.operations import CommentOperations
from uniffy.domains.organizations.purge import purge_organization
from uniffy.domains.projects.realtime import TaskRealtimeAdapter
from uniffy.domains.projects.statuses import TaskStatusSemantics
from uniffy.domains.projects.tasks.recurrence import spawn_next_recurring_instance
from uniffy.domains.projects.time.events import notify_submitted
from uniffy.domains.scheduling.calendar.events.operations import CalendarEventOperations
from uniffy.domains.scheduling.calendar.realtime import EventRealtimeAdapter
from uniffy.domains.tags.jobs.contracts import REINDEX_TAG_DOC
from uniffy.domains.users.erasure.labels import scrub_mention_labels
from uniffy.tests.integration.access.account_erasures import domain_erasers as domain_erasers
from uniffy.tests.integration.access.named_person import NamedPerson, named_row
from uniffy.tests.integration.access.recording_search import (
    RecordingSearchEngine,
    recording_indexer,
)
from uniffy.tests.integration.access.recording_storage import RecordingStorage

pytestmark = pytest.mark.asyncio(loop_scope="session")

_MENTIONS = {TextKind.MENTIONS}
_TAG_DESCRIPTION_LIMIT = 500


@pytest_asyncio.fixture(loop_scope="session")
async def text(session, access) -> AsyncIterator[NS]:
    person = NamedPerson(
        user_id=access.member_id, full_name="Member Tester", username="member", email="m@test.local"
    )
    engine = RecordingSearchEngine()
    register_realtime_adapter(TaskRealtimeAdapter(recording_indexer(engine)))
    register_realtime_adapter(EventRealtimeAdapter(recording_indexer(engine)))
    try:
        yield NS(person=person, engine=engine, indexer=recording_indexer(engine))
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


async def _erase(session, access, text: NS) -> None:
    """Every domain eraser in run order, then the pass over what is left, as the pipeline does."""
    scope = ErasureScope(
        user_id=access.member_id,
        organization_id=access.org_id,
        organization_continues=True,
        delete_authored_content=False,
    )
    services = ErasureServices(search_indexer=text.indexer, storage=RecordingStorage())
    for eraser in organization_erasers().values():
        await eraser(session, scope, services)
    await scrub_mention_labels(
        session,
        access.org_id,
        access.member_id,
        buffer=UpdateBuffer(),
        search_indexer=text.indexer,
    )


async def _add(session, text: NS, table: str, **given):
    row = named_row(table, text.person, _MENTIONS, **given)
    session.add(row)
    await session.flush()
    return row


class TestSearchDocuments:
    async def test_descriptions_people_search_lose_the_name(self, session, access, text) -> None:
        org, owner = access.org_id, access.owner_id
        shared = {"access_mode": AccessMode.OPEN_TO_ORG, "baseline_role": ContentRole.VIEWER}
        owned = {"organization_id": org, "owner_id": owner}
        agent = await _add(session, text, "agents_agents", **owned, **shared)
        rows = {
            ContentType.PROJECT: await _add(
                session, text, "projects_projects", slug="LB", **owned, **shared
            ),
            ContentType.CALENDAR: await _add(session, text, "calendar_calendars", **owned, **shared),
            ContentType.ROOM: await _add(session, text, "rooms_rooms", **owned, **shared),
            ContentType.FILE: await _add(session, text, "files_files", **owned, **shared),
            ContentType.CHAT: await _add(
                session, text, "chat_channels", channel_type=ChannelType.PUBLIC, **owned
            ),
            ContentType.AGENT: agent,
            ContentType.AGENT_CRON_TASK: await _add(
                session,
                text,
                "agents_cron_tasks",
                agent_id=agent.id,
                execution_user_id=owner,
                is_enabled=False,
                **owned,
                **shared,
            ),
        }
        team = await _add(
            session,
            text,
            "login_groups",
            organization_id=org,
            created_by_user_id=owner,
            kind=GroupKind.TEAM,
        )
        ids = {kind: row.id for kind, row in rows.items()} | {ContentType.TEAM: team.id}
        await session.commit()

        await _erase(session, access, text)

        for kind, row_id in ids.items():
            document = str(text.engine.indexed(kind, row_id))
            assert text.person.full_name not in document, kind
            assert ERASED_DISPLAY_NAME in document, kind

    async def test_a_tag_is_indexed_again_by_its_own_job(
        self, session, access, text, monkeypatch
    ) -> None:
        tag = await _add(session, text, "tags", organization_id=access.org_id)
        await session.commit()
        queued = []

        async def _queue(ref, *payload: str) -> None:
            queued.append((ref, payload))

        monkeypatch.setattr("uniffy.domains.users.erasure.labels.enqueue_job_reconnecting", _queue)

        await _erase(session, access, text)

        assert queued == [(REINDEX_TAG_DOC, (str(access.org_id), str(tag.id)))]


class TestStoredText:
    async def test_only_the_erased_persons_label_changes(self, session, access, text) -> None:
        peer_urn = build_content_urn(ContentType.USER, access.peer_id)
        others = f"with [[[Member Tester|{peer_urn}]]] and Member Tester"
        project = await _add(
            session,
            text,
            "projects_projects",
            organization_id=access.org_id,
            owner_id=access.owner_id,
            slug="ST",
            description=f"{text.person.mention} {others}",
        )
        await session.commit()

        for _ in range(2):
            await _erase(session, access, text)
            description = await session.scalar(
                select(Project.description).where(Project.id == project.id)
            )
            urn = build_content_urn(ContentType.USER, access.member_id)
            assert description == f"[[[{ERASED_DISPLAY_NAME}|{urn}]]] {others}"

    async def test_copies_a_series_made_lose_the_name_too(
        self,
        session,
        access,
        text,
    ) -> None:
        """A copy carries the text of its series, but no list of whom the text mentions."""
        org, owner = access.org_id, access.owner_id
        description = f"ask {text.person.mention}"
        project = Project(
            organization_id=org, owner_id=owner, name="Series", slug="SR", task_counter=1
        )
        calendar = Calendar(organization_id=org, owner_id=owner, name="Series")
        session.add_all([project, calendar])
        await session.flush()
        completed = Task(
            organization_id=org,
            project_id=project.id,
            owner_id=owner,
            title="Water the plants",
            description=description,
            number=1,
            recurrence_rule=dumps_str({"pattern": RecurrencePattern.DAILY.value}),
        )
        start = datetime.now(UTC).replace(hour=9, minute=0, second=0, microsecond=0)
        series = CalendarEvent(
            organization_id=org,
            organizer_id=owner,
            calendar_id=calendar.id,
            title="Standup",
            description=description,
            start_time=start,
            end_time=start + timedelta(minutes=15),
            recurrence_pattern=RecurrencePattern.DAILY,
            recurrence_config={"interval": 1},
        )
        session.add_all([completed, series])
        await session.commit()
        repeated = await spawn_next_recurring_instance(
            session,
            AsyncMock(),
            completed,
            org,
            TaskStatusSemantics({TaskStatusSemantic.TODO: completed.status}),
            actor_id=owner,
            buffer=UpdateBuffer(),
        )
        assert repeated is not None
        moved = await CalendarEventOperations(
            session, text.indexer, UpdateBuffer()
        ).edit_single_occurrence(
            owner,
            org,
            series.id,
            (start + timedelta(days=1)).date(),
            title="Moved",
            call_lifecycle=AsyncMock(),
        )
        copies = ((Task, repeated.id), (CalendarEvent, moved.id))

        await _erase(session, access, text)

        for model, copy_id in copies:
            stored = await session.scalar(select(model.description).where(model.id == copy_id))
            assert stored == description.replace(text.person.full_name, ERASED_DISPLAY_NAME)

    async def test_text_the_longer_name_pushes_over_its_limit_is_cut(
        self, session, access, text
    ) -> None:
        """Refusing the row would keep the erasure open for good."""
        short = NamedPerson(access.member_id, "Bo", "bo", "bo@test.local")
        description = f"{short.mention} " * 7
        description = description.ljust(_TAG_DESCRIPTION_LIMIT, "x")
        assert len(description) == _TAG_DESCRIPTION_LIMIT
        tag = await _add(
            session, text, "tags", organization_id=access.org_id, description=description
        )
        await session.commit()

        await _erase(session, access, text)

        stored = await session.scalar(select(Tag.description).where(Tag.id == tag.id))
        assert "Bo|" not in stored
        assert len(stored) == _TAG_DESCRIPTION_LIMIT


class TestNotices:
    async def test_a_comment_quoted_up_to_the_middle_of_the_mention(
        self, session, access, text, monkeypatch
    ) -> None:
        comment = Comment(
            organization_id=access.org_id,
            content_type=ContentType.NOTE,
            content_id=access.admin_note_id,
            author_id=access.peer_id,
            body=f"{'x ' * 55}\n\n{text.person.mention} knows",
            anchor_type=CommentAnchorType.PAGE,
        )
        session.add(comment)
        await session.commit()
        event = await _emitted(
            monkeypatch,
            "uniffy.domains.comments.operations.emit_notification",
            CommentOperations(session)._emit_comment_notifications(
                comment, access.peer_id, access.owner_id
            ),
        )
        assert text.person.full_name in event.body
        await _deliver(session, access, event)

        await _erase(session, access, text)

        body = await session.scalar(
            select(Notification.body).where(Notification.organization_id == access.org_id)
        )
        assert text.person.full_name not in body
        assert f"[[[{ERASED_DISPLAY_NAME}|" in body
        assert len(body) == len(event.body)

    async def test_a_timesheet_the_schedule_submitted_for_them(
        self, session, access, text, monkeypatch
    ) -> None:
        """Nobody acted, so only the metadata says whose name the title carries."""
        for user_id in (access.member_id, access.peer_id):
            sheet = Timesheet(
                organization_id=access.org_id,
                user_id=user_id,
                period_start=date(2026, 1, 5),
                period_end=date(2026, 1, 11),
                submitted_to_user_id=access.owner_id,
            )
            session.add(sheet)
            await session.commit()
            event = await _emitted(
                monkeypatch,
                "uniffy.domains.projects.time.events.emit_notification",
                notify_submitted(session, sheet, None),
            )
            await _deliver(session, access, event)

        await _erase(session, access, text)

        titles = (
            await session.scalars(
                select(Notification.title).where(Notification.organization_id == access.org_id)
            )
        ).all()
        assert len(titles) == 1
        assert "Peer Tester" in titles[0]


async def _emitted(monkeypatch, target: str, work):
    """The first event the product emits, before any worker sees it."""
    events = []

    async def _record(event) -> None:
        events.append(event)

    monkeypatch.setattr(target, _record)
    await work
    return events[0]


async def _deliver(session, access, event) -> None:
    session.add(
        Notification(
            organization_id=access.org_id,
            user_id=access.owner_id,
            actor_id=event.actor_id,
            notification_type=event.notification_type,
            title=event.title,
            body=event.body,
            source_urn=event.source_urn,
            notification_metadata=event.metadata,
        )
    )
    await session.commit()
