"""Calendar operations."""

from uuid import UUID

from loguru import logger
from sqlalchemy import and_, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import InstrumentedAttribute

from uniffy.core.auth.permissions.checker import PermissionChecker
from uniffy.core.content.base_operations import BaseContentOperations
from uniffy.core.converters.common_proto import content_type_to_proto
from uniffy.core.events.realtime import ContentAccessAction, publish_content_access_changed
from uniffy.core.models.calendar.attendee import EventAttendee
from uniffy.core.models.calendar.event import CalendarEvent
from uniffy.core.search.indexer import SearchIndexer, build_content_urn
from uniffy.core.search.policy import SearchContainerAccess
from uniffy.core.types import (
    ContentRole,
    ContentType,
)
from uniffy.domains.scheduling.calendar.calendars.access import (
    accessible_calendar_ids,
    calendar_is_read_only,
    calendar_role,
    cap_read_only,
    event_calendar_id,
    event_role_from_calendar,
    higher_role,
    read_only_event_ids,
)
from uniffy.domains.scheduling.calendar.calendars.search import (
    calendar_search_access,
    refresh_edited_days,
    series_search_access,
)
from uniffy.domains.scheduling.calendar.events.state import _master_event_id
from uniffy.domains.scheduling.calendar.occurrences import as_seen, parse_occurrence_reference
from uniffy.domains.tags.reader import TagReader

logger = logger.bind(component="scheduling.calendar.events.content")


