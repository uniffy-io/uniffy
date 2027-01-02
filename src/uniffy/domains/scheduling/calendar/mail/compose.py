"""Building and sending one event message."""

from dataclasses import dataclass, field, replace
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.auth.tokens import create_event_response_token
from uniffy.core.mail import MailResult, MailSender
from uniffy.core.mail.parts import CalendarMethod, CalendarPart, MailAttachment
from uniffy.core.models.calendar.attendee import EventAttendee
from uniffy.core.models.calendar.event import CalendarEvent
from uniffy.core.models.login.user import User
from uniffy.domains.notifications.delivery.outbox import RecipientContext
from uniffy.domains.notifications.delivery.timing import resolve_timezone
from uniffy.domains.scheduling.calendar.ical.assemble import build_exports
from uniffy.domains.scheduling.calendar.ical.emit import EventExport, serialize_events
from uniffy.domains.scheduling.calendar.mail.context import (
    RespondLinks,
    build_context,
    preferences_url,
    respond_links,
)
from uniffy.domains.scheduling.calendar.mail.outbox import CalendarMailKind, EventMailRequest
from uniffy.domains.scheduling.calendar.mail.staging import describe_changes
from uniffy.domains.scheduling.calendar.mail.withdrawal import withdrawal_document
from uniffy.domains.scheduling.calendar.occurrences import as_seen

ATTACHMENT_FILENAME = "invite.ics"

_TEMPLATES: dict[CalendarMailKind, str] = {
    CalendarMailKind.INVITATION: "calendar/invitation",
    CalendarMailKind.CHANGE: "calendar/change",
    CalendarMailKind.CANCELLATION: "calendar/cancellation",
}

_METHODS: dict[CalendarMailKind, CalendarMethod] = {
    CalendarMailKind.INVITATION: CalendarMethod.REQUEST,
    # An update is a fresh REQUEST at a higher sequence, not its own method.
    CalendarMailKind.CHANGE: CalendarMethod.REQUEST,
    CalendarMailKind.CANCELLATION: CalendarMethod.CANCEL,
}


@dataclass
class EventMailBundle:
    """Everything one message about an event needs."""

    event: CalendarEvent
    # The event the way its guests see it; a series can start later than its row says.
    seen: CalendarEvent
    organizer_name: str
    attendee_ids: set[UUID] = field(default_factory=set)
    attendee_names: list[str] = field(default_factory=list)
    exports: list[EventExport] = field(default_factory=list)


async def load_bundle(
    session: AsyncSession, event_id: UUID, recipient_id: UUID
) -> EventMailBundle | None:
    """The event as its organizer sees it, without the days the recipient is blocked on."""
    event = await session.get(CalendarEvent, event_id)
    if event is None:
        return None

    organizer = await session.get(User, event.organizer_id)
    roster = (
        await session.execute(
            select(User.id, User.full_name, User.username, User.email)
            .join(EventAttendee, EventAttendee.user_id == User.id)
            .where(EventAttendee.event_id == event_id)
        )
    ).all()

    (seen,) = await as_seen(session, [event])
    return EventMailBundle(
        event=event,
        seen=seen,
        organizer_name=_display_name(organizer),
        attendee_ids={user_id for user_id, _, _, _ in roster},
        attendee_names=[full or username or email for _, full, username, email in roster],
        exports=await build_exports(
            session,
            [event],
            viewer_id=event.organizer_id,
            organization_id=event.organization_id,
            reader_id=recipient_id,
        ),
    )


