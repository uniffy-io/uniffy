"""What an erased account leaves behind in one organization's calendars."""

from uuid import UUID

from loguru import logger
from sqlalchemy import Row, delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.audit import write_audit_event
from uniffy.core.audit.actions import Action
from uniffy.core.auth.permissions.checker import PermissionChecker
from uniffy.core.models.audit.event import AuditResourceType
from uniffy.core.models.calendar.attendee import EventAttendee
from uniffy.core.models.calendar.calendar import Calendar
from uniffy.core.models.calendar.event import CalendarEvent
from uniffy.core.models.calendar.subscription import CalendarSubscription
from uniffy.core.models.login.organization_member import OrganizationMember
from uniffy.core.models.login.user import User
from uniffy.core.types import CalendarType, ContentType
from uniffy.core.users.erasure import (
    ERASURE_AUDIT_REASON,
    ErasureScope,
    ErasureServices,
    register_organization_eraser,
)
from uniffy.core.users.relabel import relabel_content
from uniffy.domains.bookmarks.purge import stage_bookmark_purge
from uniffy.domains.permissions.purge import stage_grant_purge
from uniffy.domains.permissions.requests.purge import stage_access_request_purge
from uniffy.domains.permissions.succession import OwnershipSuccession
from uniffy.domains.scheduling.calendar.calendars.operations import CalendarOperations
from uniffy.domains.scheduling.calendar.calendars.search import (
    remove_event_documents,
    stage_event_document_removal,
)
from uniffy.domains.scheduling.calendar.connections.departure import ConnectionDeparture
from uniffy.domains.scheduling.calendar.events.departure import EventDeparture
from uniffy.domains.scheduling.calendar.ical.sync import stage_feed_purge
from uniffy.domains.scheduling.calendar.queries import provide_default_calendar

logger = logger.bind(component="scheduling.calendar.erasure")

_BATCH_SIZE = 100


async def erase_calendar_content(
    session: AsyncSession, scope: ErasureScope, services: ErasureServices
) -> None:
    await _CalendarErasure(session, scope, services).run()


def register_calendar_erasure() -> None:
    register_organization_eraser("calendar", erase_calendar_content)


