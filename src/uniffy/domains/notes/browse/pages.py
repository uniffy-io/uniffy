"""Keyset pages of notes for the sidebar tree and recency lists, and a note's visible ancestors."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any
from uuid import UUID

from sqlalchemy import exists, false, func, literal, or_, select, true
from sqlalchemy.orm import aliased, defer

from uniffy.core.content.sections import section_condition
from uniffy.core.models.notes.note import Note
from uniffy.core.pagination import decode_keyset_cursor, encode_keyset_cursor
from uniffy.core.types import AccessMode, ContentType, NodeType, ParentSelection
from uniffy.domains.notes.browse.listing import (
    COUNT_CAP,
    DEFAULT_PAGE_SIZE,
    MAX_ANCESTOR_DEPTH,
    MAX_PAGE_SIZE,
    NoteListPage,
    NoteListQuery,
    NoteSection,
    after_cursor,
    cursor_value,
    cursor_value_type,
    sort_columns,
    sort_order,
)

if TYPE_CHECKING:
    from uniffy.domains.notes.reader import NoteReader


def _without_body() -> tuple[Any, ...]:
    """Leave the body columns unread; touching one later raises instead of a hidden load."""
    return (
        defer(Note.content, raiseload=True),
        defer(Note.canvas_content, raiseload=True),
    )


class _Scope:
    """Access and section predicates for any alias of ``Note`` within one request."""

    def __init__(
        self,
        reader: NoteReader,
        user_id: UUID,
        organization_id: UUID,
        section: NoteSection | None,
        default_mode: AccessMode,
    ) -> None:
        self.reader = reader
        self.user_id = user_id
        self.organization_id = organization_id
        self.section = section.content_section if section else None
        self.default_mode = default_mode
        self.granted_ids = reader.access_query.explicit_grant_subquery(
            user_id, organization_id, ContentType.NOTE
        )

    async def visible(self, note: Any) -> Any:
        return await self.reader.access_query.build_accessible_filter(
            user_id=self.user_id,
            organization_id=self.organization_id,
            content_type=ContentType.NOTE,
            content_id_column=note.id,
            owner_id_column=note.owner_id,
            access_mode_column=note.access_mode,
            baseline_role_column=note.baseline_role,
        )

    def in_section(self, note: Any) -> Any | None:
        if self.section is None:
            return None
        return section_condition(
            self.section,
            id_column=note.id,
            owner_id_column=note.owner_id,
            access_mode_column=note.access_mode,
            user_id=self.user_id,
            default_mode=self.default_mode,
            granted_ids=self.granted_ids,
        )

    async def listed_live(self, note: Any) -> list[Any]:
        """A live note of the listing's section that the caller can see."""
        conditions = [
            note.organization_id == self.organization_id,
            note.is_deleted == false(),
            await self.visible(note),
        ]
        section = self.in_section(note)
        if section is not None:
            conditions.append(section)
        return conditions


