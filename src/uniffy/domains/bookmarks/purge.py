"""Parent-destruction contract for bookmarks."""

from collections.abc import Sequence
from uuid import UUID

from sqlalchemy import delete
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.models.bookmarks.bookmark import Bookmark
from uniffy.core.search.indexer import build_content_urn
from uniffy.core.types import ContentType


async def stage_bookmark_purge(
    session: AsyncSession,
    *,
    organization_id: UUID,
    content_type: ContentType,
    content_ids: Sequence[UUID],
) -> int:
    """No actor gate: the caller is destroying the content every member bookmarked, and commits."""
    if not content_ids:
        return 0
    removed = await session.execute(
        delete(Bookmark)
        .where(
            Bookmark.organization_id == organization_id,
            Bookmark.urn.in_([build_content_urn(content_type, id_) for id_ in content_ids]),
        )
        .execution_options(synchronize_session=False)
    )
    return int(removed.rowcount or 0)
