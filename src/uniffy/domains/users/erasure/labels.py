"""Replace the erased person's name where other people's text froze it inside a mention."""

from uuid import UUID

from loguru import logger
from sqlalchemy import Text, Uuid, bindparam, text
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.errors import UnavailableError
from uniffy.core.jobs import enqueue_job_reconnecting
from uniffy.core.models.login.group import Group
from uniffy.core.models.tags.tag import Tag
from uniffy.core.realtime.buffer import UpdateBuffer
from uniffy.core.search import SearchIndexer
from uniffy.core.search.indexer import build_content_urn
from uniffy.core.types import ContentType
from uniffy.core.users.erasure import ERASED_DISPLAY_NAME
from uniffy.core.users.erasure_text import tables_with_mentions
from uniffy.core.users.relabel import relabel_table
from uniffy.domains.directory.groups.projection import TeamSearchIndexer
from uniffy.domains.search.rename import propagate_rename
from uniffy.domains.tags.jobs.contracts import REINDEX_TAG_DOC
from uniffy.infrastructure.database.session import allow_long_statements

logger = logger.bind(component="users.erasure.labels")

_TEAMS = str(Group.__tablename__)
_TAGS = str(Tag.__tablename__)
_NOTICE_TABLES = ("notifications", "notification_email_deliveries")
_NOTICE_BATCH = 1000


class MentionScrubIncompleteError(UnavailableError):
    """Some documents kept the name because their live edits could not be read; retry later."""


async def scrub_mention_labels(
    session: AsyncSession,
    organization_id: UUID,
    user_id: UUID,
    *,
    buffer: UpdateBuffer,
    search_indexer: SearchIndexer,
) -> None:
    """A mention stores the display name next to the URN, so the name outlives the account
    wherever somebody mentioned the person. Domains whose search documents quote the label have
    rewritten their own text by now; what is left has none, or takes them from here.
    """
    await _drop_notices_about(session, organization_id, user_id)
    # First, because it also renews the search documents of what it renames. Trashed documents
    # too: one that is restored later must not bring the name back.
    outcome = await propagate_rename(
        session,
        organization_id,
        build_content_urn(ContentType.USER, user_id),
        ERASED_DISPLAY_NAME,
        buffer=buffer,
        everywhere=True,
    )
    for table in tables_with_mentions():
        async for row_ids in relabel_table(session, organization_id, user_id, table):
            await _refresh_search(session, search_indexer, organization_id, table, row_ids)
    if not outcome.complete:
        # The step stays open, so the next run renames what is left before the account is
        # scrubbed. Documents already renamed are visited again but not rewritten.
        raise MentionScrubIncompleteError(
            f"{outcome.skipped} documents kept the name; the realtime buffer was "
            f"{'read' if outcome.buffer_scanned else 'unreadable'}"
        )


async def _refresh_search(
    session: AsyncSession,
    search_indexer: SearchIndexer,
    organization_id: UUID,
    table: str,
    row_ids: list[UUID],
) -> None:
    """The rows are renamed already, so no later run repeats what a failure here skips."""
    try:
        if table == _TEAMS:
            # The rename went past the session, which may still hold the old rows.
            session.expire_all()
            await TeamSearchIndexer(session, search_indexer).sync_teams(organization_id, row_ids)
        elif table == _TAGS:
            for tag_id in row_ids:
                await enqueue_job_reconnecting(REINDEX_TAG_DOC, str(organization_id), str(tag_id))
    except Exception:
        logger.opt(exception=True).warning(
            "Search kept a description with an erased name",
            organization_id=str(organization_id),
            table=table,
        )


async def _drop_notices_about(session: AsyncSession, organization_id: UUID, user_id: UUID) -> None:
    """A notice the system sent about the person names them in its title and has no actor to find
    it by, for example a timesheet submitted on schedule. Its metadata says whom it is about.
    """
    for table in _NOTICE_TABLES:
        statement = text(
            f'DELETE FROM "{table}" WHERE id IN ('
            f'SELECT id FROM "{table}" WHERE organization_id = :organization_id '
            "AND notification_metadata ->> 'user_id' = :user_id LIMIT :batch)"
        ).bindparams(bindparam("organization_id", type_=Uuid()), bindparam("user_id", type_=Text()))
        values = {
            "organization_id": organization_id,
            "user_id": str(user_id),
            "batch": _NOTICE_BATCH,
        }
        while True:
            await allow_long_statements(session)
            dropped = (await session.execute(statement, values)).rowcount
            await session.commit()
            if not dropped:
                break