class _CalendarErasure:
    """Each pass selects only what is still the account's, so a repeated run resumes."""

    def __init__(
        self, session: AsyncSession, scope: ErasureScope, services: ErasureServices
    ) -> None:
        self.session = session
        self.scope = scope
        self.search_indexer = services.search_indexer
        # Constructing the calendar operations registers the loaders and guards succession needs.
        self.calendars = CalendarOperations(session, services.search_indexer)
        self.events = EventDeparture(session, scope, services)
        self.succession = OwnershipSuccession(session, services.search_indexer)

    async def run(self) -> None:
        # Connections first: once disconnected, removing an event no longer reaches the provider.
        await ConnectionDeparture(self.session, self.scope, self.events).run()
        await self._settle_calendars()
        await self._settle_organized_events()
        await self._leave_attended_events()
        await self.session.execute(
            delete(CalendarSubscription).where(
                CalendarSubscription.organization_id == self.scope.organization_id,
                CalendarSubscription.owner_id == self.scope.user_id,
            )
        )
        await self.session.commit()
        await relabel_content(
            self.session,
            self.scope.organization_id,
            self.scope.user_id,
            Calendar,
            self.calendars._index_for_search,
        )

    async def _settle_calendars(self) -> None:
        after: UUID | None = None
        while True:
            page = select(Calendar.id).where(
                Calendar.organization_id == self.scope.organization_id,
                Calendar.owner_id == self.scope.user_id,
            )
            if after is not None:
                page = page.where(Calendar.id > after)
            calendar_ids = (
                await self.session.scalars(page.order_by(Calendar.id).limit(_BATCH_SIZE))
            ).all()
            if not calendar_ids:
                return
            for calendar_id in calendar_ids:
                await self._settle_calendar(calendar_id)
            after = calendar_ids[-1]

    async def _settle_calendar(self, calendar_id: UUID) -> None:
        organization_id, user_id = self.scope.organization_id, self.scope.user_id
        calendar = await self.session.scalar(
            select(Calendar)
            .where(Calendar.id == calendar_id, Calendar.organization_id == organization_id)
            .execution_options(populate_existing=True)
        )
        if calendar is None or calendar.owner_id != user_id:
            return
        if self.scope.organization_continues and not calendar.is_deleted:
            successor_id = await self.succession.succeed_departed_owner(
                organization_id, ContentType.CALENDAR, calendar_id, departed_owner_id=user_id
            )
            if successor_id is not None:
                # Its events stay on it; the organized-events pass gives them the new owner.
                return
        if self.scope.membership_ended:
            return
        # A person's own default calendar always goes; colleagues' events on it are sent home.
        if (
            self.scope.organization_continues
            and not calendar.is_default
            and await self.succession.others_can_reach(
                organization_id,
                ContentType.CALENDAR,
                calendar_id,
                access_mode=calendar.access_mode,
                departed_owner_id=user_id,
            )
        ):
            # Someone who may return still reaches it, so it stays as it is, without an owner.
            return
        await self._destroy_calendar(calendar_id, calendar.calendar_type)

    async def _destroy_calendar(self, calendar_id: UUID, calendar_type: CalendarType) -> None:
        organization_id = self.scope.organization_id
        mirrors_feed = calendar_type == CalendarType.SUBSCRIBED
        if not mirrors_feed:
            await self._empty(calendar_id)
        calendar = await self.session.scalar(
            select(Calendar)
            .where(
                Calendar.id == calendar_id,
                Calendar.organization_id == organization_id,
                Calendar.owner_id == self.scope.user_id,
            )
            .with_for_update()
        )
        if calendar is None:
            await self.session.rollback()
            return
        purged: tuple[UUID, ...] = ()
        if mirrors_feed:
            purged = (await stage_feed_purge(self.session, calendar_id)).removed_ids
            await self.events.stage_dependent_purge(purged)
            stage_event_document_removal(self.session, organization_id, purged)
        # Other people's bookmarks and access requests have nothing left to point at.
        for stage_purge in (stage_bookmark_purge, stage_access_request_purge, stage_grant_purge):
            await stage_purge(
                self.session,
                organization_id=organization_id,
                content_type=ContentType.CALENDAR,
                content_ids=[calendar_id],
            )
        await self.session.execute(delete(Calendar).where(Calendar.id == calendar_id))
        await write_audit_event(
            self.session,
            organization_id=organization_id,
            actor_user_id=self.scope.user_id,
            action=Action.CALENDAR_DELETED,
            resource_type=AuditResourceType.CALENDAR,
            resource_id=calendar_id,
            details={"reason": ERASURE_AUDIT_REASON, "permanent": True},
        )
        await self.session.commit()
        if purged:
            # The staged removal rows retry what a failure here skips.
            try:
                await remove_event_documents(
                    self.search_indexer, organization_id, purged, tombstone=False
                )
            except Exception:
                logger.opt(exception=True).warning(
                    "Mirrored events of a removed calendar stayed in search",
                    calendar_id=str(calendar_id),
                )
        await self.calendars.finish_calendar_removal(organization_id, calendar_id)

    async def _empty(self, calendar_id: UUID) -> None:
        on_calendar = (
            CalendarEvent.organization_id == self.scope.organization_id,
            CalendarEvent.calendar_id == calendar_id,
        )
        after: UUID | None = None
        while True:
            page = select(
                CalendarEvent.id, CalendarEvent.organizer_id, CalendarEvent.is_deleted
            ).where(*on_calendar, CalendarEvent.recurrence_id.is_(None))
            if after is not None:
                page = page.where(CalendarEvent.id > after)
            series = (
                await self.session.execute(page.order_by(CalendarEvent.id).limit(_BATCH_SIZE))
            ).all()
            if not series:
                break
            for row in series:
                if not await self._send_home(row, calendar_id):
                    await self.events.withdraw(row.id)
            after = series[-1].id
        while True:
            # An edited occurrence left behind by a series that sits on another calendar.
            strays = (
                await self.session.scalars(
                    select(CalendarEvent.id)
                    .where(*on_calendar)
                    .order_by(CalendarEvent.id)
                    .limit(_BATCH_SIZE)
                )
            ).all()
            if not strays:
                return
            for event_id in strays:
                await self.events.destroy(event_id)

    async def _send_home(self, series: Row, leaving_calendar_id: UUID) -> bool:
        """A colleague's series filed on a calendar that goes moves to their own default one."""
        organization_id = self.scope.organization_id
        if (
            not self.scope.organization_continues
            or series.is_deleted
            or series.organizer_id == self.scope.user_id
        ):
            return False
        if not await self._may_return(series.organizer_id):
            return False
        # Created when the colleague never opened their calendar, so the series has a home.
        home = await provide_default_calendar(self.session, organization_id, series.organizer_id)
        if home.id == leaving_calendar_id:
            return False
        return await self.events.relocate(series.id, home.id)

    async def _may_return(self, user_id: UUID) -> bool:
        """A locked account, or one in a suspended or deleted organization, can still come back;
        an erased one, or a member removed from the organization, cannot.
        """
        membership = await self.session.scalar(
            select(OrganizationMember.id)
            .join(User, User.id == OrganizationMember.user_id)
            .where(
                OrganizationMember.organization_id == self.scope.organization_id,
                OrganizationMember.user_id == user_id,
                OrganizationMember.is_active.is_(True),
                User.erased_at.is_(None),
            )
            .limit(1)
        )
        return membership is not None

    async def _settle_organized_events(self) -> None:
        """What remains now sits on calendars the account does not own."""
        after: UUID | None = None
        while True:
            page = select(CalendarEvent.id).where(
                CalendarEvent.organization_id == self.scope.organization_id,
                CalendarEvent.organizer_id == self.scope.user_id,
                CalendarEvent.recurrence_id.is_(None),
            )
            if after is not None:
                page = page.where(CalendarEvent.id > after)
            event_ids = (
                await self.session.scalars(page.order_by(CalendarEvent.id).limit(_BATCH_SIZE))
            ).all()
            if not event_ids:
                return
            for event_id in event_ids:
                keeper_id = await self._calendar_keeper(event_id)
                if keeper_id is not None:
                    await self.events.hand_over(event_id, keeper_id)
                elif not self.scope.membership_ended:
                    await self.events.withdraw(event_id)
            after = event_ids[-1]

    async def _calendar_keeper(self, event_id: UUID) -> UUID | None:
        """The calendar's owner already manages every event filed on it, so no access widens."""
        organization_id = self.scope.organization_id
        if not self.scope.organization_continues:
            return None
        found = (
            await self.session.execute(
                select(CalendarEvent.is_deleted, Calendar.is_deleted, Calendar.owner_id)
                .join(Calendar, Calendar.id == CalendarEvent.calendar_id)
                .where(
                    CalendarEvent.id == event_id, CalendarEvent.organization_id == organization_id
                )
            )
        ).first()
        if found is None:
            return None
        event_deleted, calendar_deleted, owner_id = found
        if event_deleted or calendar_deleted or owner_id == self.scope.user_id:
            return None
        if not await self._may_return(owner_id):
            return None
        # An explicit block on the event beats even ownership of it.
        if await PermissionChecker(self.session).is_blocked(
            owner_id, organization_id, ContentType.CALENDAR_EVENT, event_id
        ):
            return None
        return owner_id

    async def _leave_attended_events(self) -> None:
        """Other people's events lose the invitee, and their search documents with them."""
        while True:
            invitations = (
                await self.session.execute(
                    select(EventAttendee.id, EventAttendee.event_id)
                    .join(CalendarEvent, CalendarEvent.id == EventAttendee.event_id)
                    .where(
                        CalendarEvent.organization_id == self.scope.organization_id,
                        EventAttendee.user_id == self.scope.user_id,
                    )
                    .order_by(EventAttendee.id)
                    .limit(_BATCH_SIZE)
                )
            ).all()
            if not invitations:
                return
            await self.session.execute(
                delete(EventAttendee).where(EventAttendee.id.in_([row.id for row in invitations]))
            )
            await self.session.commit()
            await self.events.refresh_attendees(
                list(dict.fromkeys(row.event_id for row in invitations))
            )
