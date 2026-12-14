"""One level of a member's trash: folders before files, each most recently deleted first."""

import hashlib
from dataclasses import dataclass
from datetime import datetime
from enum import Enum
from typing import Any
from uuid import UUID

from sqlalchemy import exists, func, or_, select, tuple_
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased, selectinload

from uniffy.core.auth.permissions.queries import ContentAccessQuery
from uniffy.core.errors import NotFoundError, ValidationError
from uniffy.core.models.files.file import File
from uniffy.core.models.files.folder import Folder
from uniffy.core.pagination import KeysetCursor, decode_keyset_cursor, encode_keyset_cursor
from uniffy.core.types import ContentType
from uniffy.domains.files.listing import MAX_PAGE_SIZE

# The breadcrumb walks trashed ancestors one row at a time; a parent cycle stops here.
MAX_TRASH_DEPTH = 64


class TrashPhase(str, Enum):
    """Which half of a level a cursor resumes in; every folder of a level comes before its files."""

    FOLDERS = "folders"
    FILES = "files"


@dataclass(frozen=True, slots=True)
class TrashFolderSummary:
    item_count: int
    size_bytes: int


@dataclass(frozen=True, slots=True)
class TrashPage:
    folders: list[Folder]
    files: list[File]
    next_cursor: str | None
    # The opened folder and its trashed ancestors, outermost first.
    path: list[Folder]
    # Trashed direct children of each folder on the page.
    summaries: dict[UUID, TrashFolderSummary]


def trash_fingerprint(folder_id: UUID | None, phase: TrashPhase) -> str:
    """A cursor resumes only the level and half it was issued for."""
    level = str(folder_id) if folder_id else "top"
    return hashlib.sha256(f"trash:{level}:{phase.value}".encode()).hexdigest()[:24]


def _decode(cursor: str, folder_id: UUID | None) -> tuple[TrashPhase, KeysetCursor[datetime]]:
    for phase in TrashPhase:
        try:
            position = decode_keyset_cursor(
                cursor, datetime, fingerprint=trash_fingerprint(folder_id, phase)
            )
        except ValidationError:
            continue
        return phase, position
    raise ValidationError("cursor", "Cursor does not belong to this trash level")


