"""What erasing an account does to the notes, canvases and note folders the person owned."""

from uuid import UUID

from loguru import logger
from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.audit import write_audit_event
from uniffy.core.audit.actions import Action
from uniffy.core.content.mentions import publish_mention_state
from uniffy.core.models.audit.event import AuditResourceType
from uniffy.core.models.files.reconciliation import InlineAttachmentReconciliation
from uniffy.core.models.notes.note import Note
from uniffy.core.models.search import SearchRemovalQueue
from uniffy.core.realtime.buffer import UpdateBuffer
from uniffy.core.realtime.publisher import publish_perm_change
from uniffy.core.realtime.storage import lock_document
from uniffy.core.search.indexer import build_content_urn
from uniffy.core.types import AccessMode, ContentType
from uniffy.core.users.erasure import (
    ERASURE_AUDIT_REASON,
    ErasureScope,
    ErasureServices,
    register_organization_eraser,
)
from uniffy.domains.bookmarks.purge import stage_bookmark_purge
from uniffy.domains.comments.purge import stage_comment_purge
from uniffy.domains.files.attachments.succession import hand_over_attachments
from uniffy.domains.notes.hierarchy.purge import finish_note_purge_after_commit, stage_note_purge
from uniffy.domains.notes.projection import NoteProjectionOperations
from uniffy.domains.permissions.purge import stage_grant_purge
from uniffy.domains.permissions.requests.purge import stage_access_request_purge
from uniffy.domains.permissions.succession import OwnershipSuccession

logger = logger.bind(component="notes.erasure")

_BATCH_SIZE = 100


async def erase_notes_content(
    session: AsyncSession, scope: ErasureScope, services: ErasureServices
) -> None:
    await _NotesErasure(session, scope, services).run()


def register_notes_erasure() -> None:
    register_organization_eraser("notes", erase_notes_content)


