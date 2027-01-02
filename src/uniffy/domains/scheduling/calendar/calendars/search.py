"""Search access that events inherit from the calendar they sit on."""

from collections import defaultdict
from collections.abc import Collection, Sequence
from datetime import UTC, datetime
from uuid import UUID

from loguru import logger
from sqlalchemy import Select, or_, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.auth.permissions.defaults import (
    resolve_content_defaults,
    resolve_effective_policy,
)
from uniffy.core.content.mentions import publish_mention_state
from uniffy.core.jobs import enqueue_job
from uniffy.core.models.calendar.attendee import EventAttendee
from uniffy.core.models.calendar.calendar import Calendar
from uniffy.core.models.calendar.event import CalendarEvent
from uniffy.core.models.calendar.search_acl_refresh import CalendarSearchAclRefresh
from uniffy.core.models.permissions.content_member import ContentMember
from uniffy.core.models.search import SearchRemovalQueue
from uniffy.core.search.engine import SearchTerm, all_of, any_of, search_filter_to_data
from uniffy.core.search.indexer import SearchIndexer, build_content_urn
from uniffy.core.search.policy import SearchContainerAccess, build_document_id
from uniffy.core.types import AccessMode, ContentRole, ContentType, SubjectType
from uniffy.domains.scheduling.calendar.jobs.contracts import REFRESH_CALENDAR_SEARCH_ACL

logger = logger.bind(component="scheduling.calendar.calendars.search")

# URNs per filtered removal; one durable removal row covers each batch.
_REMOVAL_BATCH = 200


async def calendar_search_access(
    session: AsyncSession,
    organization_id: UUID,
    calendar_id: UUID,
) -> SearchContainerAccess:
    """The calendar's owner and non-blocked members; a deleted calendar grants nothing.

    A member blocked on the calendar but reached through a group or the org
    stays a candidate here; the resolver drops the hit.
    """
    calendar = (
        await session.execute(
            select(Calendar).where(
                Calendar.id == calendar_id,
                Calendar.organization_id == organization_id,
                Calendar.is_deleted == False,  # noqa: E712
            )
        )
    ).scalar_one_or_none()
    if calendar is None:
        return SearchContainerAccess()

    now = datetime.now(UTC)
    member_rows = (
        await session.execute(
            select(ContentMember.subject_type, ContentMember.subject_id).where(
                ContentMember.organization_id == organization_id,
                ContentMember.content_type == ContentType.CALENDAR,
                ContentMember.content_id == calendar_id,
                ContentMember.role != ContentRole.BLOCKED,
                or_(ContentMember.expires_at.is_(None), ContentMember.expires_at > now),
            )
        )
    ).all()
    user_ids = [calendar.owner_id]
    group_ids: list[UUID] = []
    for subject_type, subject_id in member_rows:
        if subject_type == SubjectType.USER:
            user_ids.append(subject_id)
        elif subject_type == SubjectType.GROUP:
            group_ids.append(subject_id)

    default_mode, default_baseline = await resolve_content_defaults(
        session, organization_id, ContentType.CALENDAR
    )
    mode, baseline = resolve_effective_policy(
        calendar.access_mode, calendar.baseline_role, default_mode, default_baseline
    )
    return SearchContainerAccess(
        user_ids=tuple(dict.fromkeys(user_ids)),
        group_ids=tuple(dict.fromkeys(group_ids)),
        open_to_org=mode == AccessMode.OPEN_TO_ORG and baseline is not None,
    )


def calendar_event_ids(
    organization_id: UUID,
    calendar_id: UUID,
    *,
    after: UUID | None,
    limit: int,
) -> Select:
    """A keyset page of live event rows whose access resolves through ``calendar_id``.

    Edited occurrences always share their series' calendar (a series moves as a
    whole), so the calendar column alone finds them and the index serves the order.
    """
    query = (
        select(CalendarEvent.id)
        .where(
            CalendarEvent.organization_id == organization_id,
            CalendarEvent.calendar_id == calendar_id,
            CalendarEvent.is_deleted == False,  # noqa: E712
        )
        .order_by(CalendarEvent.id)
        .limit(limit)
    )
    if after is not None:
        query = query.where(CalendarEvent.id > after)
    return query


def event_document_ids(organization_id: UUID, event_ids: list[UUID]) -> list[str]:
    return [
        build_document_id(build_content_urn(ContentType.CALENDAR_EVENT, event_id), organization_id)
        for event_id in event_ids
    ]


