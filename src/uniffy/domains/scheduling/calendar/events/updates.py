"""Calendar operations."""

from datetime import UTC, date, datetime
from uuid import UUID

from loguru import logger
from sqlalchemy import and_, select
from sqlalchemy import update as sa_update

from uniffy.core.audit import write_audit_event
from uniffy.core.audit.actions import Action
from uniffy.core.content.mentions import publish_mention_state
from uniffy.core.content.references import extract_all_outgoing_references
from uniffy.core.errors import (
    NotFoundError,
    ValidationError,
)
from uniffy.core.events import (
    emit_notification,
)
from uniffy.core.events.realtime import ContentAccessAction
from uniffy.core.models.audit.event import AuditResourceType
from uniffy.core.models.calendar.attendee import EventAttendee
from uniffy.core.models.calendar.event import CalendarEvent
from uniffy.core.models.calendar.provider_push import PushOperation
from uniffy.core.realtime.live import TextMerge, stage_text_merge
from uniffy.core.realtime.publisher import publish_content_replace, publish_perm_change
from uniffy.core.realtime.storage import lock_document
from uniffy.core.search.indexer import build_content_urn
from uniffy.core.types import (
    AttendeeRole,
    AttendeeStatus,
    ContentType,
    EventStatus,
    EventTransparency,
    EventVisibility,
    RecurrenceEditScope,
    RecurrencePattern,
)
from uniffy.domains.chat.lifecycle import ChannelCallLifecycle
from uniffy.domains.files.attachments.inline import stage_inline_reconciliation
from uniffy.domains.scheduling.calendar.calendars.access import require_calendar_edit
from uniffy.domains.scheduling.calendar.calendars.relocation import stage_ical_uid_release
from uniffy.domains.scheduling.calendar.calendars.search import (
    enqueue_calendar_search_acl_refresh,
    record_calendar_search_acl_refresh,
)
from uniffy.domains.scheduling.calendar.connections.outbox import stage_provider_push
from uniffy.domains.scheduling.calendar.events.notifications import (
    invitation_notifications,
    publish_event_change,
)
from uniffy.domains.scheduling.calendar.events.recurrence.relocation import SeriesChange
from uniffy.domains.scheduling.calendar.mail.outbox import (
    CalendarMailKind,
    retire_pending_event_mail,
    stage_event_mail,
)
from uniffy.domains.scheduling.calendar.mail.staging import (
    MAIL_TRIGGERING_ACTIONS,
    stage_cancellation_mail,
    stage_change_mail,
)
from uniffy.domains.scheduling.calendar.occurrences import as_seen
from uniffy.domains.scheduling.calendar.recurrence import check_rule
from uniffy.domains.scheduling.rooms.events import EventBookingOperations
from uniffy.domains.search.rename import propagate_rename
from uniffy.domains.tags.operations import TagOperations

logger = logger.bind(component="scheduling.calendar.events.updates")


