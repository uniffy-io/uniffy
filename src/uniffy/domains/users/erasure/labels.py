"""Replace the erased person's name where other people's text froze it inside a mention."""

from uuid import UUID

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.content.references import replace_mention_label
from uniffy.core.errors import UnavailableError
from uniffy.core.models.comments.comment import Comment
from uniffy.core.realtime.buffer import UpdateBuffer
from uniffy.core.users.erasure import ERASED_DISPLAY_NAME
from uniffy.domains.search.rename import propagate_rename

_BATCH_SIZE = 200


class MentionScrubIncompleteError(UnavailableError):
    """Some documents kept the name because their live edits could not be read; retry later."""


def user_urn(user_id: UUID) -> str:
    return f"urn:uniffy:content:USER:{user_id}"


async def scrub_mention_labels(
    session: AsyncSession, organization_id: UUID, user_id: UUID, *, buffer: UpdateBuffer
) -> None:
    """A mention stores the display name next to the URN, so the name outlives the account
    in every document and comment that mentioned the person. Chat rewrites its own messages,
    because their search documents quote the label and only chat can index them again.
    """
    urn = user_urn(user_id)
    await _scrub_comments(session, organization_id, urn)
    # Trashed documents too: one that is restored later must not bring the name back.
    outcome = await propagate_rename(
        session, organization_id, urn, ERASED_DISPLAY_NAME, buffer=buffer, include_trashed=True
    )
    if not outcome.complete:
        # The step stays open, so the next run renames what is left before the account is
        # scrubbed. Documents already renamed are visited again but not rewritten.
        raise MentionScrubIncompleteError(
            f"{outcome.skipped} documents kept the name; the realtime buffer was "
            f"{'read' if outcome.buffer_scanned else 'unreadable'}"
        )


async def _scrub_comments(session: AsyncSession, organization_id: UUID, urn: str) -> None:
    last_id: UUID | None = None
    while True:
        query = (
            select(Comment.id, Comment.body)
            .where(
                Comment.organization_id == organization_id,
                Comment.body.contains(urn, autoescape=True),
            )
            .order_by(Comment.id)
            .limit(_BATCH_SIZE)
        )
        if last_id is not None:
            query = query.where(Comment.id > last_id)
        rows = (await session.execute(query)).all()
        if not rows:
            return
        for comment_id, body in rows:
            renamed = replace_mention_label(body, urn, ERASED_DISPLAY_NAME)
            if renamed != body:
                await session.execute(
                    update(Comment).where(Comment.id == comment_id).values(body=renamed)
                )
        await session.commit()
        last_id = rows[-1][0]