class EventContentOperations(BaseContentOperations[CalendarEvent]):
    """Calendar event search and access policy."""

    content_type = ContentType.CALENDAR_EVENT
    model_class = CalendarEvent

    def __init__(
        self,
        session: AsyncSession,
        search_indexer: SearchIndexer | None = None,
        *,
        permission_checker: PermissionChecker | None = None,
    ) -> None:
        super().__init__(session, search_indexer, permission_checker=permission_checker)
        # An import indexes thousands of events on one calendar; its audience is
        # read once per operation. The hints are candidates only, and a sharing
        # change refreshes them durably.
        self._container_access: dict[tuple[UUID, UUID], SearchContainerAccess] = {}
        self._read_only_calendars: dict[UUID, bool] = {}

    def _build_search_keywords(self, model: CalendarEvent) -> str:
        # Tag slugs land in the dedicated `tags` array via
        # `_get_search_tags_async`; not duplicated here.
        parts = [model.title]
        if model.description:
            parts.append(model.description)
        if model.location:
            parts.append(model.location)
        return " ".join(parts)

    def _get_search_title(self, model: CalendarEvent) -> str:
        return model.title

    def _get_url_path(self, model: CalendarEvent) -> str:
        return f"/calendar?event={model.id}"

    def _get_search_description(self, model: CalendarEvent) -> str | None:
        if model.description:
            return model.description[:200]
        return None

    async def _get_search_tags_async(self, model: CalendarEvent) -> list[str] | None:
        # Recurring instances inherit the master's tag set; resolve to master.
        urn = build_content_urn(self.content_type, _master_event_id(model))
        tag_ops = TagReader(self.session)
        bulk = await tag_ops.get_for_urns(
            organization_id=model.organization_id,
            content_urns=[urn],
        )
        slugs = sorted({tag.slug for tag in bulk.get(urn, [])})
        return slugs or None

    def _get_search_metadata(self, model: CalendarEvent) -> dict[str, str] | None:
        """Return event details metadata for search."""
        metadata: dict[str, str] = {}
        if model.start_time:
            metadata["start_time"] = model.start_time.isoformat()
        if model.end_time:
            metadata["end_time"] = model.end_time.isoformat()
        if model.location:
            metadata["location"] = model.location
        if model.timezone:
            metadata["timezone"] = model.timezone
        metadata["is_all_day"] = str(model.is_all_day).lower()
        metadata["event_status"] = model.status.value
        # `metadata.visibility` is filterable: the permission filter hides
        # PRIVATE documents from everyone but the organizer and attendees.
        metadata["visibility"] = model.visibility.value
        return metadata if metadata else None

    async def _get_search_metadata_async(self, model: CalendarEvent) -> dict[str, str] | None:
        (seen,) = await as_seen(self.session, [model])
        return self._get_search_metadata(seen)

    def _get_owner_id_column(self) -> InstrumentedAttribute:
        """Events use `organizer_id` instead of `owner_id`."""
        return CalendarEvent.organizer_id

    async def _resolve_role(
        self,
        user_id: UUID,
        organization_id: UUID,
        content: CalendarEvent,
    ) -> ContentRole | None:
        """The event's own grants, its calendar's grants, then the attendee floor.

        An explicit BLOCKED on the event beats both the calendar and the invitation,
        and an event mirrored from a feed is capped at VIEWER for everyone.
        """
        role = await self._granted_role(user_id, organization_id, content)
        if role is None:
            return None
        read_only = await self._on_read_only_calendar(content) or await self._read_only_series(
            content
        )
        return cap_read_only(role, read_only)

    async def _read_only_series(self, content: CalendarEvent) -> bool:
        series_id = content.recurrence_id or content.id
        if not isinstance(series_id, UUID):
            # An expanded occurrence carries its series id and date in one string.
            reference = parse_occurrence_reference(str(series_id))
            if reference is None:
                return False
            series_id = reference.event_id
        return series_id in await read_only_event_ids(self.session, [series_id])

    async def _on_read_only_calendar(self, content: CalendarEvent) -> bool:
        calendar_id = await event_calendar_id(self.session, content)
        cached = self._read_only_calendars.get(calendar_id)
        if cached is None:
            cached = await calendar_is_read_only(self.session, calendar_id)
            self._read_only_calendars[calendar_id] = cached
        return cached

    async def _granted_role(
        self,
        user_id: UUID,
        organization_id: UUID,
        content: CalendarEvent,
    ) -> ContentRole | None:
        if content.recurrence_id is None:
            return await self._role_on_row(user_id, organization_id, content, series=content)
        # An edited occurrence has the owner, the policy and the grants of its series, and can
        # have grants of its own.
        series = await self._fetch_by_id(content.recurrence_id, organization_id)
        if series is None:
            return None
        role: ContentRole | None = None
        for row in (content, series):
            if await self.permission_checker.is_blocked(
                user_id, organization_id, self.content_type, row.id
            ):
                return None
            role = higher_role(
                role, await self._role_on_row(user_id, organization_id, row, series=series)
            )
        return role

    async def _role_on_row(
        self,
        user_id: UUID,
        organization_id: UUID,
        content: CalendarEvent,
        *,
        series: CalendarEvent,
    ) -> ContentRole | None:
        # Expanded occurrences carry a synthetic string id; permissions live on
        # the master row, so every lookup below resolves to the master UUID.
        master_id = _master_event_id(content)
        role = await self.permission_checker.effective_role(
            user_id=user_id,
            organization_id=organization_id,
            content_type=self.content_type,
            content_id=master_id,
            owner_id=series.owner_id,
            access_mode=series.access_mode,
            baseline_role=series.baseline_role,
        )
        if role == ContentRole.OWNER:
            return role

        from_calendar = await self._calendar_derived_role(user_id, organization_id, content)
        if role is not None:
            return higher_role(role, from_calendar)

        # effective_role answers None both for "no grant" and for "blocked", so
        # a lift from the calendar or the invitation needs the explicit check.
        if from_calendar is None and not await self._is_attendee(
            user_id, organization_id, master_id
        ):
            return None
        if await self.permission_checker.is_blocked(
            user_id, organization_id, self.content_type, master_id
        ):
            return None
        return from_calendar or ContentRole.VIEWER

    async def _calendar_derived_role(
        self,
        user_id: UUID,
        organization_id: UUID,
        content: CalendarEvent,
    ) -> ContentRole | None:
        return event_role_from_calendar(
            await calendar_role(
                self.session,
                self.permission_checker,
                user_id,
                organization_id,
                await event_calendar_id(self.session, content),
            )
        )

    async def _is_attendee(self, user_id: UUID, organization_id: UUID, event_id: UUID) -> bool:
        """An invitation is a grant only while the invitee is still an active
        member of the org.

        ``effective_role`` has already returned ``None`` by the time this runs,
        and lost membership is one of the reasons it does. Without the join,
        removal would leave every event the user was ever invited to readable,
        because ``remove_member`` does not delete attendee rows.
        """
        if not await self.access_query.is_active_member(user_id, organization_id):
            return False

        result = await self.session.execute(
            select(EventAttendee.id)
            .where(
                EventAttendee.event_id == event_id,
                EventAttendee.user_id == user_id,
            )
            .limit(1)
        )
        return result.scalar_one_or_none() is not None

    async def attendee_access_filter(self, user_id: UUID, organization_id: UUID):
        """WHERE branch granting invitees visibility, minus explicit BLOCKED grants.

        The membership EXISTS is uncorrelated, so it collapses to a constant
        for the query rather than running per row. It mirrors the same
        condition in ``_is_attendee``.
        """
        attendee_subquery = select(EventAttendee.event_id).where(
            EventAttendee.user_id == user_id,
        )
        if not await self.access_query.is_active_member(user_id, organization_id):
            return False
        return and_(
            or_(
                CalendarEvent.id.in_(attendee_subquery),
                CalendarEvent.recurrence_id.in_(attendee_subquery),
            ),
            self.not_blocked_filter(user_id, organization_id),
        )

    async def _series_grant_filter(self, user_id: UUID, organization_id: UUID):
        """A grant on a series opens its edited days; every other row names itself."""
        if not await self.access_query.is_active_member(user_id, organization_id):
            return False
        return CalendarEvent.recurrence_id.in_(
            self.access_query.explicit_grant_subquery(user_id, organization_id, self.content_type)
        )

    def not_blocked_filter(self, user_id: UUID, organization_id: UUID):
        """A BLOCKED on the series hides all of it, and one on an edited day hides that day."""
        return and_(
            *(
                self.access_query.build_not_blocked_filter(
                    user_id=user_id,
                    organization_id=organization_id,
                    content_type=self.content_type,
                    content_id_column=column,
                )
                for column in (
                    CalendarEvent.id,
                    func.coalesce(CalendarEvent.recurrence_id, CalendarEvent.id),
                )
            )
        )

    async def event_access_filter(self, user_id: UUID, organization_id: UUID):
        """WHERE clause for every event list: own grants, attendance, or the calendar.

        An explicit BLOCKED on the series removes every row of it, and one on an
        edited day that day, whichever branch let it in.
        """
        own_access = await self.access_query.build_accessible_filter(
            user_id=user_id,
            organization_id=organization_id,
            content_type=self.content_type,
            content_id_column=CalendarEvent.id,
            owner_id_column=CalendarEvent.organizer_id,
            access_mode_column=CalendarEvent.access_mode,
            baseline_role_column=CalendarEvent.baseline_role,
        )
        calendar_access = CalendarEvent.calendar_id.in_(
            await accessible_calendar_ids(self.access_query, user_id, organization_id)
        )
        return and_(
            or_(
                own_access,
                await self._series_grant_filter(user_id, organization_id),
                await self.attendee_access_filter(user_id, organization_id),
                calendar_access,
            ),
            self.not_blocked_filter(user_id, organization_id),
        )

    async def _get_search_attendee_user_ids(self, model: CalendarEvent) -> list[UUID] | None:
        # Recurring instances resolve to the master, same as tags; override rows
        # carry their own copied attendee set.
        result = await self.session.execute(
            select(EventAttendee.user_id).where(EventAttendee.event_id == _master_event_id(model))
        )
        ids = [row[0] for row in result.all()]
        return ids or None

    async def _get_search_container_access(
        self, model: CalendarEvent
    ) -> SearchContainerAccess | None:
        key = (model.organization_id, await event_calendar_id(self.session, model))
        access = self._container_access.get(key)
        if access is None:
            access = await calendar_search_access(self.session, *key)
            self._container_access[key] = access
        if model.recurrence_id is None:
            return access
        through_series = await series_search_access(
            self.session, model.organization_id, [model.recurrence_id]
        )
        return access.with_(through_series[model.recurrence_id])

    async def _refresh_search_attendees(self, event: CalendarEvent) -> None:
        """Push the current attendee set into the search document; best-effort."""
        try:
            attendee_ids = await self._get_search_attendee_user_ids(event)
            await self.search_indexer.update_attendees(
                urn=build_content_urn(self.content_type, event.id),
                organization_id=event.organization_id,
                attendee_user_ids=attendee_ids or [],
            )
            await refresh_edited_days(self.session, self.search_indexer, event)
        except Exception:
            logger.opt(exception=True).warning("Failed to refresh attendee search sharing")

    async def _publish_attendee_access_change(
        self,
        event: CalendarEvent,
        attendee_ids: list[UUID],
        action: ContentAccessAction,
    ) -> None:
        if not attendee_ids:
            return
        try:
            await publish_content_access_changed(
                content_type=content_type_to_proto(self.content_type),
                content_id=event.id,
                action=action,
                organization_id=event.organization_id,
                target_user_ids=list(dict.fromkeys(attendee_ids)),
            )
        except Exception:
            logger.opt(exception=True).warning(
                "Failed to publish calendar attendee access change",
                event_id=str(event.id),
                action=action,
            )