def build_message_document(
    bundle: EventMailBundle, request: EventMailRequest, *, recipient_email: str | None = None
) -> bytes:
    """Occurrence cancellations retain the original recurrence identity."""
    method = _METHODS[request.kind]
    visible_exports = bundle.exports
    if bundle.event.guest_list_hidden and request.recipient_id != bundle.event.organizer_id:
        visible_exports = [_recipient_export(export, recipient_email) for export in visible_exports]
    series = visible_exports[0] if visible_exports else None
    if request.occurrence_date is not None:
        # A withdrawal names the organizer and everyone it affects, or the
        # receiving client has nothing to match against its own copy.
        return serialize_events(
            [
                EventExport(
                    event=bundle.event,
                    organizer=series.organizer if series else None,
                    attendees=series.attendees if series else (),
                    sequence=bundle.event.ical_sequence,
                    occurrence_date=request.occurrence_date,
                )
            ],
            method=method.value,
        )
    exports = [
        replace(
            export,
            overrides=tuple(
                replace(override, sequence=bundle.event.ical_sequence)
                for override in export.overrides
            ),
            sequence=bundle.event.ical_sequence,
        )
        for export in visible_exports
    ] or [EventExport(event=bundle.event, sequence=bundle.event.ical_sequence)]
    return serialize_events(exports, method=method.value)


def _recipient_export(export: EventExport, recipient_email: str | None) -> EventExport:
    visible_emails = {recipient_email}
    if export.organizer:
        visible_emails.add(export.organizer.email)
    return replace(
        export,
        attendees=tuple(a for a in export.attendees if a.person.email in visible_emails),
        overrides=tuple(_recipient_export(item, recipient_email) for item in export.overrides),
    )


async def send_event_mail(
    request: EventMailRequest,
    bundle: EventMailBundle,
    recipient: RecipientContext,
    *,
    sender: MailSender,
) -> MailResult:
    """Send one message; the caller owns what its outcome does to the row."""
    document = build_message_document(bundle, request, recipient_email=recipient.user.email)
    context = build_context(
        bundle.seen,
        organization_name=recipient.organization.name,
        organizer_name=bundle.organizer_name,
        recipient_timezone=str(resolve_timezone(recipient.timezone)),
        attendee_names=(
            []
            if bundle.event.guest_list_hidden and request.recipient_id != bundle.event.organizer_id
            else bundle.attendee_names
        ),
        respond=_respond_links_for(request),
        changes=describe_changes(request.changes),
        occurrence_date=request.occurrence_date,
    )

    return await sender.send(
        recipient_email=recipient.user.email,
        template_name=_TEMPLATES[request.kind],
        context=context,
        organization_id=request.organization_id,
        user_id=request.recipient_id,
        idempotency_key=f"calendar-mail:{request.delivery_id}",
        calendar_part=CalendarPart(document=document, method=_METHODS[request.kind]),
        attachments=[MailAttachment(filename=ATTACHMENT_FILENAME, content=document)],
    )


async def send_withdrawal_mail(
    request: EventMailRequest,
    recipient: RecipientContext,
    *,
    sender: MailSender,
) -> MailResult:
    withdrawal = request.withdrawal
    if withdrawal is None:
        raise ValueError("Withdrawal identity required")
    document = withdrawal_document(withdrawal, recipient.user.email)
    return await sender.send(
        recipient_email=recipient.user.email,
        template_name="calendar/withdrawal",
        context={
            "organization_name": recipient.organization.name,
            "preferences_url": preferences_url(),
            "this_and_following": withdrawal.this_and_following,
        },
        organization_id=request.organization_id,
        user_id=request.recipient_id,
        idempotency_key=f"calendar-mail:{request.delivery_id}",
        calendar_part=CalendarPart(document=document, method=CalendarMethod.CANCEL),
        attachments=[MailAttachment(filename=ATTACHMENT_FILENAME, content=document)],
    )


def _display_name(user: User | None) -> str:
    if user is None:
        return ""
    return user.full_name or user.username or user.email


def _respond_links_for(request: EventMailRequest) -> RespondLinks:
    """A withdrawn meeting has nothing left to answer."""
    if request.kind is CalendarMailKind.CANCELLATION:
        return RespondLinks()
    return respond_links(
        create_event_response_token(request.recipient_id, request.organization_id, request.event_id)
    )
