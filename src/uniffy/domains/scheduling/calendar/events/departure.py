"""What becomes of an event series when the account that organizes it is erased."""

from collections.abc import Sequence
from datetime import UTC, datetime
from uuid import UUID

from loguru import logger
from sqlalchemy import delete, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.audit import write_audit_event
from uniffy.core.audit.actions import Action
from uniffy.core.auth.permissions.audit import record_ownership_transferred
from uniffy.core.errors import ValidationError
from uniffy.core.events import emit_notification
from uniffy.core.models.audit.event import AuditResourceType
from uniffy.core.models.calendar.attendee import EventAttendee
from uniffy.core.models.calendar.event import CalendarEvent
from uniffy.core.models.shared import AttendeeRole, AttendeeStatus
from uniffy.core.realtime.buffer import UpdateBuffer
from uniffy.core.realtime.publisher import publish_perm_change
from uniffy.core.types import ContentType
from uniffy.core.users.erasure import ERASURE_AUDIT_REASON, ErasureScope, ErasureServices
from uniffy.domains.bookmarks.purge import stage_bookmark_purge
from uniffy.domains.comments.purge import stage_comment_purge
from uniffy.domains.files.attachments.purge import purge_attachments_for_content
from uniffy.domains.permissions.access import ResourceAudienceResolver, ResourceKey
from uniffy.domains.permissions.purge import stage_grant_purge
from uniffy.domains.permissions.requests.purge import stage_access_request_purge
from uniffy.domains.permissions.succession import SUCCESSION_NOTE
from uniffy.domains.scheduling.calendar.calendars.relocation import stage_ical_uid_release
from uniffy.domains.scheduling.calendar.calendars.search import (
    enqueue_calendar_search_acl_refresh,
    record_calendar_search_acl_refresh,
)
from uniffy.domains.scheduling.calendar.connections.people import PeopleSync
from uniffy.domains.scheduling.calendar.events.deletion import EventDeleteOperations
from uniffy.domains.scheduling.calendar.events.notifications import (
    cancellation_notification,
    publish_event_change,
)
from uniffy.domains.scheduling.calendar.events.operations import CalendarEventOperations
from uniffy.domains.scheduling.calendar.mail.staging import stage_withdrawal_mail
from uniffy.domains.scheduling.calendar.occurrences import load_exception_days
from uniffy.domains.scheduling.calendar.reminders import next_reminder_start
from uniffy.domains.scheduling.calendar.series import is_recurring_master

logger = logger.bind(component="scheduling.calendar.events.departure")


