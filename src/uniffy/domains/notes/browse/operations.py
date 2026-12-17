"""Permission-filtered note lists and backlinks."""

from __future__ import annotations

from collections.abc import Sequence
from datetime import datetime
from typing import TYPE_CHECKING, Any
from uuid import UUID

from sqlalchemy import func, select

from uniffy.core.activity import count_updates_by_day
from uniffy.core.errors import NotFoundError
from uniffy.core.models.notes.note import Note
from uniffy.core.types import (
    ContentType,
    NodeType,
    ParentSelection,
    SortOrder,
)
from uniffy.domains.notes import queries

if TYPE_CHECKING:
    from uniffy.domains.notes.operations import NoteOperations


class NoteBrowser:
    def __init__(self, operations: NoteOperations) -> None:
        self.operations = operations

    async def get_backlinks(
        self,
        user_id: UUID,
        organization_id: UUID,
        note_id: UUID,
    ) -> list[Note]:
        note = await self.operations._fetch_by_id(note_id, organization_id)
        if not note:
            raise NotFoundError("Note", note_id)
        await self.operations._require_view(user_id, organization_id, note)
        access_filter = await self._access_filter(user_id, organization_id)
        return await queries.get_backlinks(
            self.operations.session,
            note_id,
            organization_id,
            access_filter,
        )

    async def list_notes(
        self,
        user_id: UUID,
        organization_id: UUID,
        parent_id: UUID | ParentSelection | None = None,
        node_types: list[NodeType] | None = None,
        page: int = 1,
        page_size: int = 50,
        sort_by: str = "updated_at",
        sort_order: SortOrder = SortOrder.DESCENDING,
    ) -> tuple[list[Note], int]:
        """Numbered pages of live notes for agent tools, which page by number."""
        query = select(Note).where(
            Note.organization_id == organization_id,
            Note.is_deleted == False,  # noqa: E712
            await self._access_filter(user_id, organization_id),
        )
        if node_types:
            query = query.where(Note.node_type.in_(node_types))
        if parent_id == ParentSelection.ROOT:
            query = query.where(Note.parent_id.is_(None))
        elif parent_id:
            query = query.where(Note.parent_id == parent_id)

        total = (
            await self.operations.session.execute(select(func.count()).select_from(query.subquery()))
        ).scalar() or 0
        sort_column = getattr(Note, sort_by, Note.updated_at)
        query = query.order_by(
            sort_column.asc() if sort_order == SortOrder.ASCENDING else sort_column.desc()
        )
        query = query.offset((page - 1) * page_size).limit(page_size)
        result = await self.operations.session.execute(query)
        return list(result.scalars().all()), total

    async def count_updates_by_day(
        self,
        user_id: UUID,
        organization_id: UUID,
        day_starts: Sequence[datetime],
    ) -> list[int]:
        """Readable notes and canvases updated in each day; folders and templates do not count."""
        conditions = [
            Note.organization_id == organization_id,
            Note.is_deleted == False,  # noqa: E712
            Note.node_type.in_([NodeType.NOTE, NodeType.CANVAS]),
            await self._access_filter(user_id, organization_id),
        ]
        return await count_updates_by_day(
            self.operations.session, Note.updated_at, conditions, day_starts
        )

    async def _access_filter(self, user_id: UUID, organization_id: UUID) -> Any:
        return await self.operations.access_query.build_accessible_filter(
            user_id=user_id,
            organization_id=organization_id,
            content_type=ContentType.NOTE,
            content_id_column=Note.id,
            owner_id_column=Note.owner_id,
            access_mode_column=Note.access_mode,
            baseline_role_column=Note.baseline_role,
        )
