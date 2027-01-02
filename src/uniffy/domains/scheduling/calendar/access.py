from collections.abc import Collection, Iterable, Sequence
from dataclasses import replace
from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from sqlalchemy import and_, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from uniffy.core.models.calendar.attendee import EventAttendee
from uniffy.core.models.calendar.calendar import Calendar
from uniffy.core.models.calendar.event import CalendarEvent
from uniffy.core.models.permissions.content_member import ContentMember
from uniffy.core.types import ContentRole, ContentType, SubjectType
from uniffy.domains.permissions.access.standard import (
    StandardPolicyRow,
    resolve_direct,
    resolve_standard_rows,
)
from uniffy.domains.permissions.access.subject import AccessSubject
from uniffy.domains.permissions.access.types import (
    ResourceAccessDecision,
    ResourceKey,
    ResourceRowState,
)
from uniffy.domains.scheduling.calendar.calendars.access import (
    PROVIDER_CALENDAR_TYPES,
    cap_read_only,
    event_role_from_calendar,
    higher_role,
    read_only_calendar_ids,
    read_only_event_ids,
)


async def resolve_calendar_events(
    session: AsyncSession,
    subject: AccessSubject,
    content_ids: Collection[UUID],
) -> dict[ResourceKey, ResourceAccessDecision]:
    decisions, read_only = await _resolve_granted_events(session, subject, content_ids)
    for event_id in read_only:
        key = ResourceKey(ContentType.CALENDAR_EVENT, event_id)
        decision = decisions.get(key)
        if decision is not None and decision.role is not None:
            decisions[key] = replace(decision, role=cap_read_only(decision.role, True))
    return decisions


async def _resolve_granted_events(
    session: AsyncSession,
    subject: AccessSubject,
    content_ids: Collection[UUID],
) -> tuple[dict[ResourceKey, ResourceAccessDecision], set[UUID]]:
    """Decisions before the read-only cap, and the events whose series sits on a feed calendar."""
    if not content_ids:
        return {}, set()
    master = aliased(CalendarEvent)
    rows = (
        await session.execute(
            select(
                CalendarEvent.id,
                CalendarEvent.is_deleted.label("event_deleted"),
                master.id.label("master_id"),
                master.calendar_id,
                master.organizer_id,
                master.access_mode,
                master.baseline_role,
                master.is_deleted.label("master_deleted"),
                Calendar.calendar_type,
            )
            .join(
                master,
                master.id == func.coalesce(CalendarEvent.recurrence_id, CalendarEvent.id),
            )
            .outerjoin(Calendar, Calendar.id == master.calendar_id)
            .where(
                CalendarEvent.organization_id == subject.organization_id,
                master.organization_id == subject.organization_id,
                CalendarEvent.id.in_(content_ids),
            )
        )
    ).all()
    # An edited day has the owner and the policy of its series, and can have grants of its own.
    policy_rows = {
        StandardPolicyRow(
            key=ResourceKey(ContentType.CALENDAR_EVENT, event_id),
            owner_id=row.organizer_id,
            access_mode=row.access_mode,
            baseline_role=row.baseline_role,
            is_deleted=row.master_deleted,
        )
        for row in rows
        for event_id in (row.id, row.master_id)
    }
    granted = await resolve_standard_rows(session, subject, policy_rows)
    decisions: dict[ResourceKey, ResourceAccessDecision] = {}
    for row in rows:
        key = ResourceKey(ContentType.CALENDAR_EVENT, row.id)
        series = granted[ResourceKey(ContentType.CALENDAR_EVENT, row.master_id)]
        if row.event_deleted or series.row_state == ResourceRowState.DELETED:
            decisions[key] = ResourceAccessDecision(
                key=key, row_state=ResourceRowState.DELETED, can_view=False
            )
            continue
        role = higher_role(series.role, granted[key].role)
        decisions[key] = replace(series, key=key, can_view=role is not None, role=role)
    read_only_calendars = await read_only_calendar_ids(
        session,
        {
            row.calendar_id
            for row in rows
            if row.calendar_id is not None and row.calendar_type in PROVIDER_CALENDAR_TYPES
        },
    )
    read_only_masters = await read_only_event_ids(session, {row.master_id for row in rows})
    read_only = {
        row.id
        for row in rows
        if row.calendar_id in read_only_calendars or row.master_id in read_only_masters
    }
    if not subject.is_active_member:
        return decisions, read_only

    await _lift_members(session, subject, rows, decisions)
    return decisions, read_only


