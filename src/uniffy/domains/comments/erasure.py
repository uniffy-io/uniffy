"""What erasing an account does to the person's comments and comment reactions."""

from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import ColumnElement, delete, exists, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.models.calendar.event import CalendarEvent
from uniffy.core.models.comments.comment import Comment
from uniffy.core.models.comments.comment_reaction import CommentReaction
from uniffy.core.models.files.file import File
from uniffy.core.models.notes.note import Note
from uniffy.core.models.projects.project import Project
from uniffy.core.models.projects.task import Task
from uniffy.core.search.indexer import build_content_urn
from uniffy.core.types import ContentType
from uniffy.core.users.erasure import ErasureScope, ErasureServices, register_organization_eraser
from uniffy.core.users.relabel import relabel_cut_preview, relabel_text, stage_preview_relabel
from uniffy.infrastructure.database.session import allow_long_statements

_BATCH = 200
# How much of a comment its notifications quote.
_SNIPPET_LENGTH = 140

# Every type a comment can hang off; a comment whose target row is gone has nothing to show under.
_TARGETS = (
    (ContentType.NOTE, Note.id),
    (ContentType.FILE, File.id),
    (ContentType.CALENDAR_EVENT, CalendarEvent.id),
    (ContentType.PROJECT, Project.id),
    (ContentType.TASK, Task.id),
)


async def erase_comments_content(
    session: AsyncSession, scope: ErasureScope, services: ErasureServices
) -> None:
    del services  # comments keep nothing outside PostgreSQL
    await _remove_reactions(session, scope)
    if not scope.membership_ended:
        await _delete_orphaned_comments(session, scope)
        # An organization nobody is left in keeps none of what the person wrote.
        destroys_authored = scope.delete_authored_content or not scope.organization_continues
        await _blank_comments(session, scope, include_live=destroys_authored)
    await _relabel_comments(session, scope)


def _authored(scope: ErasureScope) -> tuple[ColumnElement[bool], ...]:
    return (
        Comment.organization_id == scope.organization_id,
        Comment.author_id == scope.user_id,
    )


async def _remove_reactions(session: AsyncSession, scope: ErasureScope) -> None:
    in_organization = exists(
        select(Comment.id).where(
            Comment.id == CommentReaction.comment_id,
            Comment.organization_id == scope.organization_id,
        )
    )
    await session.execute(
        delete(CommentReaction).where(CommentReaction.user_id == scope.user_id, in_organization)
    )
    await session.commit()


async def _delete_orphaned_comments(session: AsyncSession, scope: ErasureScope) -> None:
    """Replies and reactions under a removed comment leave through their foreign keys."""
    for content_type, target_id in _TARGETS:
        orphaned = (
            select(Comment.id)
            .where(
                *_authored(scope),
                Comment.content_type == content_type,
                ~exists(select(target_id).where(target_id == Comment.content_id)),
            )
            .limit(_BATCH)
        )
        while True:
            comment_ids = list((await session.execute(orphaned)).scalars().all())
            if not comment_ids:
                break
            await session.execute(delete(Comment).where(Comment.id.in_(comment_ids)))
            await session.commit()


async def _blank_comments(session: AsyncSession, scope: ErasureScope, *, include_live: bool) -> None:
    """The row stays as a deleted marker so replies keep their place; a comment the person had
    already deleted is hidden but still holds its text, so it is emptied either way.
    """
    conditions = [*_authored(scope)]
    if not include_live:
        conditions.append(Comment.is_deleted.is_(True))
    last_id: UUID | None = None
    while True:
        query = (
            select(Comment)
            .where(*conditions)
            .order_by(Comment.id)
            .limit(_BATCH)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        if last_id is not None:
            query = query.where(Comment.id > last_id)
        comments = (await session.execute(query)).scalars().all()
        if not comments:
            return
        last_id = comments[-1].id
        now = datetime.now(UTC)
        for comment in comments:
            comment.body = ""
            comment.anchor_data = None
            if not comment.is_deleted:
                comment.is_deleted = True
                comment.deleted_at = now
        await session.commit()


async def _relabel_comments(session: AsyncSession, scope: ErasureScope) -> None:
    """Anyone's comment that mentions the person, and the notifications that quote its start."""
    urn = build_content_urn(ContentType.USER, scope.user_id)
    last_id: UUID | None = None
    while True:
        await allow_long_statements(session)
        query = (
            select(Comment.id, Comment.content_type, Comment.content_id, Comment.body)
            .where(
                Comment.organization_id == scope.organization_id,
                Comment.body.contains(urn, autoescape=True),
            )
            .order_by(Comment.id)
            .limit(_BATCH)
            .with_for_update()
        )
        if last_id is not None:
            query = query.where(Comment.id > last_id)
        comments = (await session.execute(query)).all()
        if not comments:
            await session.commit()
            return
        for comment in comments:
            renamed = relabel_text(comment.body, urn)
            if renamed == comment.body:
                continue
            await session.execute(
                update(Comment)
                .where(Comment.id == comment.id)
                .values(body=renamed)
                .execution_options(synchronize_session=False)
            )
            quoted = " ".join(comment.body.split())
            preview = relabel_cut_preview(quoted, _SNIPPET_LENGTH, urn)
            if preview is not None:
                await stage_preview_relabel(
                    session,
                    scope.organization_id,
                    build_content_urn(comment.content_type, comment.content_id),
                    previous=f"{quoted[:_SNIPPET_LENGTH]}...",
                    renamed=f"{preview}...",
                )
        await session.commit()
        last_id = comments[-1].id


def register_comments_erasure() -> None:
    register_organization_eraser("comments", erase_comments_content)
