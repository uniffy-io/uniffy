"""Notices about connected accounts, staged with the row change that causes them."""

from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.events import NotificationEvent, emit_notification
from uniffy.core.events.bus import stage_notification_events
from uniffy.core.models.calendar.connection import CalendarConnection, CalendarProvider
from uniffy.core.types import NotificationType

PROVIDER_LABELS = {
    CalendarProvider.GOOGLE: "Google Calendar",
    CalendarProvider.MICROSOFT: "Outlook",
}


async def stage_reconnect_notice(
    session: AsyncSession, connection: CalendarConnection
) -> list[UUID]:
    """Stage the one notice per break; the caller commits it with the status change."""
    label = PROVIDER_LABELS[connection.provider]
    with stage_notification_events(session) as staged:
        await emit_notification(
            NotificationEvent(
                notification_type=NotificationType.CALENDAR_CONNECTION_NEEDS_RECONNECT,
                organization_id=connection.organization_id,
                actor_id=None,
                title=f"Reconnect {label}",
                body=(
                    f"Uniffy stopped syncing {connection.account_email}. "
                    "Connect the account again to resume."
                ),
                target_user_ids=[connection.owner_id],
                metadata={
                    "connection_id": str(connection.id),
                    "provider": connection.provider.value,
                },
            )
        )
    return list(staged)


async def stage_conflict_notice(
    session: AsyncSession,
    *,
    organization_id: UUID,
    user_id: UUID,
    event_id: UUID,
    event_title: str,
    provider: CalendarProvider,
    source_urn: str,
) -> list[UUID]:
    label = PROVIDER_LABELS[provider]
    with stage_notification_events(session) as staged:
        await emit_notification(
            NotificationEvent(
                notification_type=NotificationType.CALENDAR_SYNC_CONFLICT,
                organization_id=organization_id,
                actor_id=None,
                title=f"{event_title} was changed in {label}",
                body=(
                    f"Your change was replaced by a newer edit in {label}. "
                    "It is kept in the event's activity."
                ),
                source_urn=source_urn,
                target_user_ids=[user_id],
                metadata={"event_id": str(event_id), "provider": provider.value},
            )
        )
    return list(staged)
