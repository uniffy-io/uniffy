"""Removing an erased member's connected provider accounts and everything they mirrored."""

from uuid import UUID

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.models.calendar.attendee import EventAttendee
from uniffy.core.models.calendar.calendar import Calendar
from uniffy.core.models.calendar.connection import (
    CalendarConnection,
    CalendarConnectionAttempt,
    ConnectedCalendar,
    ConnectedCalendarState,
    ConnectionStatus,
)
from uniffy.core.models.calendar.event import CalendarEvent
from uniffy.core.models.calendar.link import CalendarEventLink
from uniffy.core.models.login.organization_member import OrganizationMember
from uniffy.core.models.login.user import User
from uniffy.core.users.erasure import ErasureScope
from uniffy.domains.scheduling.calendar.connections.operations import (
    finish_disconnect,
    stage_disconnect,
)
from uniffy.domains.scheduling.calendar.connections.people import PeopleSync
from uniffy.domains.scheduling.calendar.connections.reattach import still_private
from uniffy.domains.scheduling.calendar.connections.sync import stage_copy_takeover
from uniffy.domains.scheduling.calendar.events.departure import EventDeparture
from uniffy.domains.scheduling.calendar.events.notifications import publish_event_change

_BATCH_SIZE = 100


class ConnectionDeparture:
    def __init__(self, session: AsyncSession, scope: ErasureScope, events: EventDeparture) -> None:
        self.session = session
        self.scope = scope
        self.events = events

    async def run(self) -> None:
        organization_id, user_id = self.scope.organization_id, self.scope.user_id
        if not self.scope.organization_continues:
            await self._withdraw_former_members()
        owned = (
            CalendarConnection.organization_id == organization_id,
            CalendarConnection.owner_id == user_id,
        )
        connection_ids = await self.session.scalars(
            select(CalendarConnection.id).where(*owned).order_by(CalendarConnection.created_at)
        )
        for connection_id in connection_ids.all():
            await self._disconnect(connection_id)
            # Copies from the person's own account are not work of the organization, so they go
            # for someone who had left as well.
            if self.scope.organization_continues or self.scope.membership_ended:
                await self._empty_mirrors(connection_id)
            # Last, so an interrupted run still finds which calendars were this account's mirrors.
            await self.session.execute(
                delete(CalendarConnection).where(CalendarConnection.id == connection_id, *owned)
            )
            await self.session.commit()
        await self.session.execute(
            delete(CalendarConnectionAttempt).where(
                CalendarConnectionAttempt.organization_id == organization_id,
                CalendarConnectionAttempt.user_id == user_id,
            )
        )
        await self.session.commit()

    async def _disconnect(self, connection_id: UUID) -> None:
        """The ordinary disconnect, so the provider grant is revoked and its channels stopped."""
        connection = await self.session.scalar(
            select(CalendarConnection)
            .where(
                CalendarConnection.id == connection_id,
                CalendarConnection.organization_id == self.scope.organization_id,
                CalendarConnection.owner_id == self.scope.user_id,
            )
            .with_for_update()
        )
        if connection is None or connection.status == ConnectionStatus.DISCONNECTED:
            await self.session.rollback()
            return
        await self._withdraw(connection, actor_user_id=self.scope.user_id)

    async def _withdraw_former_members(self) -> None:
        """Nobody is left, so the organization may be purged next. People who left it earlier can
        still have an account connected, and the purge would drop its tokens without a word to
        the provider. Each account commits on its own and is found by its state.
        """
        while True:
            connection = await self.session.scalar(
                select(CalendarConnection)
                .where(
                    CalendarConnection.organization_id == self.scope.organization_id,
                    CalendarConnection.owner_id != self.scope.user_id,
                    CalendarConnection.status != ConnectionStatus.DISCONNECTED,
                )
                .order_by(CalendarConnection.id)
                .limit(1)
                .with_for_update()
                .execution_options(populate_existing=True)
            )
            if connection is None:
                await self.session.commit()
                return
            await self._withdraw(connection, actor_user_id=None)

    async def _withdraw(self, connection: CalendarConnection, *, actor_user_id: UUID | None) -> None:
        # The last person of an organization takes it along, and an account erased after them may
        # still wait for its provider then.
        staged = await stage_disconnect(
            self.session, connection, actor_user_id=actor_user_id, outlives_organization=True
        )
        await self.session.commit()
        await finish_disconnect(staged)

    async def _empty_mirrors(self, connection_id: UUID) -> None:
        """Mirrored events leave without a word: the meetings themselves go on at the provider."""
        calendar_ids = await self.session.scalars(
            select(ConnectedCalendar.calendar_id).where(
                ConnectedCalendar.connection_id == connection_id,
                ConnectedCalendar.calendar_id.is_not(None),
            )
        )
        for calendar_id in calendar_ids.all():
            calendar = await self.session.scalar(
                select(Calendar).where(
                    Calendar.id == calendar_id,
                    Calendar.organization_id == self.scope.organization_id,
                )
            )
            # A calendar shared since it was detached is an ordinary one that others now use.
            if calendar is None or not await still_private(
                self.session, calendar, self.scope.user_id
            ):
                continue
            await self._empty(calendar_id)

    async def _empty(self, calendar_id: UUID) -> None:
        after: UUID | None = None
        while True:
            page = select(CalendarEvent.id).where(
                CalendarEvent.organization_id == self.scope.organization_id,
                CalendarEvent.calendar_id == calendar_id,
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
                if not await self._pass_to_another_copy(event_id):
                    await self.events.destroy(event_id, recorded=False)
            after = event_ids[-1]

    async def _pass_to_another_copy(self, event_id: UUID) -> bool:
        """A colleague whose own account holds the same meeting keeps it on their calendar."""
        organization_id, user_id = self.scope.organization_id, self.scope.user_id
        event = await self.events.lock(event_id)
        if event is None or event.is_deleted:
            await self.session.rollback()
            return False
        heir = await self.session.scalar(
            select(CalendarEventLink)
            .join(ConnectedCalendar, ConnectedCalendar.id == CalendarEventLink.connected_calendar_id)
            .join(CalendarConnection, CalendarConnection.id == ConnectedCalendar.connection_id)
            .join(
                OrganizationMember,
                (OrganizationMember.organization_id == CalendarConnection.organization_id)
                & (OrganizationMember.user_id == CalendarConnection.owner_id),
            )
            .join(User, User.id == CalendarConnection.owner_id)
            .where(
                CalendarEventLink.event_id == event_id,
                CalendarConnection.organization_id == organization_id,
                CalendarConnection.owner_id != user_id,
                CalendarConnection.status != ConnectionStatus.DISCONNECTED,
                ConnectedCalendar.state == ConnectedCalendarState.ACTIVE,
                ConnectedCalendar.calendar_id.is_not(None),
                OrganizationMember.is_active.is_(True),
                User.is_active.is_(True),
            )
            .order_by(CalendarEventLink.is_organizer_copy.desc(), CalendarEventLink.created_at)
            .limit(1)
            .with_for_update(of=CalendarEventLink)
        )
        if heir is None:
            await self.session.rollback()
            return False
        people = PeopleSync(self.session, organization_id, user_id, {})
        if await stage_copy_takeover(self.session, people, event_id, heir) is None:
            await self.session.rollback()
            return False
        heir.is_owner_link = True
        event_ids = await self.events.series_ids(event_id)
        await self.session.execute(
            delete(CalendarEventLink).where(
                CalendarEventLink.event_id.in_(event_ids),
                CalendarEventLink.connected_calendar_id.in_(
                    select(ConnectedCalendar.id)
                    .join(
                        CalendarConnection, CalendarConnection.id == ConnectedCalendar.connection_id
                    )
                    .where(
                        CalendarConnection.organization_id == organization_id,
                        CalendarConnection.owner_id == user_id,
                    )
                ),
            )
        )
        await self.session.execute(
            delete(EventAttendee).where(
                EventAttendee.event_id.in_(event_ids), EventAttendee.user_id == user_id
            )
        )
        await self.session.commit()
        await self.events.reindex(event_ids)
        await publish_event_change(event, access_changed=True)
        return True