async def series_search_access(
    session: AsyncSession, organization_id: UUID, series_ids: Collection[UUID]
) -> dict[UUID, SearchContainerAccess]:
    """Who reaches the edited days of each series through it: its guests and its grants."""
    if not series_ids:
        return {}
    users: dict[UUID, set[UUID]] = defaultdict(set)
    groups: dict[UUID, set[UUID]] = defaultdict(set)
    grants = await session.execute(
        select(ContentMember.content_id, ContentMember.subject_type, ContentMember.subject_id).where(
            ContentMember.organization_id == organization_id,
            ContentMember.content_type == ContentType.CALENDAR_EVENT,
            ContentMember.content_id.in_(series_ids),
            ContentMember.role != ContentRole.BLOCKED,
            or_(
                ContentMember.expires_at.is_(None),
                ContentMember.expires_at > datetime.now(UTC),
            ),
        )
    )
    for series_id, subject_type, subject_id in grants:
        (users if subject_type == SubjectType.USER else groups)[series_id].add(subject_id)
    guests = await session.execute(
        select(EventAttendee.event_id, EventAttendee.user_id).where(
            EventAttendee.event_id.in_(series_ids)
        )
    )
    for series_id, user_id in guests:
        users[series_id].add(user_id)
    return {
        series_id: SearchContainerAccess(tuple(users[series_id]), tuple(groups[series_id]))
        for series_id in series_ids
    }


async def refresh_edited_days(
    session: AsyncSession, search_indexer: SearchIndexer, series: CalendarEvent
) -> None:
    days = await session.scalars(
        select(CalendarEvent.id).where(
            CalendarEvent.organization_id == series.organization_id,
            CalendarEvent.recurrence_id == series.id,
            CalendarEvent.is_deleted.is_(False),
        )
    )
    day_ids = list(days)
    if not day_ids:
        return
    through_series = await series_search_access(session, series.organization_id, [series.id])
    access = await calendar_search_access(session, series.organization_id, series.calendar_id)
    await search_indexer.update_container_access(
        event_document_ids(series.organization_id, day_ids), access.with_(through_series[series.id])
    )


async def record_edited_days_refresh(
    session: AsyncSession, organization_id: UUID, event_id: UUID
) -> None:
    """After a change of who may see a series; the sweep runs the refresh of its calendar."""
    calendar_id = await session.scalar(
        select(CalendarEvent.calendar_id)
        .where(
            CalendarEvent.organization_id == organization_id,
            CalendarEvent.recurrence_id == event_id,
            CalendarEvent.is_deleted.is_(False),
        )
        .limit(1)
    )
    if calendar_id is not None:
        await record_calendar_search_acl_refresh(session, organization_id, calendar_id)


async def record_calendar_search_acl_refresh(
    session: AsyncSession,
    organization_id: UUID,
    calendar_id: UUID,
) -> None:
    stmt = (
        pg_insert(CalendarSearchAclRefresh)
        .values(
            calendar_id=calendar_id,
            organization_id=organization_id,
            version=1,
            attempts=0,
            created_at=datetime.now(UTC),
        )
        .on_conflict_do_update(
            index_elements=["calendar_id"],
            set_={
                "organization_id": organization_id,
                "version": CalendarSearchAclRefresh.version + 1,
                "attempts": 0,
                "created_at": datetime.now(UTC),
            },
        )
    )
    await session.execute(stmt)


async def enqueue_calendar_search_acl_refresh(calendar_id: UUID) -> None:
    try:
        await enqueue_job(REFRESH_CALENDAR_SEARCH_ACL, str(calendar_id))
    except RuntimeError:
        logger.warning(f"Search ACL refresh queued in DB only for calendar {calendar_id}")
    except Exception:
        logger.opt(exception=True).warning(
            f"Failed to enqueue search ACL refresh for calendar {calendar_id}"
        )


def _event_removal_filters(organization_id: UUID, event_ids: Sequence[UUID]):
    for start in range(0, len(event_ids), _REMOVAL_BATCH):
        yield all_of(
            SearchTerm("organization_id", str(organization_id)),
            any_of(
                *(
                    SearchTerm("urn", build_content_urn(ContentType.CALENDAR_EVENT, event_id))
                    for event_id in event_ids[start : start + _REMOVAL_BATCH]
                )
            ),
        )


def stage_event_document_removal(
    session: AsyncSession, organization_id: UUID, event_ids: Sequence[UUID]
) -> None:
    """Commits with the rows it removes, so the removal sweep clears search even when the
    process stops before the inline removal runs."""
    for search_filter in _event_removal_filters(organization_id, event_ids):
        session.add(
            SearchRemovalQueue(
                filter_spec=search_filter_to_data(search_filter),
                organization_id=organization_id,
            )
        )


async def remove_event_documents(
    search_indexer: SearchIndexer,
    organization_id: UUID,
    event_ids: Sequence[UUID],
    *,
    tombstone: bool = True,
) -> None:
    """Drop removed events from search, through the durable removal queue."""
    for start in range(0, len(event_ids), _REMOVAL_BATCH):
        urns = [
            build_content_urn(ContentType.CALENDAR_EVENT, event_id)
            for event_id in event_ids[start : start + _REMOVAL_BATCH]
        ]
        await search_indexer.remove_by_filter(
            all_of(
                SearchTerm("organization_id", str(organization_id)),
                any_of(*(SearchTerm("urn", urn) for urn in urns)),
            )
        )
        # Each tombstone fans out to every open stream in the organization, so a
        # whole calendar going away leaves its chips to resolve as deleted instead.
        for urn in urns if tombstone else ():
            await publish_mention_state(
                organization_id=organization_id,
                urn=urn,
                changes={"urn_status": "DELETED"},
            )
