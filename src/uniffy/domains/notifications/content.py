from typing import Any
from uuid import UUID

from loguru import logger
from uniffy_proto.notifications.v1.notifications_pb import (
    ContentAccessChangedPayload,
    ContentChangedPayload,
)

from uniffy.core.converters.common_proto import CONTENT_TYPE_FROM_PROTO
from uniffy.core.database import SessionFactory
from uniffy.core.events.realtime import ContentAccessAction
from uniffy.core.types import ContentType
from uniffy.domains.notifications.recipients import recipient_can_view
from uniffy.domains.permissions.access import ResourceKey

logger = logger.bind(component="notifications.content")


async def project_content_change(
    payload: dict[str, Any],
    user_id: UUID,
    organization_id: UUID,
    session_factory: SessionFactory,
) -> ContentChangedPayload | None:
    try:
        content_type = CONTENT_TYPE_FROM_PROTO.get(payload.get("content_type"))
        if content_type not in {ContentType.TASK, ContentType.CALENDAR_EVENT, ContentType.CALENDAR}:
            return None
        content_id = UUID(payload["content_id"])
        if not await recipient_can_view(
            session_factory,
            organization_id=organization_id,
            user_id=user_id,
            key=ResourceKey(content_type, content_id),
        ):
            return None
        return ContentChangedPayload(
            content_type=payload["content_type"], content_id=str(content_id)
        )
    except Exception:
        logger.opt(exception=True).warning("content-change recipient gate failed; dropping hint")
        return None


async def project_access_change(
    payload: dict[str, Any],
    user_id: UUID,
    organization_id: UUID,
    session_factory: SessionFactory,
) -> ContentAccessChangedPayload | None:
    """Every action but a task change was already addressed to its audience by the publisher."""
    try:
        if payload.get("action") == ContentAccessAction.TASKS_CHANGED:
            content_type = CONTENT_TYPE_FROM_PROTO.get(payload.get("content_type"))
            if content_type is not ContentType.PROJECT or not await recipient_can_view(
                session_factory,
                organization_id=organization_id,
                user_id=user_id,
                key=ResourceKey(content_type, UUID(payload["content_id"])),
            ):
                return None
        return ContentAccessChangedPayload(
            content_type=payload.get("content_type", 0),
            content_id=payload.get("content_id", ""),
            action=payload.get("action", ""),
        )
    except Exception:
        logger.opt(exception=True).warning("access-change recipient gate failed; dropping hint")
        return None
