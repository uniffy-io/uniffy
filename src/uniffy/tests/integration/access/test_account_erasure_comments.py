"""What erasing an account leaves of the person's comments and comment reactions, on real rows."""

from datetime import UTC, datetime
from uuid import UUID

import pytest
from sqlalchemy import func, select

from uniffy.core.models.comments.comment import Comment
from uniffy.core.models.comments.comment_reaction import CommentReaction
from uniffy.core.types import ContentType, generate_id
from uniffy.core.users.erasure import ErasureScope, ErasureServices
from uniffy.domains.comments.erasure import erase_comments_content
from uniffy.domains.comments.purge import stage_comment_purge
from uniffy.tests.integration.access.recording_search import recording_indexer
from uniffy.tests.integration.access.recording_storage import RecordingStorage

pytestmark = pytest.mark.asyncio(loop_scope="session")

_EMOJI = "ok"
_ANCHOR = {"quote": "the sentence I selected"}
_ELSEWHERE = "in another organization"
_THEIRS = "their view"
_KEPT = "on the admin's note"


async def _erase(
    session,
    access,
    *,
    organization_continues: bool = True,
    delete_authored_content: bool = False,
) -> None:
    await erase_comments_content(
        session,
        ErasureScope(
            user_id=access.member_id,
            organization_id=access.org_id,
            organization_continues=organization_continues,
            delete_authored_content=delete_authored_content,
        ),
        ErasureServices(search_indexer=recording_indexer(), storage=RecordingStorage()),
    )


async def _comment(
    session,
    access,
    author_id: UUID,
    body: str,
    *,
    content_id: UUID | None = None,
    parent: Comment | None = None,
    organization_id: UUID | None = None,
    **fields,
) -> Comment:
    """On the admin's own note unless told otherwise: content the erasure leaves in place."""
    comment = Comment(
        organization_id=organization_id or access.org_id,
        content_type=ContentType.NOTE,
        content_id=content_id or access.admin_note_id,
        parent_comment_id=parent.id if parent else None,
        author_id=author_id,
        body=body,
        **fields,
    )
    session.add(comment)
    await session.commit()
    return comment


async def _react(session, comment: Comment, user_id: UUID) -> None:
    session.add(CommentReaction(comment_id=comment.id, user_id=user_id, emoji=_EMOJI))
    await session.commit()


