"""Calendar operations."""

from datetime import UTC, date, datetime
from uuid import UUID

from loguru import logger

from uniffy.core.errors import (
    NotFoundError,
    ValidationError,
)
from uniffy.core.models.calendar.event import CalendarEvent
from uniffy.core.models.calendar.exception import RecurrenceException
from uniffy.core.models.calendar.provider_push import PushOperation
from uniffy.core.realtime.limits import validate_document_size
from uniffy.core.realtime.live import load_live_document
from uniffy.core.realtime.merge import merge_plain_text
from uniffy.core.realtime.storage import lock_document
from uniffy.core.types import (
    AttendeeStatus,
    ContentType,
    EventStatus,
    RecurrenceEditScope,
    RecurrencePattern,
)
from uniffy.domains.chat.lifecycle import ChannelCallLifecycle
from uniffy.domains.permissions.continuation import ContentContinuation
from uniffy.domains.scheduling.calendar.connections.outbox import stage_provider_push
from uniffy.domains.scheduling.calendar.events.notifications import (
    publish_event_change,
    publish_event_times,
)
from uniffy.domains.scheduling.calendar.events.recurrence.parts import (
    guests_of,
    keep_day,
    part_of,
    stage_guests,
)
from uniffy.domains.scheduling.calendar.events.recurrence.relocation import (
    SeriesExceptions,
    finish_days,
    load_series_exceptions,
    stage_days,
    stage_goes_on_as,
)
from uniffy.domains.scheduling.calendar.events.recurrence.withdrawal import (
    finish_withdrawn,
    stage_following_overrides,
)
from uniffy.domains.scheduling.calendar.events.tags import EventTagOperations
from uniffy.domains.scheduling.calendar.mail.outbox import CalendarMailKind, stage_event_mail
from uniffy.domains.scheduling.calendar.mail.staging import (
    MAIL_TRIGGERING_ACTIONS,
    stage_cancellation_mail,
    stage_change_mail,
    stage_withdrawal_mail,
)
from uniffy.domains.scheduling.calendar.occurrences import OccurrenceReference, as_seen
from uniffy.domains.scheduling.calendar.queries import get_event_for_update
from uniffy.domains.scheduling.calendar.recurrence import series_end_bound
from uniffy.domains.scheduling.calendar.series import Series, first_day_left, moved_days
from uniffy.domains.scheduling.rooms.events import EventBookingOperations

logger = logger.bind(component="scheduling.calendar.events.recurrence.mutations")