class EventDeparture:
    """Ungated: the erased account can authorize nothing, so no method here checks a role."""

    def __init__(
        self, session: AsyncSession, scope: ErasureScope, services: ErasureServices
    ) -> None:
        self.session = session
        self.scope = scope
        self.services = services
        self.events = CalendarEventOperations(session, services.search_indexer, UpdateBuffer())
        self.deletion = EventDeleteOperations(self.events)

    async def lock(self, event_id: UUID) -> CalendarEvent | None:
        return await self.deletion.lock_event(event_id, self.scope.organization_id)

    async def withdraw(self, event_id: UUID) -> None:
        """Remove a series nobody keeps; the other attendees of an upcoming one are told first."""
        event = await self.session.scalar(
            select(CalendarEvent).where(
                CalendarEvent.id == event_id,
                CalendarEvent.organization_id == self.scope.organization_id,
            )
        )
        if event is None:
            return
        tell = (
            self.scope.organization_continues
            and not event.is_deleted
            and event.recurrence_id is None
            and await self._others_attend(event.id)
            and await self._is_upcoming(event)
        )
        await self.destroy(event_id, tell_attendees=tell)

    async def destroy(
        self, event_id: UUID, *, tell_attendees: bool = False, recorded: bool = True
    ) -> None:
        """``recorded`` is False for a provider's mirrored copy, whose removal is no deletion."""
        organization_id = self.scope.organization_id
        event = await self.lock(event_id)
        if event is None:
            await self.session.rollback()
            return
        told: list[UUID] = []
        if tell_attendees:
            told = await self._audience(event)
            # Nobody acts: mail attributed to the erased account is deleted with it, unsent.
            await stage_withdrawal_mail(self.session, event, actor_id=None)
        event_ids = await self.series_ids(event.id)
        await purge_attachments_for_content(
            self.session,
            self.services.storage,
            self.services.search_indexer,
            organization_id=organization_id,
            content_type=ContentType.CALENDAR_EVENT,
            content_ids=event_ids,
        )
        await self.stage_dependent_purge(event_ids)
        staged = await self.deletion.stage_removal(
            event, actor_id=self.scope.user_id, permanent=True
        )
        if recorded:
            # No title: the record must not keep what the erasure removes.
            await write_audit_event(
                self.session,
                organization_id=organization_id,
                actor_user_id=self.scope.user_id,
                action=Action.CALENDAR_EVENT_PERMANENTLY_DELETED,
                resource_type=AuditResourceType.CALENDAR_EVENT,
                resource_id=event.id,
                details={"reason": ERASURE_AUDIT_REASON, "attendees_told": bool(told)},
            )
        await self.session.commit()
        await self.deletion.finish_removal(staged, actor_id=self.scope.user_id)
        if told:
            await emit_notification(cancellation_notification(event, None, told, removed=True))

    async def stage_dependent_purge(self, event_ids: Sequence[UUID]) -> None:
        """Comments, bookmarks and access requests of other people do not outlive the events
        they point at; the caller commits them away together with those.
        """
        for stage_purge in (
            stage_comment_purge,
            stage_bookmark_purge,
            stage_access_request_purge,
            stage_grant_purge,
        ):
            await stage_purge(
                self.session,
                organization_id=self.scope.organization_id,
                content_type=ContentType.CALENDAR_EVENT,
                content_ids=event_ids,
            )

    async def hand_over(self, event_id: UUID, keeper_id: UUID) -> None:
        """The series stays where it is; ``keeper_id``, who already manages it, organizes it."""
        organization_id, departed_id = self.scope.organization_id, self.scope.user_id
        event = await self.lock(event_id)
        if event is None or event.organizer_id != departed_id:
            await self.session.rollback()
            return
        event_ids = await self.series_ids(event.id)
        await self.session.execute(
            update(CalendarEvent)
            .where(CalendarEvent.id.in_(event_ids))
            .values(organizer_id=keeper_id, updated_at=datetime.now(UTC))
        )
        await self.session.execute(
            delete(EventAttendee).where(
                EventAttendee.event_id.in_(event_ids), EventAttendee.user_id == departed_id
            )
        )
        people = PeopleSync(self.session, organization_id, keeper_id, {})
        for row_id in event_ids:
            # PENDING: organizing a meeting someone else called is not an answer to it.
            await people.ensure_attendee(
                row_id, keeper_id, AttendeeStatus.PENDING, AttendeeRole.ORGANIZER
            )
        await record_ownership_transferred(
            self.session,
            organization_id=organization_id,
            content_type=ContentType.CALENDAR_EVENT,
            content_id=event.id,
            previous_owner_id=departed_id,
            new_owner_id=keeper_id,
            actor_user_id=departed_id,
            note=SUCCESSION_NOTE,
        )
        await self.session.commit()
        await self.reindex(event_ids)
        await publish_event_change(event, access_changed=True)
        await publish_perm_change(ContentType.CALENDAR_EVENT, event.id, None, None)

    async def relocate(self, event_id: UUID, calendar_id: UUID) -> bool:
        """False when ``calendar_id`` already holds a live copy of the same import."""
        organization_id = self.scope.organization_id
        event = await self.lock(event_id)
        if event is None:
            await self.session.rollback()
            return True
        series = or_(CalendarEvent.id == event.id, CalendarEvent.recurrence_id == event.id)
        try:
            await stage_ical_uid_release(
                self.session,
                organization_id,
                select(CalendarEvent.id).where(
                    CalendarEvent.organization_id == organization_id, series
                ),
                calendar_id,
            )
        except ValidationError:
            await self.session.rollback()
            return False
        event_ids = await self.series_ids(event.id)
        await self.session.execute(
            update(CalendarEvent)
            .where(CalendarEvent.organization_id == organization_id, series)
            .values(calendar_id=calendar_id)
        )
        await record_calendar_search_acl_refresh(self.session, organization_id, calendar_id)
        await self.session.commit()
        await enqueue_calendar_search_acl_refresh(calendar_id)
        await self.reindex(event_ids)
        await publish_event_change(event, access_changed=True)
        return True

    async def series_ids(self, event_id: UUID) -> list[UUID]:
        """The event and its edited occurrences, which share its fate."""
        overrides = await self.session.scalars(
            select(CalendarEvent.id).where(
                CalendarEvent.organization_id == self.scope.organization_id,
                CalendarEvent.recurrence_id == event_id,
            )
        )
        return [event_id, *overrides.all()]

    async def reindex(self, event_ids: Sequence[UUID]) -> None:
        rows = await self.session.scalars(
            select(CalendarEvent)
            .where(CalendarEvent.id.in_(event_ids), CalendarEvent.is_deleted.is_(False))
            .execution_options(populate_existing=True)
        )
        for row in rows.all():
            try:
                await self.events._index_for_search(row)
            except Exception:
                logger.opt(exception=True).warning(
                    "Event search refresh failed", event_id=str(row.id)
                )

    async def refresh_attendees(self, event_ids: Sequence[UUID]) -> None:
        rows = await self.session.scalars(
            select(CalendarEvent).where(
                CalendarEvent.id.in_(event_ids), CalendarEvent.is_deleted.is_(False)
            )
        )
        for row in rows.all():
            await self.events._refresh_search_attendees(row)

    async def _others_attend(self, event_id: UUID) -> bool:
        other = await self.session.scalar(
            select(EventAttendee.id)
            .where(EventAttendee.event_id == event_id, EventAttendee.user_id != self.scope.user_id)
            .limit(1)
        )
        return other is not None

    async def _is_upcoming(self, event: CalendarEvent) -> bool:
        """A series counts as upcoming while any occurrence of it is still ahead."""
        now = datetime.now(UTC)
        if event.end_time > now:
            return True
        if not is_recurring_master(event):
            return False
        days = await load_exception_days(self.session, [event.id])
        if next_reminder_start(event, days.get(event.id, set()), 0, now) is not None:
            return True
        moved_ahead = await self.session.scalar(
            select(CalendarEvent.id)
            .where(
                CalendarEvent.recurrence_id == event.id,
                CalendarEvent.is_deleted.is_(False),
                CalendarEvent.end_time > now,
            )
            .limit(1)
        )
        return moved_ahead is not None

    async def _audience(self, event: CalendarEvent) -> list[UUID]:
        """Attendees who can still open the event; the erased account never can."""
        attendee_ids = await self.session.scalars(
            select(EventAttendee.user_id).where(
                EventAttendee.event_id == event.id, EventAttendee.user_id != self.scope.user_id
            )
        )
        return await ResourceAudienceResolver(self.session).filter_resource(
            organization_id=event.organization_id,
            key=ResourceKey(ContentType.CALENDAR_EVENT, event.id),
            candidate_user_ids=attendee_ids.all(),
        )