class EventUpdateOperations:
    def __init__(self, events: object) -> None:
        self.events = events

    async def update(
        self,
        user_id: UUID,
        organization_id: UUID,
        event_id: UUID,
        title: str | None = None,
        description: str | None = None,
        start_time: datetime | None = None,
        end_time: datetime | None = None,
        is_all_day: bool | None = None,
        timezone: str | None = None,
        location: str | None = None,
        meeting_url: str | None = None,
        calendar_id: UUID | None = None,
        category_id: UUID | None = None,
        recurrence_config: dict | None = None,
        is_focus_time: bool | None = None,
        tag_ids: list[UUID] | None = None,
        linked_resources: list[dict] | None = None,
        attendee_ids: list[UUID] | None = None,
        reminders: list[int] | None = None,
        recurrence_edit_scope: RecurrenceEditScope | None = None,
        occurrence_date: date | None = None,
        room_id: str | None = None,
        channel_id: str | None = None,
        channel_auto_created: bool | None = None,
        status: EventStatus | None = None,
        visibility: EventVisibility | None = None,
        transparency: EventTransparency | None = None,
        is_out_of_office: bool | None = None,
        *,
        call_lifecycle: ChannelCallLifecycle,
        base_description: str | None = None,
    ) -> CalendarEvent:
        """Update an existing event.

        Access-policy changes go through `permissions.v1.MembersService`.
        `status` is occurrence-scopable (a cancelled occurrence stays visible as
        an override row); `visibility`, `transparency`, and `is_out_of_office`
        apply to the whole series.

        Times and rule of a series count from its first day that takes place, as
        readers get them, and so does the returned event.
        """
        if recurrence_config is not None:
            check_rule(recurrence_config)
        if recurrence_edit_scope and occurrence_date:
            scoped_to_occurrences = recurrence_edit_scope in (
                RecurrenceEditScope.THIS_EVENT,
                RecurrenceEditScope.THIS_AND_FOLLOWING,
            )
            if scoped_to_occurrences:
                real_event_id = self.events._parse_master_event_id(event_id)
                updates = self.events._collect_update_kwargs(
                    title=title,
                    description=description,
                    start_time=start_time,
                    end_time=end_time,
                    is_all_day=is_all_day,
                    timezone=timezone,
                    location=location,
                    meeting_url=meeting_url,
                    category_id=category_id,
                    is_focus_time=is_focus_time,
                    reminders=reminders,
                    status=status,
                )
                # A save that reported success and kept nothing of these would mislead the caller.
                unscopable = self.events._collect_update_kwargs(
                    calendar_id=calendar_id,
                    tag_ids=tag_ids,
                    linked_resources=linked_resources,
                    attendee_ids=attendee_ids,
                    room_id=room_id,
                    channel_id=channel_id,
                    visibility=visibility,
                    transparency=transparency,
                    is_out_of_office=is_out_of_office,
                )
                if recurrence_edit_scope == RecurrenceEditScope.THIS_AND_FOLLOWING:
                    if recurrence_config is not None:
                        updates["recurrence_config"] = recurrence_config
                elif recurrence_config is not None:
                    unscopable["recurrence_config"] = recurrence_config
                if unscopable:
                    scope_label = (
                        "a single occurrence"
                        if recurrence_edit_scope == RecurrenceEditScope.THIS_EVENT
                        else "this and following occurrences"
                    )
                    raise ValidationError(
                        "recurrence_edit_scope",
                        f"These changes cannot be applied to {scope_label}: "
                        f"{', '.join(sorted(unscopable))}. Apply them to the whole series.",
                    )
                if recurrence_edit_scope == RecurrenceEditScope.THIS_EVENT:
                    return await self.events.edit_single_occurrence(
                        user_id,
                        organization_id,
                        real_event_id,
                        occurrence_date,
                        base_description=base_description,
                        call_lifecycle=call_lifecycle,
                        **updates,
                    )
                return await self.events.edit_this_and_following(
                    user_id,
                    organization_id,
                    real_event_id,
                    occurrence_date,
                    base_description=base_description,
                    call_lifecycle=call_lifecycle,
                    **updates,
                )

        await lock_document(
            self.events.session, (ContentType.CALENDAR_EVENT, event_id), organization_id
        )
        event = await self.events._fetch_by_id(event_id, organization_id)
        if not event:
            raise NotFoundError("CalendarEvent", event_id)

        await self.events.session.refresh(event)
        await self.events._require_edit(user_id, organization_id, event)

        series = await SeriesChange.begin(self.events, event, occurrence_date)
        ends_series = (recurrence_config or {}).get("pattern") == RecurrencePattern.NONE
        if series is not None and ends_series and (first := await series.stage_stop(user_id)):
            # The one day that stays is the first, with what somebody changed on it.
            title = first.title if title is None else title
            if description is None:
                description, base_description = first.description, event.description or ""
            start_time = first.start_time if start_time is None else start_time
            end_time = first.end_time if end_time is None else end_time
            is_all_day = first.is_all_day if is_all_day is None else is_all_day
            timezone = first.timezone if timezone is None else timezone
            location = first.location if location is None else location
            if meeting_url is None and first.meeting_url != event.meeting_url:
                meeting_url = first.meeting_url or ""
            if channel_id is None and first.channel_id != event.channel_id:
                channel_id = str(first.channel_id or "")
                channel_auto_created = first.channel_auto_created
            category_id = first.category_id if category_id is None else category_id
            is_focus_time = first.is_focus_time if is_focus_time is None else is_focus_time
            reminders = first.reminders if reminders is None else reminders
            status = first.status if status is None else status
        schedule_changed = any(
            value is not None
            for value in (start_time, end_time, is_all_day, timezone, recurrence_config)
        )

        old_title = event.title
        old_start_time = event.start_time
        old_end_time = event.end_time
        activity_before = self.events._activity_snapshot(event)

        title_changed = title is not None and title != event.title

        old_references = list(event.outgoing_references) if event.outgoing_references else None

        if base_description is not None and description == base_description:
            # An unchanged description is a metadata save; it must not checkpoint live edits.
            description = None
        merge: TextMerge | None = None
        if description is not None:
            # Merged before any row changes, so a retryable live-state failure leaves none behind.
            merge = await stage_text_merge(
                self.events.buffer,
                self.events.session,
                (ContentType.CALENDAR_EVENT, event_id),
                organization_id,
                user_id,
                base=base_description,
                stored=event.description or "",
                incoming=description,
            )
            event.description = merge.text
            event.outgoing_references = (
                extract_all_outgoing_references(event.description, organization_id) or None
            )
        if title is not None:
            event.title = title
        if series is not None and schedule_changed:
            series.open()
        if start_time is not None:
            event.start_time = start_time
        if end_time is not None:
            event.end_time = end_time
        if is_all_day is not None:
            event.is_all_day = is_all_day
        if timezone is not None:
            event.timezone = timezone
        if location is not None:
            event.location = location
        if meeting_url is not None:
            event.meeting_url = meeting_url
        await self.events._apply_channel_binding_update(
            user_id,
            organization_id,
            event,
            channel_id,
            meeting_url is not None,
            channel_auto_created=bool(channel_auto_created),
        )
        previous_calendar_id = event.calendar_id
        calendar_moved = calendar_id is not None and calendar_id != event.calendar_id
        if calendar_moved:
            if event.recurrence_id is not None:
                # Access resolves through the series' calendar, so one edited
                # occurrence cannot live on a different one.
                raise ValidationError("calendar_id", "Move the whole series instead.")
            # The calendar decides who can read the series, so moving it is a
            # sharing change: it takes the same role as changing the event's access.
            await self.events._require_manage(user_id, organization_id, event)
            await require_calendar_edit(self.events.session, user_id, organization_id, calendar_id)
            await stage_ical_uid_release(
                self.events.session,
                organization_id,
                select(CalendarEvent.id).where(
                    CalendarEvent.organization_id == organization_id,
                    (CalendarEvent.id == event.id) | (CalendarEvent.recurrence_id == event.id),
                ),
                calendar_id,
            )
        if calendar_id is not None:
            event.calendar_id = calendar_id
        if category_id is not None:
            event.category_id = category_id
        if recurrence_config is not None:
            event.recurrence_config = recurrence_config
            if recurrence_config.get("pattern"):
                event.recurrence_pattern = RecurrencePattern(recurrence_config["pattern"])
        if series is not None and schedule_changed:
            await series.settle(actor_id=user_id, rule_edited=recurrence_config is not None)
        if is_focus_time is not None:
            event.is_focus_time = is_focus_time
        old_status = event.status
        if status is not None:
            event.status = status
        for_every_day = {
            name: value
            for name, value in self.events._collect_update_kwargs(
                visibility=visibility,
                transparency=transparency,
                is_out_of_office=is_out_of_office,
            ).items()
            if value != getattr(event, name)
        }
        for name, value in for_every_day.items():
            setattr(event, name, value)
        if series is not None and for_every_day:
            series.every_day_changed = True
        if calendar_moved:
            for_every_day["calendar_id"] = calendar_id
        if for_every_day:
            # Edited days share these with their series, whatever else somebody changed on them.
            await self.events.session.execute(
                sa_update(CalendarEvent)
                .where(
                    CalendarEvent.organization_id == organization_id,
                    CalendarEvent.recurrence_id == event.id,
                )
                .values(**for_every_day)
            )
        if linked_resources is not None:
            event.linked_resources = linked_resources
        if reminders is not None:
            event.reminders = reminders

        reminders_changed = reminders is not None
        if reminders_changed or schedule_changed:
            effective_reminders = reminders if reminders is not None else (event.reminders or [])
            await self.events._delete_reminder_rows(event.id)
            if effective_reminders:
                stmt = select(EventAttendee.user_id).where(
                    and_(
                        EventAttendee.event_id == event.id,
                        EventAttendee.status != AttendeeStatus.DECLINED,
                    )
                )
                result = await self.events.session.execute(stmt)
                active_user_ids = [row[0] for row in result.all()]
                if active_user_ids:
                    await self.events._create_reminder_rows(
                        event,
                        active_user_ids,
                        effective_reminders,
                    )

        became_cancelled = old_status != EventStatus.CANCELLED and (
            event.status == EventStatus.CANCELLED
        )
        became_active = old_status == EventStatus.CANCELLED and (
            event.status != EventStatus.CANCELLED
        )
        if became_cancelled:
            # A cancelled event must not remind anyone; mirrors the decline path.
            await self.events._delete_reminder_rows(event.id)
        elif became_active and event.reminders and not (reminders_changed or schedule_changed):
            stmt = select(EventAttendee.user_id).where(
                and_(
                    EventAttendee.event_id == event.id,
                    EventAttendee.status != AttendeeStatus.DECLINED,
                )
            )
            result = await self.events.session.execute(stmt)
            active_user_ids = [row[0] for row in result.all()]
            if active_user_ids:
                await self.events._create_reminder_rows(
                    event,
                    active_user_ids,
                    event.reminders,
                )

        newly_invited_ids: list[UUID] = []
        removed_attendee_ids: list[UUID] = []
        if attendee_ids is not None:
            attendee_ids, invited_via = await self.events._expand_group_attendees(
                user_id, organization_id, attendee_ids
            )
            stmt = select(EventAttendee).where(EventAttendee.event_id == event.id)
            result = await self.events.session.execute(stmt)
            existing_attendees = result.scalars().all()
            existing_map = {a.user_id: a for a in existing_attendees}

            current_ids = set(existing_map.keys())
            new_ids = set(attendee_ids)

            for uid in current_ids - new_ids:
                attendee = existing_map[uid]
                if attendee.user_id != event.organizer_id:
                    await self.events.session.delete(attendee)
                    removed_attendee_ids.append(uid)

            for uid in new_ids - current_ids:
                if uid != event.organizer_id:
                    attendee = EventAttendee(
                        event_id=event.id,
                        user_id=uid,
                        status=AttendeeStatus.PENDING,
                        role=AttendeeRole.REQUIRED,
                        invited_via_group_id=invited_via.get(uid),
                    )
                    self.events.session.add(attendee)
                    newly_invited_ids.append(uid)

        event.updated_at = datetime.now(UTC)

        changed_actions = await self.events._log_field_changes(event, user_id, activity_before)
        if newly_invited_ids:
            await self.events._log_activity(
                event.id,
                user_id,
                "attendees_added",
                new_value=",".join(str(uid) for uid in newly_invited_ids),
            )
        if removed_attendee_ids:
            await self.events._log_activity(
                event.id,
                user_id,
                "attendees_removed",
                previous_value=",".join(str(uid) for uid in removed_attendee_ids),
            )

        staged_room = await self.events._stage_auto_created_room_members(
            event,
            added=newly_invited_ids,
            removed=removed_attendee_ids,
            call_lifecycle=call_lifecycle,
        )

        await stage_event_mail(
            self.events.session,
            organization_id=organization_id,
            event_id=event.id,
            title=event.title,
            recipient_ids=newly_invited_ids,
            kind=CalendarMailKind.INVITATION,
            actor_user_id=user_id,
        )
        if became_cancelled:
            await stage_cancellation_mail(self.events.session, event, actor_id=user_id)
        elif changed_actions & MAIL_TRIGGERING_ACTIONS:
            # Clients ignore an update whose sequence has not moved.
            event.ical_sequence += 1
            await stage_change_mail(
                self.events.session,
                event,
                actor_id=user_id,
                actions=changed_actions,
                # Somebody invited by this same edit gets the invitation, which
                # already states the new time; a change notice as well is noise.
                exclude=set(newly_invited_ids),
            )
        # A message not yet sent must not reach somebody just uninvited.
        await retire_pending_event_mail(
            self.events.session, event.id, removed_attendee_ids, datetime.now(UTC)
        )

        if calendar_moved:
            await write_audit_event(
                self.events.session,
                organization_id=organization_id,
                actor_user_id=user_id,
                action=Action.CALENDAR_EVENT_MOVED,
                resource_type=AuditResourceType.CALENDAR_EVENT,
                resource_id=event_id,
                details={
                    "previous_calendar_id": (
                        str(previous_calendar_id) if previous_calendar_id else None
                    ),
                    "new_calendar_id": str(event.calendar_id),
                },
            )
            await record_calendar_search_acl_refresh(
                self.events.session, organization_id, event.calendar_id
            )

        if merge is not None:
            await stage_inline_reconciliation(
                self.events.session, ContentType.CALENDAR_EVENT, event.id, organization_id
            )
        await stage_provider_push(
            self.events.session,
            organization_id=organization_id,
            event_ids=[event.id],
            operation=PushOperation.UPSERT,
            actor_id=user_id,
        )
        await self.events.session.commit()
        if merge is not None:
            await merge.after_commit()
        await self.events.session.refresh(event)
        await publish_event_change(
            event,
            access_changed=(
                calendar_moved
                or visibility is not None
                or attendee_ids is not None
                or (series is not None and series.access_changed)
            ),
        )
        if visibility is not None or attendee_ids is not None:
            await publish_perm_change(ContentType.CALENDAR_EVENT, event.id, None, None)
        if merge is not None:
            await publish_content_replace(ContentType.CALENDAR_EVENT, event.id)
        if series is not None:
            await series.finish()
        (seen,) = await as_seen(self.events.session, [event])

        if tag_ids is not None:
            tag_ops = TagOperations(
                self.events.session,
                self.events.search_indexer,
            )
            await tag_ops.replace_manual_tags(
                actor_id=user_id,
                organization_id=organization_id,
                content_urn=build_content_urn(self.events.content_type, event.id),
                tag_ids=tag_ids,
            )

        try:
            await self.events._index_for_search(event)
        except Exception:
            if not calendar_moved:
                raise
            logger.opt(exception=True).warning(
                "Moved event search projection deferred", event_id=str(event_id)
            )
        if calendar_moved:
            await enqueue_calendar_search_acl_refresh(event.calendar_id)
        if attendee_ids is not None and series is not None:
            await self.events._refresh_search_attendees(event)

        # Rename propagation rewrites mention labels inside other people's
        # documents; a private event's title must not be written there.
        if title_changed and event.visibility != EventVisibility.PRIVATE:
            try:
                event_urn = build_content_urn(ContentType.CALENDAR_EVENT, event.id)
                await propagate_rename(
                    session=self.events.session,
                    organization_id=organization_id,
                    target_urn=event_urn,
                    new_label=event.title,
                    buffer=self.events.buffer,
                )
            except Exception:
                logger.opt(exception=True).warning(
                    "Failed to propagate calendar event rename to mentions", event_id=str(event_id)
                )

        if newly_invited_ids:
            await self.events._publish_attendee_access_change(
                event,
                newly_invited_ids,
                ContentAccessAction.GRANTED,
            )
            for notification in invitation_notifications(
                event, user_id, newly_invited_ids, invited_via
            ):
                await emit_notification(notification)

        if removed_attendee_ids:
            await self.events._publish_attendee_access_change(
                event,
                removed_attendee_ids,
                ContentAccessAction.REVOKED,
            )

        if became_cancelled:
            await self.events._emit_cancellation_notification(event, user_id, organization_id)

        if merge is not None:
            if attendee_ids is not None:
                current_attendee_ids = set(attendee_ids)
            else:
                stmt = select(EventAttendee.user_id).where(EventAttendee.event_id == event.id)
                result = await self.events.session.execute(stmt)
                current_attendee_ids = set(result.scalars().all())
            await self.events.emit_mention_notifications(
                event,
                user_id,
                organization_id,
                old_references,
                {user_id} | current_attendee_ids,
            )

        mention_changes: dict[str, str] = {}
        if event.title != old_title:
            mention_changes["title"] = event.title
        if event.start_time != old_start_time:
            mention_changes["start_time"] = seen.start_time.isoformat()
        if event.end_time != old_end_time:
            mention_changes["end_time"] = seen.end_time.isoformat()
        if event.status != old_status:
            mention_changes["event_status"] = event.status.value

        # The mention-state pubsub payload is gated per recipient on can_view
        # only; a private event's title must not ride it to share-grant viewers.
        if event.visibility == EventVisibility.PRIVATE:
            mention_changes.pop("title", None)

        if mention_changes:
            try:
                event_urn = build_content_urn(ContentType.CALENDAR_EVENT, event.id)
                await publish_mention_state(
                    organization_id=organization_id,
                    urn=event_urn,
                    changes=mention_changes,
                )
            except Exception:
                logger.opt(exception=True).warning(
                    "Failed to publish calendar event mention state change", event_id=str(event_id)
                )

        if room_id is not None:
            await EventBookingOperations(self.events.session).replace(
                user_id=user_id,
                organization_id=organization_id,
                event_id=event_id,
                room_id=UUID(room_id) if room_id else None,
                start_time=seen.start_time,
                end_time=seen.end_time,
                title=event.title,
            )

        await self.events._finish_auto_created_room_members(event, staged_room)

        return seen if series is None else await series.answer(seen)
