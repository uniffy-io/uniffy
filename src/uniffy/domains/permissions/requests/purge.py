"""Parent-destruction contract for access requests."""

from collections.abc import Sequence
from uuid import UUID

from sqlalchemy import delete
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.models.permissions.content_access_request import ContentAccessRequest
from uniffy.core.types import ContentType


async def stage_access_request_purge(
    session: AsyncSession,
    *,
    organization_id: UUID,
    content_type: ContentType,
    content_ids: Sequence[UUID],
) -> int:
    """No actor gate: the caller is destroying the content these requests ask for, and commits."""
    if not content_ids:
        return 0
    removed = await session.execute(
        delete(ContentAccessRequest)
        .where(
            ContentAccessRequest.organization_id == organization_id,
            # What would receive the grant: a request made through a message names its channel.
            ContentAccessRequest.canonical_content_type == content_type,
            ContentAccessRequest.canonical_content_id.in_(content_ids),
        )
        .execution_options(synchronize_session=False)
    )
    return int(removed.rowcount or 0)