class RecurrenceMutationOperations:
    def __init__(self, events: object) -> None:
        self.events = events
        self.session = events.session

    async def _description(
        self, master: CalendarEvent, base: str | None, updates: dict[str, object]
    ) -> str:
        """Copies start from the master's live text, buffered edits included; the master stays."""
        document = await load_live_document(
            self.events.buffer, self.session, (ContentType.CALENDAR_EVENT, master.id)
        )
        live = document.text() if document is not None else master.description or ""
        incoming = updates.get("description")
        if incoming is None:
            return live
        if not isinstance(incoming, str):
            raise ValidationError("description", "Description must be text")
        merged = merge_plain_text(base=base, live=live, incoming=incoming)
        validate_document_size(merged)
        return merged

    async def _day_of(
        self, master: CalendarEvent, day: date
    ) -> tuple[SeriesExceptions, CalendarEvent | None]:
        """The exceptions of a series, and the row of this day when it was edited before."""
        exceptions = await load_series_exceptions(self.events, master.id)
        if day in exceptions.cancelled or not Series.of(master).holds(day):
            raise NotFoundError("CalendarEvent", OccurrenceReference(master.id, day).id)
        return exceptions, exceptions.edited.get(day)

    async def _stage_first_day_gone(
        self,
        master: CalendarEvent,
        exceptions: SeriesExceptions,
        day: date,
        edited: CalendarEvent | None = None,
    ) -> bool:
        """Whether the series starts on a later day now, for people and for its room."""
        series = Series.of(master)
        if first_day_left(series, exceptions.days) != day:
            return False
        next_day = first_day_left(series, exceptions.days | {day})
        await EventBookingOperations(self.session).stage_first_day_gone(
            master.id,
            None if next_day is None else series.span_on(next_day),
            edited if edited is None or edited.status != EventStatus.CANCELLED else None,
        )
        return True

    async def _finish_first_day_gone(self, master: CalendarEvent) -> None:
        (seen,) = await as_seen(self.session, [master])
        await publish_event_times(master, seen)
        try:
            await self.events._index_for_search(master)
        except Exception:
            logger.opt(exception=True).warning("Series search projection failed")

    async def cancel_occurrence(
        self,
        user_id: UUID,
        organization_id: UUID,
        event_id: UUID,
        occurrence_date: date,
    ) -> None:
        """Cancel a single occurrence of a recurring event."""
        await lock_document(self.session, (ContentType.CALENDAR_EVENT, event_id))
        event = await get_event_for_update(self.session, event_id, organization_id)
        if not event:
            raise NotFoundError("CalendarEvent", event_id)

        await self.events._require_edit(user_id, organization_id, event)

        if event.recurrence_pattern == RecurrencePattern.NONE:
            raise NotFoundError("Not a recurring event", event_id)

        exceptions, edited = await self._day_of(event, occurrence_date)
        if edited is not None:
            await self.events.delete(user_id, organization_id, edited.id)
            return
        starts_later = await self._stage_first_day_gone(event, exceptions, occurrence_date)

        exception = RecurrenceException(
            event_id=event_id,
            original_date=occurrence_date,
            is_cancelled=True,
        )
        self.session.add(exception)

        await self.events._reschedule_master_reminder_rows(event)

        await self.events._log_activity(
            event_id,
            user_id,
            "recurrence_changed",
            field_id="cancelled_occurrence",
            new_value=occurrence_date.isoformat(),
        )

        await stage_cancellation_mail(
            self.session, event, actor_id=user_id, occurrence_date=occurrence_date
        )

        await stage_provider_push(
            self.session,
            organization_id=organization_id,
            event_ids=[event_id],
            operation=PushOperation.DELETE_OCCURRENCE,
            actor_id=user_id,
            occurrence_date=occurrence_date,
        )
        await self.session.commit()
        await publish_event_change(event)
        if starts_later:
            await self._finish_first_day_gone(event)

    async def edit_single_occurrence(
        self,
        user_id: UUID,
        organization_id: UUID,
        event_id: UUID,
        occurrence_date: date,
        base_description: str | None = None,
        *,
        call_lifecycle: ChannelCallLifecycle,
        **updates: object,
    ) -> CalendarEvent:
        """Materialize an override event for a single recurring occurrence."""
        await lock_document(self.session, (ContentType.CALENDAR_EVENT, event_id))
        master = await get_event_for_update(self.session, event_id, organization_id)
        if not master:
            raise NotFoundError("CalendarEvent", event_id)

        await self.events._require_edit(user_id, organization_id, master)

        if master.recurrence_pattern == RecurrencePattern.NONE:
            raise NotFoundError("Not a recurring event", event_id)

        exceptions, edited = await self._day_of(master, occurrence_date)
        if edited is not None:
            return await self.events.update(
                user_id,
                organization_id,
                edited.id,
                base_description=base_description,
                call_lifecycle=call_lifecycle,
                **updates,
            )

        description = await self._description(master, base_description, updates)
        if "description" in updates:  # noqa: PLR2004
            updates["description"] = description

        # Only the explicitly requested fields are diffed; the override's own
        # start/end come from the occurrence date, which is not a user edit.
        edited_before = {
            name: value
            for name, value in self.events._activity_snapshot(master).items()
            if name in updates
        }

        occ_start, occ_end = Series.of(master).span_on(occurrence_date)

        override = part_of(
            master,
            updates,
            description=description,
            start_time=occ_start,
            end_time=occ_end,
            recurrence_pattern=RecurrencePattern.NONE,
            recurrence_id=master.id,
        )
        self.session.add(override)
        await self.session.flush()
        starts_later = await self._stage_first_day_gone(
            master, exceptions, occurrence_date, override
        )

        exception = RecurrenceException(
            event_id=event_id,
            original_date=occurrence_date,
            is_cancelled=False,
            override_event_id=override.id,
        )
        self.session.add(exception)

        await stage_guests(self.session, master.id, override.id)
        guests = await guests_of(self.session, override.id)
        active_attendee_ids = [
            guest.user_id for guest in guests if guest.status != AttendeeStatus.DECLINED
        ]

        if override.reminders and active_attendee_ids:
            await self.events._create_reminder_rows(
                override,
                active_attendee_ids,
                override.reminders,
            )
        await self.events._reschedule_master_reminder_rows(master)

        staged_tags = await EventTagOperations(self.events).stage_copy_tags(
            organization_id=organization_id,
            actor_id=user_id,
            source_event_id=master.id,
            target_event_id=override.id,
        )

        await self.events._log_activity(
            master.id,
            user_id,
            "recurrence_changed",
            field_id="occurrence_override",
            new_value=occurrence_date.isoformat(),
        )
        await self.events._log_activity(override.id, user_id, "created")
        changed_actions = await self.events._log_field_changes(override, user_id, edited_before)

        if master.status != EventStatus.CANCELLED and override.status == EventStatus.CANCELLED:
            await stage_cancellation_mail(
                self.session,
                master,
                actor_id=user_id,
                occurrence_date=occurrence_date,
                event_id=master.id,
            )
        elif changed_actions & MAIL_TRIGGERING_ACTIONS:
            # The message describes the series, because that is what the
            # document carries: the moved occurrence rides in it as the
            # RECURRENCE-ID sibling a client matches against its own copy.
            master.ical_sequence += 1
            await stage_change_mail(
                self.session,
                master,
                actor_id=user_id,
                actions=changed_actions,
            )
        await stage_provider_push(
            self.session,
            organization_id=organization_id,
            event_ids=[master.id],
            operation=PushOperation.UPSERT_OCCURRENCE,
            actor_id=user_id,
            occurrence_date=occurrence_date,
        )
        await self.session.commit()
        await publish_event_change(master)

        await EventTagOperations(self.events).finish_copy_tags(staged_tags)
        try:
            await self.events._index_for_search(override, skip_member_lookup=True)
        except Exception:
            logger.opt(exception=True).warning("Occurrence search projection failed")
        if starts_later:
            await self._finish_first_day_gone(master)
        if master.status != EventStatus.CANCELLED and override.status == EventStatus.CANCELLED:
            await self.events._emit_cancellation_notification(
                override, user_id, organization_id, occurrence_date=occurrence_date
            )

        return override

    async def edit_this_and_following(
        self,
        user_id: UUID,
        organization_id: UUID,
        event_id: UUID,
        occurrence_date: date,
        base_description: str | None = None,
        *,
        call_lifecycle: ChannelCallLifecycle,
        **updates: object,
    ) -> CalendarEvent:
        """Split a recurring series at `occurrence_date` and apply updates.

        Without a day before it there is nothing to split off, so the edit is one of the whole
        series.
        """
        await lock_document(self.session, (ContentType.CALENDAR_EVENT, event_id))
        master = await get_event_for_update(self.session, event_id, organization_id)
        if not master:
            raise NotFoundError("CalendarEvent", event_id)

        await self.events._require_edit(user_id, organization_id, master)

        if master.recurrence_pattern == RecurrencePattern.NONE:
            raise NotFoundError("Not a recurring event", event_id)

        exceptions, edited = await self._day_of(master, occurrence_date)
        before = Series.of(master)
        if exceptions.first_day_kept(before) == occurrence_date:
            return await self.events.update(
                user_id,
                organization_id,
                event_id,
                base_description=base_description,
                recurrence_edit_scope=RecurrenceEditScope.ALL_EVENTS,
                occurrence_date=occurrence_date,
                call_lifecycle=call_lifecycle,
                **updates,
            )

        description = await self._description(master, base_description, updates)
        if "description" in updates:  # noqa: PLR2004
            updates["description"] = description

        edited_before = {
            name: value
            for name, value in self.events._activity_snapshot(master).items()
            if name in updates
        }

        event_zone = master.timezone or "UTC"
        # The new series inherits what is left of the original one: its end date as is, and its
        # number of times minus what the old series spends.
        rest = before.starting_on(occurrence_date)
        new_config = dict(rest.config or {})

        # A rule change scoped to "this and following" defines the new series
        # outright, bounds included, instead of inheriting the original ones.
        new_pattern = master.recurrence_pattern
        requested_config = updates.pop("recurrence_config", None)
        if isinstance(requested_config, dict):
            new_config = dict(requested_config)
            if new_config.get("pattern"):
                new_pattern = RecurrencePattern(new_config["pattern"])

        config = dict(before.config or {})
        config["end_date"] = series_end_bound(occurrence_date, event_zone)
        master.recurrence_config = config
        master.updated_at = datetime.now(UTC)

        new_event = part_of(
            master,
            updates,
            description=description,
            start_time=rest.start_time,
            end_time=rest.end_time,
            recurrence_pattern=new_pattern,
            recurrence_config=new_config,
        )
        self.session.add(new_event)
        await self.session.flush()

        await stage_guests(self.session, master.id, new_event.id)
        goes_on_as = edited if new_pattern == RecurrencePattern.NONE else None
        if goes_on_as is not None:
            await stage_goes_on_as(self.events, goes_on_as, new_event, actor_id=user_id)
            keep_day(new_event, goes_on_as, updates)
        guests = await guests_of(self.session, new_event.id)
        active_attendee_ids = [
            guest.user_id for guest in guests if guest.status != AttendeeStatus.DECLINED
        ]

        ends_early = (
            master.status != EventStatus.CANCELLED and new_event.status == EventStatus.CANCELLED
        )
        withdrawn = (
            await stage_following_overrides(
                self.session, master, occurrence_date, self.events.buffer
            )
            if ends_early
            else []
        )
        following = exceptions.since(occurrence_date, cancelled_only=ends_early)
        after = Series.of(new_event)
        days = await stage_days(
            self.events,
            following,
            moved_days(before, after, following.days, since=occurrence_date),
            source=master,
            target=new_event,
            before=before,
            after=after,
            actor_id=user_id,
            goes_on_as=goes_on_as,
        )

        if new_event.reminders and active_attendee_ids:
            await self.events._create_reminder_rows(
                new_event,
                active_attendee_ids,
                new_event.reminders,
            )
        await self.events._reschedule_master_reminder_rows(master)

        staged_tags = await EventTagOperations(self.events).stage_copy_tags(
            organization_id=organization_id,
            actor_id=user_id,
            source_event_id=master.id,
            target_event_id=new_event.id,
        )
        members = ContentContinuation(self.session, self.events.search_indexer)
        await members.stage_members(
            actor_user_id=user_id,
            organization_id=organization_id,
            content_type=ContentType.CALENDAR_EVENT,
            source_id=master.id,
            target_id=new_event.id,
            note="Split from a recurring event",
        )

        await self.events._log_activity(
            master.id,
            user_id,
            "recurrence_changed",
            field_id="series_split",
            new_value=occurrence_date.isoformat(),
        )
        await self.events._log_activity(new_event.id, user_id, "created")
        await self.events._log_field_changes(new_event, user_id, edited_before)

        if ends_early:
            await stage_withdrawal_mail(
                self.session,
                master,
                actor_id=user_id,
                occurrence_date=occurrence_date,
                this_and_following=True,
            )
        else:
            # A split is two series from here on: the one everybody holds now
            # stops earlier, and the one taking over is theirs to accept.
            master.ical_sequence += 1
            await stage_change_mail(
                self.session,
                master,
                actor_id=user_id,
                actions={"recurrence_changed"},
            )
            await stage_event_mail(
                self.session,
                organization_id=organization_id,
                event_id=new_event.id,
                title=new_event.title,
                recipient_ids=[guest.user_id for guest in guests if guest.user_id != user_id],
                kind=CalendarMailKind.INVITATION,
                actor_user_id=user_id,
            )
        await stage_provider_push(
            self.session,
            organization_id=organization_id,
            event_ids=[master.id, new_event.id],
            operation=PushOperation.UPSERT,
            actor_id=user_id,
        )
        await self.session.commit()
        await publish_event_change(master, access_changed=True)

        await EventTagOperations(self.events).finish_copy_tags(staged_tags)
        await finish_withdrawn(self.events.search_indexer, withdrawn)
        await finish_days(self.events, days)
        try:
            await self.events._index_for_search(new_event)
        except Exception:
            logger.opt(exception=True).warning("Split series search projection failed")
        await members.finish_members(ContentType.CALENDAR_EVENT, new_event.id)
        if ends_early:
            await self.events._emit_cancellation_notification(
                new_event,
                user_id,
                organization_id,
            )

        return new_event
