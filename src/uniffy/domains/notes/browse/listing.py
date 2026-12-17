"""Shape of a notes listing (section, parent, order) and the sort keys its cursor walks."""

import hashlib
from dataclasses import dataclass
from datetime import datetime
from enum import StrEnum
from typing import Any, assert_never
from uuid import UUID

from sqlalchemy import case, func, tuple_

from uniffy.core.content.sections import ContentSection
from uniffy.core.errors import ValidationError
from uniffy.core.json_codec import OPTION_SORT_KEYS, dumps_bytes
from uniffy.core.models.notes.note import Note
from uniffy.core.pagination import KeysetCursor
from uniffy.core.types import NodeType, ParentSelection

DEFAULT_PAGE_SIZE = 200
MAX_PAGE_SIZE = 500
# Counts stop one row past this, so a huge scope costs a bounded scan.
COUNT_CAP = 10_000
# Deeper chains stop here; a parent cycle written by a past bug cannot loop forever.
MAX_ANCESTOR_DEPTH = 64


class NoteSection(StrEnum):
    PERSONAL = "personal"
    SHARED = "shared"
    ORGANIZATION = "organization"
    TRASH = "trash"

    @property
    def content_section(self) -> ContentSection | None:
        return None if self is NoteSection.TRASH else ContentSection(self.value)


class NoteListOrder(StrEnum):
    TREE = "tree"
    RECENT = "recent"


class NoteSort(StrEnum):
    """What a page actually sorts on; the trash ignores the requested order."""

    TREE = "tree"
    RECENT = "recent"
    DELETED = "deleted"


@dataclass(frozen=True, slots=True)
class NoteListQuery:
    """Which notes a listing returns and in what order.

    ``parent`` None lists every depth; ``ParentSelection.ROOT`` lists notes whose parent is not a
    live note of the same section the caller can see.
    """

    section: NoteSection | None = None
    parent: UUID | ParentSelection | None = None
    node_types: tuple[NodeType, ...] = ()
    order: NoteListOrder = NoteListOrder.TREE

    def __post_init__(self) -> None:
        if self.parent == ParentSelection.ALL:
            raise ValidationError("parent_id", "Leave parent_id unset to list every depth")
        if self.section is NoteSection.TRASH and self.parent is not None:
            raise ValidationError("parent_id", "The trash lists one level")

    @property
    def sort(self) -> NoteSort:
        if self.section is NoteSection.TRASH:
            return NoteSort.DELETED
        return NoteSort(self.order.value)

    def fingerprint(self) -> str:
        """Stable digest a cursor carries, so it resumes only the listing it came from."""
        parent = self.parent.value if isinstance(self.parent, ParentSelection) else self.parent
        shape = {
            "section": self.section.value if self.section else None,
            "parent": str(parent) if parent is not None else None,
            "types": sorted(node_type.value for node_type in self.node_types),
            "sort": self.sort.value,
        }
        return hashlib.sha256(dumps_bytes(shape, option=OPTION_SORT_KEYS)).hexdigest()[:24]


@dataclass(frozen=True, slots=True)
class NoteListPage:
    notes: list[Note]
    has_children: dict[UUID, bool]
    next_cursor: str | None
    total_count: int | None = None
    folder_count: int | None = None
    counts_capped: bool = False


def _folder_rank() -> Any:
    return case((Note.node_type == NodeType.FOLDER, 0), else_=1)


def sort_columns(listing: NoteListQuery) -> tuple[Any, ...]:
    """The keys a page orders by, last of them the row id."""
    match listing.sort:
        case NoteSort.DELETED:
            return (func.coalesce(Note.deleted_at, Note.updated_at), Note.id)
        case NoteSort.RECENT:
            return (Note.updated_at, Note.id)
        case NoteSort.TREE:
            return (_folder_rank(), func.lower(Note.title), Note.id)
        case _:
            assert_never(listing.sort)


def sort_order(listing: NoteListQuery) -> list[Any]:
    columns = sort_columns(listing)
    if listing.sort is NoteSort.TREE:
        return [column.asc() for column in columns]
    return [column.desc() for column in columns]


def cursor_value_type(listing: NoteListQuery) -> type[str] | type[datetime]:
    return str if listing.sort is NoteSort.TREE else datetime


def cursor_value(listing: NoteListQuery, keys: tuple[Any, ...]) -> str | datetime:
    """One keyset value for the row's sort keys; the tree folds rank and title into a string."""
    if listing.sort is NoteSort.TREE:
        rank, title = keys[0], keys[1]
        return f"{rank}{title}"
    return keys[0]


def after_cursor(listing: NoteListQuery, position: KeysetCursor) -> Any:
    """Rows strictly past ``position`` in listing order, as one row comparison."""
    columns = sort_columns(listing)
    if listing.sort is NoteSort.TREE:
        encoded = str(position.value)
        if encoded[:1] not in {"0", "1"}:
            raise ValidationError("cursor", "Malformed pagination cursor")
        return tuple_(*columns) > (int(encoded[:1]), encoded[1:], position.row_id)
    return tuple_(*columns) < (position.value, position.row_id)
