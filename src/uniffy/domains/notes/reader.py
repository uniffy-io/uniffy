"""Read operations for notes."""

from collections.abc import Sequence
from datetime import datetime
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.content.base_operations import BaseContentOperations
from uniffy.core.models.notes.note import Note
from uniffy.core.search.indexer import SearchIndexer
from uniffy.core.types import ContentType, NodeType, ParentSelection, SortOrder
from uniffy.domains.notes.browse.listing import DEFAULT_PAGE_SIZE, NoteListPage, NoteListQuery
from uniffy.domains.notes.browse.operations import NoteBrowser
from uniffy.domains.notes.browse.pages import NotePages
from uniffy.domains.notes.content.fields import extract_canvas_text
from uniffy.domains.notes.registration import register_note_content
from uniffy.domains.notes.sharing.queries import NoteSharingInfo, NoteSharingQueries


class NoteReader(BaseContentOperations[Note]):
    content_type = ContentType.NOTE
    model_class = Note

    def __init__(
        self,
        session: AsyncSession,
        search_indexer: SearchIndexer | None = None,
    ) -> None:
        register_note_content()
        super().__init__(session, search_indexer)

    def _build_search_keywords(self, model: Note) -> str:
        parts = [model.title]
        if model.node_type == NodeType.CANVAS and model.canvas_content:
            parts.extend(extract_canvas_text(model.canvas_content))
        elif model.content:
            parts.append(model.content)
        return " ".join(parts)

    def _get_search_title(self, model: Note) -> str:
        return model.title

    def _get_url_path(self, model: Note) -> str:
        return f"/notes/{model.id}"

    async def get_backlinks(
        self,
        user_id: UUID,
        organization_id: UUID,
        note_id: UUID,
    ) -> list[Note]:
        return await NoteBrowser(self).get_backlinks(user_id, organization_id, note_id)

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
        return await NoteBrowser(self).list_notes(
            user_id=user_id,
            organization_id=organization_id,
            parent_id=parent_id,
            node_types=node_types,
            page=page,
            page_size=page_size,
            sort_by=sort_by,
            sort_order=sort_order,
        )

    async def list_page(
        self,
        user_id: UUID,
        organization_id: UUID,
        listing: NoteListQuery,
        *,
        cursor: str | None = None,
        limit: int = DEFAULT_PAGE_SIZE,
        include_counts: bool = False,
        include_content: bool = False,
    ) -> NoteListPage:
        return await NotePages(self).list_page(
            user_id,
            organization_id,
            listing,
            cursor=cursor,
            limit=limit,
            include_counts=include_counts,
            include_content=include_content,
        )

    async def ancestors(self, user_id: UUID, organization_id: UUID, note: Note) -> list[Note]:
        return await NotePages(self).ancestors(user_id, organization_id, note)

    async def count_updates_by_day(
        self,
        user_id: UUID,
        organization_id: UUID,
        day_starts: Sequence[datetime],
    ) -> list[int]:
        return await NoteBrowser(self).count_updates_by_day(user_id, organization_id, day_starts)

    async def get_notes_sharing_info(
        self,
        notes: list[Note],
        current_user_id: UUID,
    ) -> dict[UUID, NoteSharingInfo]:
        return await NoteSharingQueries(self).get_notes_sharing_info(notes, current_user_id)