class _NotesErasure:
    def __init__(
        self, session: AsyncSession, scope: ErasureScope, services: ErasureServices
    ) -> None:
        self._session = session
        self._scope = scope
        self._storage = services.storage
        self._search_indexer = services.search_indexer
        # Only retires the buffered edits of destroyed notes, which any instance can do.
        self._buffer = UpdateBuffer()
        self._notes = NoteProjectionOperations(session, services.search_indexer)
        self._succession = OwnershipSuccession(session, services.search_indexer)

    async def run(self) -> None:
        scope = self._scope
        await self._settle_notes()
        if not scope.organization_continues:
            return
        # Files the person attached to notes that stay follow those notes' owners.
        await hand_over_attachments(
            self._session,
            self._search_indexer,
            organization_id=scope.organization_id,
            departed_owner_id=scope.user_id,
            content_types=[ContentType.NOTE],
        )

    async def _settle_notes(self) -> None:
        scope = self._scope
        after: UUID | None = None
        while True:
            query = (
                select(Note.id, Note.is_deleted, Note.access_mode)
                .where(
                    Note.organization_id == scope.organization_id,
                    Note.owner_id == scope.user_id,
                )
                .order_by(Note.id)
                .limit(_BATCH_SIZE)
            )
            if after is not None:
                query = query.where(Note.id > after)
            rows = (await self._session.execute(query)).all()
            if not rows:
                return
            for note_id, trashed, access_mode in rows:
                if not await self._stays(note_id, trashed=trashed, access_mode=access_mode):
                    await self._destroy_note(note_id)
            after = rows[-1][0]

    async def _stays(self, note_id: UUID, *, trashed: bool, access_mode: AccessMode | None) -> bool:
        """A trashed note takes no new owner, but someone who reaches it can still restore it."""
        scope = self._scope
        if not scope.organization_continues and not scope.membership_ended:
            return False
        if not trashed:
            successor_id = await self._succession.succeed_departed_owner(
                scope.organization_id,
                ContentType.NOTE,
                note_id,
                departed_owner_id=scope.user_id,
            )
            if successor_id is not None:
                return True
        return scope.membership_ended or await self._succession.others_can_reach(
            scope.organization_id,
            ContentType.NOTE,
            note_id,
            access_mode=access_mode,
            departed_owner_id=scope.user_id,
        )

    async def _destroy_note(self, note_id: UUID) -> None:
        """Each note is judged on its own: what still sits under a destroyed note belongs to
        someone who stays, or is judged later, so it moves up a level instead of going with it.
        """
        scope = self._scope
        mine = (
            Note.id == note_id,
            Note.organization_id == scope.organization_id,
            Note.owner_id == scope.user_id,
        )
        parent = (await self._session.execute(select(Note.parent_id).where(*mine))).first()
        if parent is None:
            return
        parent_id = parent[0]
        await self._move_children_up(note_id, parent_id)

        await lock_document(self._session, (ContentType.NOTE, note_id))
        note = (
            await self._session.execute(
                select(Note).where(*mine).execution_options(populate_existing=True)
            )
        ).scalar_one_or_none()
        if note is None:
            # Nothing is staged; a rollback would expire rows the caller still reads.
            await self._session.commit()
            return
        # Anything filed here since the batches above ran.
        await self._session.execute(
            update(Note)
            .where(Note.parent_id == note_id)
            .values(parent_id=parent_id)
            .execution_options(synchronize_session=False)
        )
        staged = await stage_note_purge(
            self._session,
            self._buffer,
            self._storage,
            self._search_indexer,
            organization_id=scope.organization_id,
            actor_id=scope.user_id,
            note_ids=[note_id],
        )
        await self._stage_dependent_removal(note_id)
        # Queued with the delete, so a crash before the inline removal still clears the index.
        self._session.add(
            SearchRemovalQueue(
                urn=build_content_urn(ContentType.NOTE, note_id),
                organization_id=scope.organization_id,
            )
        )
        # The note's title stays out of the trail: it was private and is being destroyed.
        await write_audit_event(
            self._session,
            organization_id=scope.organization_id,
            actor_user_id=scope.user_id,
            action=Action.NOTE_PERMANENTLY_DELETED,
            resource_type=AuditResourceType.NOTE,
            resource_id=note_id,
            details={"reason": ERASURE_AUDIT_REASON},
        )
        await self._session.delete(note)
        await self._session.commit()

        await finish_note_purge_after_commit(self._session, self._search_indexer, staged)
        await self._publish_removal(note_id)
        await self._notes._refresh_parent_folder(parent_id, scope.organization_id)

    async def _move_children_up(self, note_id: UUID, parent_id: UUID | None) -> None:
        organization_id = self._scope.organization_id
        while True:
            children = (
                (
                    await self._session.execute(
                        select(Note)
                        .where(Note.parent_id == note_id, Note.organization_id == organization_id)
                        .order_by(Note.id)
                        .limit(_BATCH_SIZE)
                        .execution_options(populate_existing=True)
                    )
                )
                .scalars()
                .all()
            )
            if not children:
                return
            for child in children:
                child.parent_id = parent_id
            await self._session.commit()
            for child in children:
                await self._reindex(child)

    async def _reindex(self, note: Note) -> None:
        if note.is_deleted:
            return
        try:
            await self._notes._index_for_search(note)
        except Exception:
            logger.opt(exception=True).warning(
                "Note moved with a stale search projection", note_id=str(note.id)
            )

    async def _stage_dependent_removal(self, note_id: UUID) -> None:
        """Rows other domains keyed on the destroyed note; none of them outlives it."""
        organization_id = self._scope.organization_id
        await stage_comment_purge(
            self._session,
            organization_id=organization_id,
            content_type=ContentType.NOTE,
            content_ids=[note_id],
        )
        for stage_purge in (stage_grant_purge, stage_access_request_purge, stage_bookmark_purge):
            await stage_purge(
                self._session,
                organization_id=organization_id,
                content_type=ContentType.NOTE,
                content_ids=[note_id],
            )
        # A pending check of the note's inline attachments has nothing left to reconcile.
        await self._session.execute(
            delete(InlineAttachmentReconciliation).where(
                InlineAttachmentReconciliation.organization_id == organization_id,
                InlineAttachmentReconciliation.content_type == ContentType.NOTE.value,
                InlineAttachmentReconciliation.content_id == note_id,
            )
        )

    async def _publish_removal(self, note_id: UUID) -> None:
        """A failed publish leaves live sessions to their periodic recheck."""
        try:
            await publish_perm_change(ContentType.NOTE, note_id, None, None)
            await publish_mention_state(
                organization_id=self._scope.organization_id,
                urn=build_content_urn(ContentType.NOTE, note_id),
                changes={"urn_status": "DELETED"},
            )
        except Exception:
            logger.opt(exception=True).warning(
                "Erased note was not published as removed", note_id=str(note_id)
            )
