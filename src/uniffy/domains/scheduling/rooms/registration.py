"""Rooms content-registry bindings."""

from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.content.registry import register_content_loader
from uniffy.core.models.rooms.room import Room
from uniffy.core.types import ContentType


async def _load_room(
    session: AsyncSession,
    organization_id: UUID,
    content_id: UUID,
) -> Room | None:
    result = await session.execute(
        select(Room).where(
            Room.id == content_id,
            Room.organization_id == organization_id,
        )
    )
    return result.scalar_one_or_none()


def register_room_content() -> None:
    register_content_loader(ContentType.ROOM, _load_room)
