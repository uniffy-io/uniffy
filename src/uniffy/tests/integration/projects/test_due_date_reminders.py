"""Due date reminders reach every assignee on the scheduled days, the task owner included.

Rows are seeded and staged in one uncommitted transaction, so the dev worker's own minute run
never sees them and the outbox rows are read before any delivery.
"""

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace as NS
from uuid import UUID

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.events.bus import event_from_json
from uniffy.core.models.login.organization import Organization
from uniffy.core.models.login.organization_member import OrganizationMember, OrganizationRole
from uniffy.core.models.login.user import User
from uniffy.core.models.notifications.outbox import NotificationOutbox
from uniffy.core.models.projects.project import Project
from uniffy.core.models.projects.task import Task
from uniffy.core.models.projects.task_reminder import TaskReminder
from uniffy.core.search.indexer import build_content_urn
from uniffy.core.types import ContentType, NotificationType, generate_id
from uniffy.domains.projects.jobs.reminders import stage_due_task_reminders

pytestmark = pytest.mark.asyncio(loop_scope="session")

# Later than every real due date: the job claims due soonest first across all organizations,
# so one batch takes the seeded tasks first whatever else the database holds.
NOW = datetime(2099, 6, 15, 9, tzinfo=UTC)
TODAY = NOW.date()
OVERDUE_SELF = "Overdue: Self"
DUE_TODAY = "Due today: Today"
DUE_TOMORROW = "Due tomorrow: Tomorrow"


def _day(offset: int) -> str:
    return (TODAY + timedelta(days=offset)).isoformat()


async def _seed(session: AsyncSession) -> NS:
    suffix = generate_id().hex[-12:]
    owner = User(email=f"due-owner-{suffix}@test.local", username=f"due-owner-{suffix}")
    member = User(email=f"due-member-{suffix}@test.local", username=f"due-member-{suffix}")
    org = Organization(name=f"due {suffix}", slug=f"due-{suffix}")
    session.add_all([owner, member, org])
    await session.flush()
    session.add_all([
        OrganizationMember(user_id=owner.id, organization_id=org.id, role=OrganizationRole.OWNER),
        OrganizationMember(user_id=member.id, organization_id=org.id),
    ])
    project = Project(organization_id=org.id, owner_id=owner.id, name="Due", slug=f"due-{suffix}")
    session.add(project)
    await session.flush()

    numbers = iter(range(1, 100))

    def task(title: str, due: str | None, assignees: list[str] | None, **extra: object) -> Task:
        row = Task(
            number=next(numbers),
            project_id=project.id,
            organization_id=org.id,
            owner_id=owner.id,
            title=title,
            due_date=due,
            assignee_ids=assignees,
            **extra,
        )
        session.add(row)
        return row

    seeded = NS(
        org=org,
        owner=owner,
        member=member,
        self_assigned=task("Self", _day(-3), [str(owner.id)]),
        today=task("Today", _day(0), [str(member.id)]),
        tomorrow=task("Tomorrow", _day(1), [str(member.id), str(owner.id)]),
        later=task("Later", _day(3), [str(member.id)]),
        completed=task("Done", _day(-1), [str(member.id)], completed_at=NOW),
        deleted=task("Gone", _day(-1), [str(member.id)], is_deleted=True),
        unassigned=task("Nobody", _day(-1), []),
        no_assignees=task("Null", _day(-1), None),
        malformed=task("Broken", _day(-1), ["not-a-uuid"]),
    )
    await session.flush()
    return seeded


async def _reminders(session: AsyncSession, org_id: UUID) -> dict[UUID, object]:
    rows = await session.execute(
        select(TaskReminder.task_id, TaskReminder.reminded_on).where(
            TaskReminder.organization_id == org_id
        )
    )
    return {task_id: reminded_on for task_id, reminded_on in rows}


async def _staged(session: AsyncSession, org_id: UUID) -> dict[str, object]:
    payloads = await session.scalars(
        select(NotificationOutbox.payload).where(NotificationOutbox.organization_id == org_id)
    )
    events = [event_from_json(payload) for payload in payloads]
    return {event.source_urn: event for event in events}


def _urn(task: Task) -> str:
    return build_content_urn(ContentType.TASK, task.id)


async def test_open_assigned_tasks_remind_every_assignee_once_per_day(session) -> None:
    seeded = await _seed(session)
    try:
        await stage_due_task_reminders(session, NOW)

        reminded = await _reminders(session, seeded.org.id)
        assert reminded == {
            seeded.self_assigned.id: TODAY,
            seeded.today.id: TODAY,
            seeded.tomorrow.id: TODAY,
            seeded.malformed.id: TODAY,
        }

        staged = await _staged(session, seeded.org.id)
        assert set(staged) == {
            _urn(seeded.self_assigned),
            _urn(seeded.today),
            _urn(seeded.tomorrow),
        }
        own = staged[_urn(seeded.self_assigned)]
        assert own.notification_type == NotificationType.TASK_OVERDUE
        assert own.title == OVERDUE_SELF
        # No actor, so delivery keeps the owner as a recipient of their own task's reminder.
        assert own.actor_id is None
        assert own.target_user_ids == [seeded.owner.id]
        assert staged[_urn(seeded.today)].notification_type == NotificationType.TASK_DUE_SOON
        assert staged[_urn(seeded.today)].title == DUE_TODAY
        assert staged[_urn(seeded.tomorrow)].title == DUE_TOMORROW
        assert staged[_urn(seeded.tomorrow)].target_user_ids == [seeded.member.id, seeded.owner.id]
    finally:
        await session.rollback()


async def test_a_second_run_the_same_day_sends_nothing_and_the_next_day_sends_again(
    session,
) -> None:
    seeded = await _seed(session)
    try:
        await stage_due_task_reminders(session, NOW)
        first = await _staged(session, seeded.org.id)

        await stage_due_task_reminders(session, NOW)
        assert await _staged(session, seeded.org.id) == first

        next_day = await stage_due_task_reminders(session, NOW + timedelta(days=1))
        staged = await session.scalars(
            select(NotificationOutbox.event_id).where(
                NotificationOutbox.organization_id == seeded.org.id
            )
        )
        repeated = set(staged.all()) & set(next_day.event_ids)
        # A day later one task turns overdue and one is due; day four after a due date is silent.
        assert len(repeated) == 2
        reminded = await _reminders(session, seeded.org.id)
        assert reminded[seeded.today.id] == TODAY + timedelta(days=1)
        assert reminded[seeded.tomorrow.id] == TODAY + timedelta(days=1)
        assert reminded[seeded.self_assigned.id] == TODAY
    finally:
        await session.rollback()


async def test_an_abandoned_task_reminds_less_often_and_then_stops(session) -> None:
    seeded = await _seed(session)
    try:
        reminded_after: list[int] = []
        for days in range(-3, 60):
            await stage_due_task_reminders(session, NOW + timedelta(days=days))
            last = (await _reminders(session, seeded.org.id)).get(seeded.today.id)
            if last == TODAY + timedelta(days=days):
                reminded_after.append(days)

        # The day before, the due date itself, then ever fewer notices for a month.
        assert reminded_after == [-1, 0, 1, 3, 7, 14, 21, 28]
    finally:
        await session.rollback()