async def _lift_members(
    session: AsyncSession,
    subject: AccessSubject,
    rows: Sequence[Any],
    decisions: dict[ResourceKey, ResourceAccessDecision],
) -> None:
    """Add what the calendar and an invitation give; a block on the day or its series beats all."""
    live = {
        row: decision
        for row in rows
        if (decision := decisions[ResourceKey(ContentType.CALENDAR_EVENT, row.id)]).row_state
        == ResourceRowState.LIVE
    }
    from_calendar = await resolve_calendar_roles(session, subject, {row.calendar_id for row in live})
    denied = [row for row, decision in live.items() if not decision.can_view]
    invited = await _invited_event_ids(session, subject, _own_and_series(denied))
    # A grant on a plain event already lost to a block on it, so only the others are asked about.
    contested = [row for row in live if row.id != row.master_id] + [
        row for row in denied if row.calendar_id in from_calendar or _own_and_series([row]) & invited
    ]
    blocked = await _blocked_event_ids(session, subject, _own_and_series(contested))

    for row, decision in live.items():
        # Attendance is a floor and the calendar a grant; neither replaces a higher role
        # resolved for the same event.
        role = higher_role(decision.role, from_calendar.get(row.calendar_id))
        if role is None and _own_and_series([row]) & invited:
            role = ContentRole.VIEWER
        if _own_and_series([row]) & blocked:
            role = None
        decisions[decision.key] = replace(decision, can_view=role is not None, role=role)


def _own_and_series(rows: Iterable[Any]) -> set[UUID]:
    return {event_id for row in rows for event_id in (row.id, row.master_id)}


async def _invited_event_ids(
    session: AsyncSession, subject: AccessSubject, event_ids: Collection[UUID]
) -> set[UUID]:
    if not event_ids:
        return set()
    rows = await session.execute(
        select(EventAttendee.event_id).where(
            EventAttendee.event_id.in_(event_ids),
            EventAttendee.user_id == subject.user_id,
        )
    )
    return set(rows.scalars())


async def _blocked_event_ids(
    session: AsyncSession,
    subject: AccessSubject,
    event_ids: Collection[UUID],
) -> set[UUID]:
    if not event_ids:
        return set()
    subject_predicates = [
        and_(
            ContentMember.subject_type == SubjectType.USER,
            ContentMember.subject_id == subject.user_id,
        )
    ]
    if subject.group_ids:
        subject_predicates.append(
            and_(
                ContentMember.subject_type == SubjectType.GROUP,
                ContentMember.subject_id.in_(subject.group_ids),
            )
        )
    return set(
        (
            await session.execute(
                select(ContentMember.content_id).where(
                    ContentMember.organization_id == subject.organization_id,
                    ContentMember.content_type == ContentType.CALENDAR_EVENT,
                    ContentMember.content_id.in_(event_ids),
                    ContentMember.role == ContentRole.BLOCKED,
                    or_(*subject_predicates),
                    or_(
                        ContentMember.expires_at.is_(None),
                        ContentMember.expires_at > datetime.now(UTC),
                    ),
                )
            )
        ).scalars()
    )


async def resolve_calendar_roles(
    session: AsyncSession,
    subject: AccessSubject,
    calendar_ids: Collection[UUID],
) -> dict[UUID, ContentRole]:
    """Event role each viewable calendar confers; unviewable calendars are absent."""
    if not calendar_ids:
        return {}
    decisions = await resolve_direct(session, subject, {ContentType.CALENDAR: calendar_ids})
    roles: dict[UUID, ContentRole] = {}
    for calendar_id in calendar_ids:
        decision = decisions.get(ResourceKey(ContentType.CALENDAR, calendar_id))
        mapped = event_role_from_calendar(decision.role) if decision and decision.can_view else None
        if mapped is not None:
            roles[calendar_id] = mapped
    return roles