class NotePages:
    """Both EXISTS checks carry ``OFFSET 0``: without it Postgres may hash every candidate
    parent or child row of the organization once per request instead of probing the
    ``parent_id`` index for the rows on the page.
    """

    def __init__(self, reader: NoteReader) -> None:
        self.reader = reader
        self.session = reader.session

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
        limit = max(1, min(limit or DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE))
        fingerprint = listing.fingerprint()
        position = (
            decode_keyset_cursor(cursor, cursor_value_type(listing), fingerprint=fingerprint)
            if cursor
            else None
        )
        # What a NULL row mode reports, read once per request rather than once per row.
        default_mode, _ = await self.reader.permission_checker.get_org_defaults(
            organization_id, ContentType.NOTE
        )
        scope = _Scope(
            self.reader,
            user_id,
            organization_id,
            listing.section,
            default_mode or AccessMode.OWNER_ONLY,
        )
        conditions = await self._conditions(scope, listing)

        counts: dict[str, Any] = {}
        if include_counts:
            counts = await self._counts(conditions)

        keys = sort_columns(listing)[:-1]
        query = select(
            Note,
            (await self._has_children(scope, listing)).label("has_children"),
            *(key.label(f"sort_key_{index}") for index, key in enumerate(keys)),
        ).where(*conditions)
        if position is not None:
            query = query.where(after_cursor(listing, position))
        query = query.order_by(*sort_order(listing)).limit(limit + 1)
        if not include_content:
            query = query.options(*_without_body())
        rows = list((await self.session.execute(query)).all())

        next_cursor = None
        if len(rows) > limit:
            rows = rows[:limit]
            last = rows[-1]
            next_cursor = encode_keyset_cursor(
                cursor_value(listing, tuple(last[2:])), last[0].id, fingerprint
            )
        return NoteListPage(
            notes=[row[0] for row in rows],
            has_children={row[0].id: bool(row[1]) for row in rows},
            next_cursor=next_cursor,
            **counts,
        )

    async def ancestors(self, user_id: UUID, organization_id: UUID, note: Note) -> list[Note]:
        """Live ancestors the caller can see, root first, cut below the first one they cannot."""
        if note.parent_id is None:
            return []
        chain = (
            select(Note.id, Note.parent_id, literal(1).label("depth"))
            .where(Note.id == note.parent_id, Note.organization_id == organization_id)
            .cte("ancestor_chain", recursive=True)
        )
        step = aliased(Note, name="ancestor_step")
        chain = chain.union_all(
            select(step.id, step.parent_id, chain.c.depth + 1).where(
                step.id == chain.c.parent_id,
                step.organization_id == organization_id,
                chain.c.depth < MAX_ANCESTOR_DEPTH,
            )
        )
        scope = _Scope(self.reader, user_id, organization_id, None, AccessMode.OWNER_ONLY)
        query = (
            select(Note, (await scope.visible(Note)).label("visible"))
            .join(chain, chain.c.id == Note.id)
            .order_by(chain.c.depth)
            .options(*_without_body())
        )
        walked: list[Note] = []
        seen: set[UUID] = {note.id}
        for ancestor, visible in (await self.session.execute(query)).all():
            if not visible or ancestor.is_deleted or ancestor.id in seen:
                break
            seen.add(ancestor.id)
            walked.append(ancestor)
        walked.reverse()
        return walked

    async def _conditions(self, scope: _Scope, listing: NoteListQuery) -> list[Any]:
        conditions = [
            Note.organization_id == scope.organization_id,
            await scope.visible(Note),
        ]
        if listing.section is NoteSection.TRASH:
            conditions.append(Note.is_deleted == true())
        else:
            conditions.append(Note.is_deleted == false())
            section = scope.in_section(Note)
            if section is not None:
                conditions.append(section)
        if listing.node_types:
            conditions.append(Note.node_type.in_(listing.node_types))
        if isinstance(listing.parent, UUID):
            conditions.append(Note.parent_id == listing.parent)
        elif listing.parent is ParentSelection.ROOT:
            parent = aliased(Note, name="parent_note")
            parent_listed = exists(
                select(literal(1))
                .where(parent.id == Note.parent_id, *await scope.listed_live(parent))
                .offset(0)
            )
            conditions.append(or_(Note.parent_id.is_(None), ~parent_listed))
        return conditions

    async def _has_children(self, scope: _Scope, listing: NoteListQuery) -> Any:
        if listing.section is NoteSection.TRASH:
            return false()
        child = aliased(Note, name="child_note")
        conditions = [child.parent_id == Note.id, *await scope.listed_live(child)]
        if listing.node_types:
            conditions.append(child.node_type.in_(listing.node_types))
        return exists(select(literal(1)).where(*conditions).offset(0))

    async def _counts(self, conditions: list[Any]) -> dict[str, Any]:
        # One row past the cap tells "exactly the cap" apart from "more than the cap".
        capped = select(Note.node_type).where(*conditions).limit(COUNT_CAP + 1).subquery()
        total, folders = (
            await self.session.execute(
                select(
                    func.count(),
                    func.count().filter(capped.c.node_type == NodeType.FOLDER),
                ).select_from(capped)
            )
        ).one()
        return {
            "total_count": min(total, COUNT_CAP),
            "folder_count": min(folders, COUNT_CAP),
            "counts_capped": total > COUNT_CAP,
        }
