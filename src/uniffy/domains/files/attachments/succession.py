"""Attachment files follow the content they hang on when their owner's account is erased."""

from collections.abc import AsyncIterator, Collection
from dataclasses import dataclass
from uuid import UUID

from loguru import logger
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from uniffy.core.auth.permissions.audit import record_ownership_transferred
from uniffy.core.content.registry import find_content_loader
from uniffy.core.models.chat.channel import ChatChannel
from uniffy.core.models.chat.message import ChatMessage
from uniffy.core.models.files.attachment import Attachment
from uniffy.core.models.files.file import File
from uniffy.core.models.files.folder import Folder
from uniffy.core.models.projects.project import Project
from uniffy.core.models.projects.task import Task
from uniffy.core.search import SearchIndexer
from uniffy.core.types import ContentType
from uniffy.domains.files.attachments.folders import stage_personal_attachments_folder
from uniffy.domains.files.search import FileSearchOperations
from uniffy.domains.permissions.succession import SUCCESSION_NOTE

logger = logger.bind(component="files.attachments.succession")

_BATCH_SIZE = 100


@dataclass(frozen=True, slots=True)
class AttachmentParent:
    """The content an attachment hangs on, as far as this process can tell."""

    exists: bool
    # None when the content names no owner, or its domain is not loaded here.
    owner_id: UUID | None


@dataclass(frozen=True, slots=True)
class DepartedAttachment:
    attachment_id: UUID
    file_id: UUID
    parent: AttachmentParent


async def load_attachment_parent(
    session: AsyncSession, organization_id: UUID, content_type: ContentType, content_id: UUID
) -> AttachmentParent:
    # A message lives in its channel and a task in its project, so whoever owns that space
    # answers for the files in it.
    container_owner = {
        ContentType.CHAT_MESSAGE: select(ChatChannel.owner_id)
        .join(ChatMessage, ChatMessage.channel_id == ChatChannel.id)
        .where(ChatMessage.id == content_id, ChatChannel.organization_id == organization_id),
        ContentType.TASK: select(Project.owner_id)
        .join(Task, Task.project_id == Project.id)
        .where(Task.id == content_id, Project.organization_id == organization_id),
    }.get(content_type)
    if container_owner is not None:
        owner_id = (await session.execute(container_owner)).scalar_one_or_none()
        return AttachmentParent(exists=owner_id is not None, owner_id=owner_id)
    loader = find_content_loader(content_type)
    if loader is None:
        return AttachmentParent(exists=True, owner_id=None)
    content = await loader(session, organization_id, content_id)
    if content is None:
        return AttachmentParent(exists=False, owner_id=None)
    owner_id = getattr(content, "owner_id", None) or getattr(content, "organizer_id", None)
    return AttachmentParent(exists=True, owner_id=owner_id)


async def departed_attachments(
    session: AsyncSession,
    *,
    organization_id: UUID,
    departed_owner_id: UUID,
    content_types: Collection[ContentType] | None = None,
) -> AsyncIterator[list[DepartedAttachment]]:
    """Batches of live attachment files the departed person still owns, with their parents.

    The caller may commit between batches; a batch never holds ORM rows across that commit.
    """
    after: UUID | None = None
    while True:
        query = (
            select(Attachment.id, Attachment.file_id, Attachment.content_type, Attachment.content_id)
            .join(File, File.id == Attachment.file_id)
            .where(
                Attachment.organization_id == organization_id,
                File.organization_id == organization_id,
                File.owner_id == departed_owner_id,
                File.is_deleted.is_(False),
            )
            .order_by(Attachment.id)
            .limit(_BATCH_SIZE)
        )
        if content_types is not None:
            query = query.where(Attachment.content_type.in_(content_types))
        if after is not None:
            query = query.where(Attachment.id > after)
        rows = (await session.execute(query)).all()
        if not rows:
            return
        yield [
            DepartedAttachment(
                attachment_id=row.id,
                file_id=row.file_id,
                parent=await load_attachment_parent(
                    session, organization_id, row.content_type, row.content_id
                ),
            )
            for row in rows
        ]
        after = rows[-1].id


async def hand_over_attachments(
    session: AsyncSession,
    search_indexer: SearchIndexer,
    *,
    organization_id: UUID,
    departed_owner_id: UUID,
    content_types: Collection[ContentType] | None = None,
) -> int:
    """Give the departed person's attachment files to whoever owns the content they hang on.

    Content the departed person still owns is left for its own domain to settle first, so this
    is safe to run before and after that domain, and again after a partial run. It commits per
    batch and never destroys anything.
    """
    moved = 0
    async for batch in departed_attachments(
        session,
        organization_id=organization_id,
        departed_owner_id=departed_owner_id,
        content_types=content_types,
    ):
        new_owners = {
            item.file_id: item.parent.owner_id
            for item in batch
            if item.parent.exists
            and item.parent.owner_id is not None
            and item.parent.owner_id != departed_owner_id
        }
        if not new_owners:
            continue
        await _stage_new_owners(session, organization_id, departed_owner_id, new_owners)
        await session.commit()
        await _refresh_search(session, search_indexer, organization_id, list(new_owners))
        moved += len(new_owners)
    return moved


async def _stage_new_owners(
    session: AsyncSession,
    organization_id: UUID,
    departed_owner_id: UUID,
    new_owners: dict[UUID, UUID],
) -> None:
    files = (
        (
            await session.execute(
                select(File)
                .where(
                    File.id.in_(list(new_owners)),
                    File.organization_id == organization_id,
                    File.owner_id == departed_owner_id,
                )
                .execution_options(populate_existing=True)
            )
        )
        .scalars()
        .all()
    )
    folder_ids = {file.folder_id for file in files if file.folder_id is not None}
    departing_folders = set(
        (
            await session.execute(
                select(Folder.id).where(
                    Folder.id.in_(folder_ids), Folder.owner_id == departed_owner_id
                )
            )
        )
        .scalars()
        .all()
    )
    for file in files:
        owner_id = new_owners[file.id]
        file.owner_id = owner_id
        await record_ownership_transferred(
            session,
            organization_id=organization_id,
            content_type=ContentType.FILE,
            content_id=file.id,
            previous_owner_id=departed_owner_id,
            new_owner_id=owner_id,
            actor_user_id=departed_owner_id,
            note=SUCCESSION_NOTE,
        )
        # The departed person's own attachments folder goes away with them.
        if file.folder_id is None or file.folder_id in departing_folders:
            folder = await stage_personal_attachments_folder(session, owner_id, organization_id)
            file.folder_id = folder.id


async def load_file_for_search(
    session: AsyncSession, file_id: UUID, organization_id: UUID
) -> File | None:
    """The committed row, not the copy this session changed through a bulk statement."""
    return (
        await session.execute(
            select(File)
            .where(File.id == file_id, File.organization_id == organization_id)
            .options(selectinload(File.media_info))
            .execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()


async def _refresh_search(
    session: AsyncSession,
    search_indexer: SearchIndexer,
    organization_id: UUID,
    file_ids: list[UUID],
) -> None:
    files = FileSearchOperations(session, search_indexer)
    for file_id in file_ids:
        try:
            file = await load_file_for_search(session, file_id, organization_id)
            if file is not None:
                await files._index_for_search(model=file)
        except Exception:
            logger.opt(exception=True).warning(
                "Attachment handed over with a stale search projection", file_id=str(file_id)
            )