class TrashReader:
    """The caller's own trashed rows, each under its own access filter, one level at a time.

    The top level holds what was deleted on its own: rows whose parent folder is not in the
    caller's trash. Opening a trashed folder lists the trashed rows directly inside it.
    """

    def __init__(self, session: AsyncSession, access_query: ContentAccessQuery) -> None:
        self.session = session
        self.access_query = access_query

    async def page(
        self,
        user_id: UUID,
        organization_id: UUID,
        *,
        folder_id: UUID | None,
        cursor: str | None,
        page_size: int,
    ) -> TrashPage:
        page_size = max(1, min(page_size, MAX_PAGE_SIZE))
        phase, position = _decode(cursor, folder_id) if cursor else (TrashPhase.FOLDERS, None)
        folder_scope = await self._folder_scope(user_id, organization_id, Folder)
        file_scope = await self._file_scope(user_id, organization_id)
        path = await self._path(folder_scope, folder_id) if folder_id else []

        if folder_id is None:
            folder_level = await self._outside_trash(user_id, organization_id, Folder.parent_id)
            file_level = await self._outside_trash(user_id, organization_id, File.folder_id)
        else:
            folder_level = Folder.parent_id == folder_id
            file_level = File.folder_id == folder_id

        # One row past the page tells whether another page follows.
        wanted = page_size + 1
        folders: list[Folder] = []
        if phase == TrashPhase.FOLDERS:
            folders = await self._folders([*folder_scope, folder_level], position, wanted)
            position = None
        files: list[File] = []
        if len(folders) < wanted:
            files = await self._files([*file_scope, file_level], position, wanted - len(folders))

        next_cursor = None
        if len(folders) + len(files) > page_size:
            if files:
                files.pop()
            else:
                folders.pop()
            last_phase = TrashPhase.FILES if files else TrashPhase.FOLDERS
            last: File | Folder = files[-1] if files else folders[-1]
            next_cursor = encode_keyset_cursor(
                last.deleted_at or last.updated_at,
                last.id,
                trash_fingerprint(folder_id, last_phase),
            )

        return TrashPage(
            folders=folders,
            files=files,
            next_cursor=next_cursor,
            path=path,
            summaries=await self._summaries(folder_scope, file_scope, [f.id for f in folders]),
        )

    async def _folder_scope(self, user_id: UUID, organization_id: UUID, folder: Any) -> list[Any]:
        return [
            folder.organization_id == organization_id,
            folder.owner_id == user_id,
            # `IS true` would not match the partial trash index predicate `is_deleted = true`.
            folder.is_deleted == True,  # noqa: E712
            await self.access_query.build_accessible_filter(
                user_id=user_id,
                organization_id=organization_id,
                content_type=ContentType.FOLDER,
                content_id_column=folder.id,
                owner_id_column=folder.owner_id,
                access_mode_column=folder.access_mode,
                baseline_role_column=folder.baseline_role,
            ),
        ]

    async def _file_scope(self, user_id: UUID, organization_id: UUID) -> list[Any]:
        return [
            File.organization_id == organization_id,
            File.owner_id == user_id,
            # `IS true` would not match the partial trash index predicate `is_deleted = true`.
            File.is_deleted == True,  # noqa: E712
            await self.access_query.build_accessible_filter(
                user_id=user_id,
                organization_id=organization_id,
                content_type=ContentType.FILE,
                content_id_column=File.id,
                owner_id_column=File.owner_id,
                access_mode_column=File.access_mode,
                baseline_role_column=File.baseline_role,
            ),
        ]

    async def _outside_trash(self, user_id: UUID, organization_id: UUID, parent_column: Any) -> Any:
        """The parent is no folder of the caller's trash, so the row was deleted on its own."""
        parent = aliased(Folder)
        parent_in_trash = exists().where(
            parent.id == parent_column,
            *await self._folder_scope(user_id, organization_id, parent),
        )
        return or_(parent_column.is_(None), ~parent_in_trash)

    async def _folders(
        self, conditions: list[Any], after: KeysetCursor[datetime] | None, limit: int
    ) -> list[Folder]:
        query = select(Folder).where(*conditions)
        if after is not None:
            query = query.where(tuple_(Folder.deleted_at, Folder.id) < (after.value, after.row_id))
        query = query.order_by(Folder.deleted_at.desc(), Folder.id.desc()).limit(limit)
        return list((await self.session.execute(query)).scalars().all())

    async def _files(
        self, conditions: list[Any], after: KeysetCursor[datetime] | None, limit: int
    ) -> list[File]:
        query = select(File).where(*conditions).options(selectinload(File.media_info))
        if after is not None:
            query = query.where(tuple_(File.deleted_at, File.id) < (after.value, after.row_id))
        query = query.order_by(File.deleted_at.desc(), File.id.desc()).limit(limit)
        return list((await self.session.execute(query)).scalars().all())

    async def _path(self, folder_scope: list[Any], folder_id: UUID) -> list[Folder]:
        path: list[Folder] = []
        current: UUID | None = folder_id
        while current is not None and len(path) < MAX_TRASH_DEPTH:
            folder = (
                await self.session.execute(select(Folder).where(Folder.id == current, *folder_scope))
            ).scalar_one_or_none()
            if folder is None or any(seen.id == folder.id for seen in path):
                break
            path.append(folder)
            current = folder.parent_id
        if not path:
            raise NotFoundError("Folder", folder_id)
        return list(reversed(path))

    async def _summaries(
        self, folder_scope: list[Any], file_scope: list[Any], folder_ids: list[UUID]
    ) -> dict[UUID, TrashFolderSummary]:
        if not folder_ids:
            return {}
        file_totals = await self.session.execute(
            select(File.folder_id, func.count(), func.coalesce(func.sum(File.size_bytes), 0))
            .where(*file_scope, File.folder_id.in_(folder_ids))
            .group_by(File.folder_id)
        )
        folder_counts = await self.session.execute(
            select(Folder.parent_id, func.count())
            .where(*folder_scope, Folder.parent_id.in_(folder_ids))
            .group_by(Folder.parent_id)
        )
        items = {folder_id: [0, 0] for folder_id in folder_ids}
        for parent_id, count, size in file_totals.all():
            items[parent_id][0] += count
            items[parent_id][1] += int(size)
        for parent_id, count in folder_counts.all():
            items[parent_id][0] += count
        return {
            folder_id: TrashFolderSummary(item_count=count, size_bytes=size)
            for folder_id, (count, size) in items.items()
        }
