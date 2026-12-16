"""Parent-destruction contract for comments."""

from collections.abc import Sequence
from uuid import UUID

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.models.comments.comment import Comment
from uniffy.core.models.comments.comment_reaction import CommentReaction
from uniffy.core.types import ContentType


async def stage_comment_purge(
    session: AsyncSession,
    *,
    organization_id: UUID,
    content_type: ContentType,
    content_ids: Sequence[UUID],
) -> int:
    """No actor gate: the caller is destroying the content these comments hang off, and commits."""
    if not content_ids:
        return 0
    on_content = (
        Comment.organization_id == organization_id,
        Comment.content_type == content_type,
        Comment.content_id.in_(content_ids),
    )
    await session.execute(
        delete(CommentReaction).where(
            CommentReaction.comment_id.in_(select(Comment.id).where(*on_content))
        )
    )
    removed = await session.execute(delete(Comment).where(*on_content))
    return int(removed.rowcount or 0)
