"""What erasing an account does to the files, folders and uploads the person owned."""

from uuid import UUID

from loguru import logger
from sqlalchemy import delete, exists, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.audit import write_audit_event
from uniffy.core.audit.actions import Action
from uniffy.core.content.mentions import publish_mention_state
from uniffy.core.models.audit.event import AuditResourceType
from uniffy.core.models.files.attachment import Attachment
from uniffy.core.models.files.file import File
from uniffy.core.models.files.folder import Folder
from uniffy.core.models.files.multipart_upload import MultipartUpload
from uniffy.core.models.search import SearchRemovalQueue
from uniffy.core.search.indexer import build_content_urn
from uniffy.core.types import AccessMode, ContentType
from uniffy.core.users.erasure import (
    ERASURE_AUDIT_REASON,
    ErasureScope,
    ErasureServices,
    register_organization_eraser,
)
from uniffy.core.users.relabel import relabel_content
from uniffy.domains.bookmarks.purge import stage_bookmark_purge
from uniffy.domains.comments.purge import stage_comment_purge
from uniffy.domains.files.attachments.purge import purge_attachments_for_content
from uniffy.domains.files.attachments.succession import (
    departed_attachments,
    hand_over_attachments,
    load_file_for_search,
)
from uniffy.domains.files.cleanup import remove_member_uploads
from uniffy.domains.files.folders.operations import FolderOperations
from uniffy.domains.files.purge import (
    StagedFilePurge,
    finish_storage_cleanup,
    stage_file_purges,
    stage_storage_cleanup,
)
from uniffy.domains.files.quota.usage import stage_usage_recount
from uniffy.domains.files.search import FileSearchOperations
from uniffy.domains.permissions.purge import stage_grant_purge
from uniffy.domains.permissions.requests.purge import stage_access_request_purge
from uniffy.domains.permissions.succession import OwnershipSuccession
from uniffy.domains.tags.context import ContentTagMutations, StagedTagRemoval

logger = logger.bind(component="files.erasure")

_BATCH_SIZE = 100
# One transaction deletes this many files with their versions.
_PURGE_BATCH_SIZE = 25


async def erase_files_content(
    session: AsyncSession, scope: ErasureScope, services: ErasureServices
) -> None:
    await _FilesErasure(session, scope, services).run()


def register_files_erasure() -> None:
    register_organization_eraser("files", erase_files_content)


