"""What a hard-deleted note owns outside its own row."""

from dataclasses import dataclass
from uuid import UUID

from loguru import logger
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.realtime.buffer import UpdateBuffer
from uniffy.core.realtime.lifecycle import stage_hard_delete
from uniffy.core.realtime.live import AfterCommit
from uniffy.core.search.indexer import SearchIndexer, build_content_urn
from uniffy.core.storage import ObjectStorage
from uniffy.core.types import ContentType
from uniffy.domains.files.attachments.purge import purge_attachments_for_content
from uniffy.domains.tags.context import ContentTagMutations, StagedTagRemoval

logger = logger.bind(component="notes.hierarchy.purge")


@dataclass(frozen=True, slots=True)
class StagedNotePurge:
    note_ids: tuple[UUID, ...]
    settle: tuple[AfterCommit, ...]
    tag_removals: tuple[StagedTagRemoval, ...]


async def stage_note_purge(
    session: AsyncSession,
    buffer: UpdateBuffer,
    storage: ObjectStorage,
    search_indexer: SearchIndexer,
    *,
    organization_id: UUID,
    actor_id: UUID,
    note_ids: list[UUID],
) -> StagedNotePurge:
    """Stage the realtime state, tags and attachments of notes about to be hard-deleted.

    No actor gate: the caller authorized the deletion, holds the document locks and deletes
    the note rows in the same transaction.
    """
    settle = [
        await stage_hard_delete(buffer, session, (ContentType.NOTE, note_id)) for note_id in note_ids
    ]
    tags = ContentTagMutations(session, search_indexer)
    tag_removals = [
        await tags.stage_unassign_all_for_urn(
            actor_id=actor_id,
            organization_id=organization_id,
            content_urn=build_content_urn(ContentType.NOTE, note_id),
        )
        for note_id in note_ids
    ]
    await purge_attachments_for_content(
        session,
        storage,
        search_indexer,
        organization_id=organization_id,
        content_type=ContentType.NOTE,
        content_ids=note_ids,
    )
    return StagedNotePurge(tuple(note_ids), tuple(settle), tuple(tag_removals))


async def finish_note_purge_after_commit(
    session: AsyncSession, search_indexer: SearchIndexer, staged: StagedNotePurge
) -> None:
    """Retire the buffer keys and repair the projections; a failure leaves the rows gone."""
    for after_commit in staged.settle:
        await after_commit()
    tags = ContentTagMutations(session, search_indexer)
    for removal in staged.tag_removals:
        try:
            await tags.finish_unassign_all_after_commit(removal)
        except Exception:
            logger.opt(exception=True).warning(
                "Note deleted with stale tag projections", content_urn=removal.content_urn
            )
    for note_id in staged.note_ids:
        try:
            await search_indexer.remove(build_content_urn(ContentType.NOTE, note_id))
        except Exception:
            logger.opt(exception=True).warning(
                "Note deleted with a stale search projection", note_id=str(note_id)
            )