async def _fresh(session, comment: Comment) -> Comment | None:
    return (
        await session.execute(
            select(Comment).where(Comment.id == comment.id).execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()


async def _reactors(session, comment: Comment) -> list[UUID]:
    return list(
        (
            await session.execute(
                select(CommentReaction.user_id).where(CommentReaction.comment_id == comment.id)
            )
        ).scalars()
    )


class TestSurvivingContent:
    async def test_comments_stay_and_the_persons_reactions_go(self, session, access) -> None:
        said = await _comment(session, access, access.member_id, "my view", anchor_data=_ANCHOR)
        answer = await _comment(session, access, access.peer_id, "agreed", parent=said)
        await _react(session, answer, access.member_id)
        await _react(session, answer, access.peer_id)
        await _react(session, said, access.peer_id)

        await _erase(session, access)

        kept = await _fresh(session, said)
        assert (kept.body, kept.is_deleted, kept.author_id) == ("my view", False, access.member_id)
        assert kept.anchor_data == _ANCHOR
        assert await _reactors(session, answer) == [access.peer_id]
        assert await _reactors(session, said) == [access.peer_id]

    async def test_a_comment_the_person_had_deleted_loses_its_text(self, session, access) -> None:
        withdrawn = await _comment(
            session,
            access,
            access.member_id,
            "said in anger",
            anchor_data=_ANCHOR,
            is_deleted=True,
            deleted_at=datetime.now(UTC),
        )

        await _erase(session, access)

        scrubbed = await _fresh(session, withdrawn)
        assert (scrubbed.body, scrubbed.anchor_data, scrubbed.is_deleted) == ("", None, True)

    async def test_authored_comments_become_empty_markers_on_request(self, session, access) -> None:
        said = await _comment(session, access, access.member_id, "my view", anchor_data=_ANCHOR)
        answer = await _comment(session, access, access.peer_id, "agreed", parent=said)
        await _react(session, said, access.peer_id)
        await _react(session, said, access.member_id)
        elsewhere = await _comment(
            session,
            access,
            access.member_id,
            _ELSEWHERE,
            organization_id=access.other_org_id,
        )

        await _erase(session, access, delete_authored_content=True)

        marker = await _fresh(session, said)
        assert (marker.body, marker.anchor_data, marker.is_deleted) == ("", None, True)
        assert marker.deleted_at is not None
        reply = await _fresh(session, answer)
        assert (reply.body, reply.is_deleted, reply.parent_comment_id) == ("agreed", False, said.id)
        assert await _reactors(session, said) == [access.peer_id]
        # Another organization's rows belong to another run.
        assert (await _fresh(session, elsewhere)).body == _ELSEWHERE

    async def test_an_organization_that_does_not_continue_keeps_no_text(
        self, session, access
    ) -> None:
        said = await _comment(session, access, access.member_id, "my view")
        other = await _comment(session, access, access.peer_id, _THEIRS)

        await _erase(session, access, organization_continues=False)

        marker = await _fresh(session, said)
        assert (marker.body, marker.is_deleted) == ("", True)
        assert (await _fresh(session, other)).body == _THEIRS


class TestDestroyedContent:
    async def test_comments_on_content_that_is_gone_are_removed(self, session, access) -> None:
        destroyed_note_id = generate_id()
        orphan = await _comment(
            session, access, access.member_id, "on my private note", content_id=destroyed_note_id
        )
        under = await _comment(
            session,
            access,
            access.peer_id,
            "a reply under it",
            content_id=destroyed_note_id,
            parent=orphan,
        )
        await _react(session, orphan, access.peer_id)
        kept = await _comment(session, access, access.member_id, _KEPT)

        await _erase(session, access)

        assert await _fresh(session, orphan) is None
        assert await _fresh(session, under) is None
        assert await _reactors(session, orphan) == []
        assert (await _fresh(session, kept)).body == _KEPT

    async def test_the_purge_contract_takes_every_comment_on_the_content(
        self, session, access
    ) -> None:
        destroyed_note_id = generate_id()
        mine = await _comment(
            session, access, access.member_id, "mine", content_id=destroyed_note_id
        )
        theirs = await _comment(
            session, access, access.peer_id, "theirs", content_id=destroyed_note_id
        )
        await _react(session, theirs, access.owner_id)
        kept = await _comment(session, access, access.peer_id, _KEPT)

        removed = await stage_comment_purge(
            session,
            organization_id=access.org_id,
            content_type=ContentType.NOTE,
            content_ids=[destroyed_note_id],
        )
        await session.commit()

        assert removed == len([mine, theirs])
        assert await _fresh(session, mine) is None
        assert await _fresh(session, theirs) is None
        assert await _reactors(session, theirs) == []
        assert await _fresh(session, kept) is not None


class TestRepeatedRun:
    async def test_a_second_run_changes_nothing(self, session, access) -> None:
        said = await _comment(session, access, access.member_id, "my view", anchor_data=_ANCHOR)
        await _comment(session, access, access.peer_id, "agreed", parent=said)
        await _react(session, said, access.member_id)
        await _comment(session, access, access.member_id, "gone", content_id=generate_id())

        async def state() -> list[tuple]:
            rows = await session.execute(
                select(
                    Comment.id,
                    Comment.body,
                    Comment.is_deleted,
                    Comment.deleted_at,
                    Comment.updated_at,
                )
                .where(Comment.organization_id == access.org_id)
                .order_by(Comment.id)
            )
            reactions = (
                await session.execute(
                    select(func.count())
                    .select_from(CommentReaction)
                    .where(
                        CommentReaction.comment_id.in_(
                            select(Comment.id).where(Comment.organization_id == access.org_id)
                        )
                    )
                )
            ).scalar_one()
            return [*(tuple(row) for row in rows), (reactions,)]

        await _erase(session, access, delete_authored_content=True)
        first = await state()
        await _erase(session, access, delete_authored_content=True)

        assert await state() == first
