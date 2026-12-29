"""Web Push (VAPID) delivery adapter."""

from datetime import UTC, datetime
from typing import Any
from uuid import UUID

from loguru import logger
from pywebpush import WebPushException, webpush
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.auth.sessions import session_is_live
from uniffy.core.config.push import get_vapid_config
from uniffy.core.events.types import NotificationEvent
from uniffy.core.json_codec import dumps_str
from uniffy.core.models.login.user_session import UserSession
from uniffy.core.models.notifications.push_subscription import PushSubscription
from uniffy.domains.notifications.converters import notification_type_to_proto
from uniffy.domains.notifications.delivery.base import DeliveryAdapter, NotificationChannel
from uniffy.domains.notifications.delivery.suppression import (
    InterruptiveDeliveryContext,
    should_suppress_interruptive_delivery,
)

logger = logger.bind(component="notifications.delivery.push")

_GONE = 410


class PushAdapter(DeliveryAdapter):
    """Web Push delivery via VAPID; 410 endpoints are pruned on send."""

    @property
    def channel_name(self) -> NotificationChannel:
        return NotificationChannel.BROWSER

    async def deliver(
        self,
        user_id: UUID,
        event: NotificationEvent,
    ) -> bool:
        # No DB session - real path is ``deliver_with_session``.
        logger.debug(f"Push deliver() called without session: user={user_id} title={event.title}")
        return False

    async def deliver_with_session(
        self,
        session: AsyncSession,
        user_id: UUID,
        event: NotificationEvent,
        *,
        notification_overrides: dict[str, Any] | None = None,
        suppression_context: InterruptiveDeliveryContext | None = None,
    ) -> bool:
        """Send to the endpoints of live sessions, and prune the ones the push service dropped."""
        if suppression_context is not None and should_suppress_interruptive_delivery(
            notification_overrides,
            suppression_context,
        ):
            logger.debug(f"Push suppressed by quiet hours or DND for user {user_id}")
            return False

        vapid_config = get_vapid_config()
        if not vapid_config:
            logger.debug("Push skipped: VAPID not configured")
            return False

        result = await session.execute(
            select(PushSubscription)
            .join(UserSession, UserSession.id == PushSubscription.session_id)
            .where(PushSubscription.user_id == user_id, session_is_live())
        )
        subscriptions = list(result.scalars().all())

        if not subscriptions:
            logger.debug(f"Push skipped: no live subscriptions for user {user_id}")
            return False

        # The worker resolves the click target from these; it cannot map a URN to a
        # route on its own, and the route table is frontend-owned.
        payload = dumps_str({
            "event_id": str(event.event_id),
            "title": event.title,
            "body": event.body or "",
            "source_urn": event.source_urn or "",
            "notification_type": notification_type_to_proto(event.notification_type),
            "metadata": {k: str(v) for k, v in (event.metadata or {}).items() if v is not None},
        })

        delivered = 0
        stale: list[PushSubscription] = []

        for sub in subscriptions:
            try:
                webpush(
                    subscription_info={
                        "endpoint": sub.endpoint,
                        "keys": {
                            "p256dh": sub.p256dh_key,
                            "auth": sub.auth_key,
                        },
                    },
                    data=payload,
                    vapid_private_key=vapid_config.private_key,
                    vapid_claims={"sub": vapid_config.contact_email},
                )
                delivered += 1
                sub.last_used_at = datetime.now(UTC)
            except WebPushException as e:
                # A response object is falsy for every 4xx and 5xx status.
                status = e.response.status_code if e.response is not None else None
                if status == _GONE:
                    logger.info(f"Push subscription expired (410), removing: {sub.endpoint[:60]}")
                    stale.append(sub)
                else:
                    logger.warning(
                        f"Push delivery failed for {sub.endpoint[:60]}: status={status} {e}"
                    )
            except Exception as e:
                logger.warning(f"Push delivery error for {sub.endpoint[:60]}: {e}")

        for sub in stale:
            await session.delete(sub)

        return delivered > 0
