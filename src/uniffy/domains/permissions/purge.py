"""Parent-destruction contract for explicit grants."""

from collections.abc import Sequence
from uuid import UUID

from sqlalchemy import delete
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.models.permissions.content_member import ContentMember
from uniffy.core.types import ContentType


async def stage_grant_purge(
    session: AsyncSession,
    *,
    organization_id: UUID,
    content_type: ContentType,
    content_ids: Sequence[UUID],
) -> int:
    """No actor gate and no member events: the content the grants were on is being destroyed,
    so there is nothing left to audit a change of access to. The caller commits.
    """
    if not content_ids:
        return 0
    removed = await session.execute(
        delete(ContentMember)
        .where(
            ContentMember.organization_id == organization_id,
            ContentMember.content_type == content_type,
            ContentMember.content_id.in_(content_ids),
        )
        .execution_options(synchronize_session=False)
    )
    return int(removed.rowcount or 0)