class _FilesErasure:
    def __init__(
        self, session: AsyncSession, scope: ErasureScope, services: ErasureServices
    ) -> None:
        self._session = session
        self._scope = scope
        self._storage = services.storage
        self._search_indexer = services.search_indexer
        self._files = FileSearchOperations(session, services.search_indexer)
        self._folders = FolderOperations(session, services.storage, services.search_indexer)
        self._tags = ContentTagMutations(session, services.search_indexer)
        self._succession = OwnershipSuccession(session, services.search_indexer)

    async def run(self) -> None:
        scope = self._scope
        await remove_member_uploads(
            self._session,
            self._storage,
            organization_id=scope.organization_id,
            user_id=scope.user_id,
        )
        if scope.organization_continues:
            await hand_over_attachments(
                self._session,
                self._search_indexer,
                organization_id=scope.organization_id,
                departed_owner_id=scope.user_id,
            )
        if scope.organization_continues and not scope.membership_ended:
            await self._destroy_orphaned_attachments()
        await self._settle_files()
        if scope.organization_continues:
            # A file is itself a parent: copies attached to a shared file the person owned
            # could only follow it once the file above changed hands.
            await hand_over_attachments(
                self._session,
                self._search_indexer,
                organization_id=scope.organization_id,
                departed_owner_id=scope.user_id,
                content_types=[ContentType.FILE],
            )
        await self._settle_folders()
        await self._settle_usage()
        await relabel_content(
            self._session,
            scope.organization_id,
            scope.user_id,
            File,
            lambda file: self._reindex_file(file.id),
        )

    async def _settle_files(self) -> None:
        """A live file that hangs on other content follows that content, so it is not judged here."""
        scope = self._scope
        judged = [File.organization_id == scope.organization_id, File.owner_id == scope.user_id]
        if scope.organization_continues:
            is_attachment = exists().where(Attachment.file_id == File.id)
            judged.append(or_(File.is_deleted.is_(True), ~is_attachment))
        after: UUID | None = None
        while True:
            query = (
                select(File.id, File.is_deleted, File.access_mode)
                .where(*judged)
                .order_by(File.id)
                .limit(_BATCH_SIZE)
            )
            if after is not None:
                query = query.where(File.id > after)
            rows = (await self._session.execute(query)).all()
            if not rows:
                return
            private = [
                file_id
                for file_id, trashed, access_mode in rows
                if not await self._stays(
                    ContentType.FILE, file_id, changes_hands=not trashed, access_mode=access_mode
                )
            ]
            await self._destroy_file_ids(private)
            after = rows[-1][0]

    async def _stays(
        self,
        content_type: ContentType,
        content_id: UUID,
        *,
        changes_hands: bool,
        access_mode: AccessMode | None,
    ) -> bool:
        """Trashed content takes no new owner, but someone who reaches it can still restore it."""
        scope = self._scope
        if not scope.organization_continues and not scope.membership_ended:
            return False
        if changes_hands:
            successor_id = await self._succession.succeed_departed_owner(
                scope.organization_id, content_type, content_id, departed_owner_id=scope.user_id
            )
            if successor_id is not None:
                return True
        return scope.membership_ended or await self._succession.others_can_reach(
            scope.organization_id,
            content_type,
            content_id,
            access_mode=access_mode,
            departed_owner_id=scope.user_id,
        )

    async def _destroy_orphaned_attachments(self) -> None:
        """An attachment whose content is gone has nobody left who could reach it."""
        scope = self._scope
        async for batch in departed_attachments(
            self._session, organization_id=scope.organization_id, departed_owner_id=scope.user_id
        ):
            await self._destroy_file_ids([item.file_id for item in batch if not item.parent.exists])

    async def _destroy_file_ids(self, file_ids: list[UUID]) -> None:
        for start in range(0, len(file_ids), _PURGE_BATCH_SIZE):
            await self._destroy_file_batch(file_ids[start : start + _PURGE_BATCH_SIZE])

    async def _destroy_file_batch(self, file_ids: list[UUID]) -> None:
        scope = self._scope
        files = (
            (
                await self._session.execute(
                    select(File)
                    .where(
                        File.id.in_(file_ids),
                        File.organization_id == scope.organization_id,
                        File.owner_id == scope.user_id,
                    )
                    .with_for_update()
                    .execution_options(populate_existing=True)
                )
            )
            .scalars()
            .all()
        )
        if not files:
            return
        doomed_ids = [file.id for file in files]
        # The links of these files go first, so the purge below only meets other files.
        await self._session.execute(
            delete(Attachment)
            .where(Attachment.file_id.in_(doomed_ids))
            .execution_options(synchronize_session=False)
        )
        # Copies attached to these files hang on content that is being destroyed.
        await purge_attachments_for_content(
            self._session,
            self._storage,
            self._search_indexer,
            organization_id=scope.organization_id,
            content_type=ContentType.FILE,
            content_ids=doomed_ids,
        )
        await self._stage_dependent_removal(ContentType.FILE, doomed_ids)
        tag_removals = [await self._stage_tag_removal(ContentType.FILE, id_) for id_ in doomed_ids]
        purges = await stage_file_purges(self._session, files)
        await stage_storage_cleanup(self._session, purges)
        for purge in purges:
            self._stage_search_removal(ContentType.FILE, purge.file_id)
            # The file's name stays out of the trail: it was private and is being destroyed.
            await write_audit_event(
                self._session,
                organization_id=scope.organization_id,
                actor_user_id=scope.user_id,
                action=Action.FILE_PERMANENTLY_DELETED,
                resource_type=AuditResourceType.FILE,
                resource_id=purge.file_id,
                details={"reason": ERASURE_AUDIT_REASON},
            )
        await self._session.commit()

        # A retry cannot find these rows again, so their projections settle before storage,
        # whose cleanup facts the rendition reaper collects if this run fails.
        await self._finish_file_projections(purges, tag_removals)
        await finish_storage_cleanup(self._session, self._storage, purges)
        await self._session.commit()

    async def _finish_file_projections(
        self, purges: list[StagedFilePurge], tag_removals: list[StagedTagRemoval]
    ) -> None:
        for purge in purges:
            await self._retire_projection(ContentType.FILE, purge.file_id)
        await self._finish_tag_removals(tag_removals)
        for folder_id in {purge.folder_id for purge in purges}:
            await self._folders.refresh_folder_stats(folder_id, self._scope.organization_id)

    async def _settle_folders(self) -> None:
        scope = self._scope
        after: UUID | None = None
        while True:
            query = (
                select(Folder.id, Folder.is_deleted, Folder.is_system, Folder.access_mode)
                .where(
                    Folder.organization_id == scope.organization_id,
                    Folder.owner_id == scope.user_id,
                )
                .order_by(Folder.id)
                .limit(_BATCH_SIZE)
            )
            if after is not None:
                query = query.where(Folder.id > after)
            rows = (await self._session.execute(query)).all()
            if not rows:
                return
            for folder_id, trashed, is_system, access_mode in rows:
                # Everyone already owns a system folder of that name, and a second one is
                # refused, so a system folder never changes hands.
                if not await self._stays(
                    ContentType.FOLDER,
                    folder_id,
                    changes_hands=not trashed and not is_system,
                    access_mode=access_mode,
                ):
                    await self._destroy_folder(folder_id)
            after = rows[-1][0]

    async def _destroy_folder(self, folder_id: UUID) -> None:
        """Whatever still sits in the folder is someone else's or is judged on its own, so it
        moves up a level and the folder goes without it.
        """
        scope = self._scope
        mine = (
            Folder.id == folder_id,
            Folder.organization_id == scope.organization_id,
            Folder.owner_id == scope.user_id,
        )
        parent = (await self._session.execute(select(Folder.parent_id).where(*mine))).first()
        if parent is None:
            return
        parent_id = parent[0]
        await self._move_files_up(folder_id, parent_id)
        await self._move_folders_up(folder_id, parent_id)

        folder = (
            await self._session.execute(
                select(Folder)
                .where(*mine)
                .with_for_update()
                .execution_options(populate_existing=True)
            )
        ).scalar_one_or_none()
        if folder is None:
            return
        # Anything filed here since the batches above ran.
        for model, column in (
            (File, File.folder_id),
            (Folder, Folder.parent_id),
            (MultipartUpload, MultipartUpload.folder_id),
        ):
            await self._session.execute(
                update(model)
                .where(column == folder_id)
                .values({column.key: parent_id})
                .execution_options(synchronize_session=False)
            )
        await self._stage_dependent_removal(ContentType.FOLDER, [folder_id])
        tag_removal = await self._stage_tag_removal(ContentType.FOLDER, folder_id)
        self._stage_search_removal(ContentType.FOLDER, folder_id)
        await self._session.delete(folder)
        await self._session.commit()

        await self._retire_projection(ContentType.FOLDER, folder_id)
        await self._finish_tag_removals([tag_removal])
        await self._folders.refresh_folder_stats(parent_id, scope.organization_id)

    async def _move_files_up(self, folder_id: UUID, parent_id: UUID | None) -> None:
        organization_id = self._scope.organization_id
        while True:
            file_ids = list(
                (
                    await self._session.scalars(
                        select(File.id)
                        .where(File.folder_id == folder_id, File.organization_id == organization_id)
                        .order_by(File.id)
                        .limit(_BATCH_SIZE)
                    )
                ).all()
            )
            if not file_ids:
                return
            await self._session.execute(
                update(File)
                .where(File.id.in_(file_ids))
                .values(folder_id=parent_id)
                .execution_options(synchronize_session=False)
            )
            await self._session.commit()
            for file_id in file_ids:
                await self._reindex_file(file_id)

    async def _move_folders_up(self, folder_id: UUID, parent_id: UUID | None) -> None:
        organization_id = self._scope.organization_id
        while True:
            child_ids = list(
                (
                    await self._session.scalars(
                        select(Folder.id)
                        .where(
                            Folder.parent_id == folder_id,
                            Folder.organization_id == organization_id,
                        )
                        .order_by(Folder.id)
                        .limit(_BATCH_SIZE)
                    )
                ).all()
            )
            if not child_ids:
                return
            await self._session.execute(
                update(Folder)
                .where(Folder.id.in_(child_ids))
                .values(parent_id=parent_id)
                .execution_options(synchronize_session=False)
            )
            await self._session.commit()
            for child_id in child_ids:
                await self._folders.refresh_folder_stats(child_id, organization_id)

    async def _reindex_file(self, file_id: UUID) -> None:
        try:
            file = await load_file_for_search(self._session, file_id, self._scope.organization_id)
            if file is not None and not file.is_deleted:
                await self._files._index_for_search(model=file)
        except Exception:
            logger.opt(exception=True).warning(
                "File kept a stale search projection", file_id=str(file_id)
            )

    async def _stage_dependent_removal(
        self, content_type: ContentType, content_ids: list[UUID]
    ) -> None:
        """Rows other domains keyed on the destroyed content; none of them outlives it."""
        organization_id = self._scope.organization_id
        await stage_comment_purge(
            self._session,
            organization_id=organization_id,
            content_type=content_type,
            content_ids=content_ids,
        )
        for stage_purge in (stage_grant_purge, stage_access_request_purge, stage_bookmark_purge):
            await stage_purge(
                self._session,
                organization_id=organization_id,
                content_type=content_type,
                content_ids=content_ids,
            )

    def _stage_search_removal(self, content_type: ContentType, content_id: UUID) -> None:
        """Queued with the delete, so a crash before the inline removal still clears the index."""
        self._session.add(
            SearchRemovalQueue(
                urn=build_content_urn(content_type, content_id),
                organization_id=self._scope.organization_id,
            )
        )

    async def _stage_tag_removal(
        self, content_type: ContentType, content_id: UUID
    ) -> StagedTagRemoval:
        return await self._tags.stage_unassign_all_for_urn(
            actor_id=self._scope.user_id,
            organization_id=self._scope.organization_id,
            content_urn=build_content_urn(content_type, content_id),
        )

    async def _finish_tag_removals(self, removals: list[StagedTagRemoval]) -> None:
        for removal in removals:
            try:
                await self._tags.finish_unassign_all_after_commit(removal)
            except Exception:
                logger.opt(exception=True).warning(
                    "Content erased with stale tag projections", content_urn=removal.content_urn
                )

    async def _retire_projection(self, content_type: ContentType, content_id: UUID) -> None:
        urn = build_content_urn(content_type, content_id)
        try:
            await self._search_indexer.remove(urn)
            await publish_mention_state(
                organization_id=self._scope.organization_id,
                urn=urn,
                changes={"urn_status": "DELETED"},
            )
        except Exception:
            logger.opt(exception=True).warning(
                "Content erased with a stale search projection", content_urn=urn
            )

    async def _settle_usage(self) -> None:
        """Whoever now stores the bytes the person uploaded accounts for them; the person's own
        counter goes once nothing is left under it.
        """
        scope = self._scope
        await stage_usage_recount(
            self._session, scope.organization_id, departed_user_id=scope.user_id
        )
        await self._session.commit()
