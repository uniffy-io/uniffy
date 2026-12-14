"""Shape of a files listing (sort, scope, filters) and the SQL each part contributes."""

import hashlib
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from enum import Enum
from typing import Any
from uuid import UUID

from sqlalchemy import String, Uuid, any_, cast, false, func, literal, or_, select, tuple_
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.sql import Select

from uniffy.core.content.references import CONTENT_URN_PREFIX
from uniffy.core.errors import ValidationError
from uniffy.core.json_codec import OPTION_SORT_KEYS, dumps_bytes
from uniffy.core.models.files.file import File
from uniffy.core.models.tags.tag import Tag, TagAssignment
from uniffy.core.pagination import KeysetCursor, KeysetValue
from uniffy.core.types import AccessMode, ContentType, ParentSelection, SortOrder

DEFAULT_PAGE_SIZE = 200
MAX_PAGE_SIZE = 500
# The first page counts at most this many rows and reports the count as capped past it,
# so a huge scope costs a bounded scan instead of a full one.
TOTAL_COUNT_CAP = 10_000
# Every tag is its own semi-join, and planning time grows much faster than the tag
# count. The web tag picker stops at the same number.
MAX_FILTER_TAGS = 20
MAX_FILTER_VALUES = 100

_FILE_URN_PREFIX = f"{CONTENT_URN_PREFIX}{ContentType.FILE.value}:"
_UUID_ARRAY = ARRAY(Uuid())


class FileSortField(str, Enum):
    UPDATED_AT = "updated_at"
    CREATED_AT = "created_at"
    FILENAME = "filename"
    SIZE = "size"


class FileViewScope(str, Enum):
    """Sidebar bucket, judged on the access mode a file reports to clients."""

    ALL = "all"
    PERSONAL = "personal"
    SHARED = "shared"
    ORGANIZATION = "organization"


class MimeCategory(str, Enum):
    """What the SQL function ``files_mime_category`` returns; the migrations own its rules."""

    DOCUMENT = "document"
    IMAGE = "image"
    VIDEO = "video"
    AUDIO = "audio"
    ARCHIVE = "archive"


_MIME_CATEGORY_VALUES = frozenset(category.value for category in MimeCategory)

# A dashboard asks for two weeks; a month keeps the range scan bounded.
MAX_ACTIVITY_DAYS = 31
ACTIVITY_DAY = timedelta(days=1)
# Local days run 23 to 25 hours across a daylight saving change.
_MAX_ACTIVITY_DAY_GAP = timedelta(hours=25)

SORT_VALUE_TYPES: dict[FileSortField, type[KeysetValue]] = {
    FileSortField.UPDATED_AT: datetime,
    FileSortField.CREATED_AT: datetime,
    FileSortField.FILENAME: str,
    FileSortField.SIZE: int,
}


@dataclass(frozen=True, slots=True)
class FileFilters:
    """Saved-filter criteria. Every set field narrows the listing; tags are AND-joined."""

    extensions: tuple[str, ...] = ()
    # Wire values; a category this server does not know matches no file.
    mime_categories: tuple[str, ...] = ()
    owner_ids: tuple[UUID, ...] = ()
    access_mode: AccessMode | None = None
    size_min_bytes: int | None = None
    size_max_bytes: int | None = None
    created_after: datetime | None = None
    created_before: datetime | None = None
    tag_ids: tuple[UUID, ...] = ()

    def __post_init__(self) -> None:
        _require_at_most("filter.tag_ids", self.tag_ids, MAX_FILTER_TAGS)
        _require_at_most("filter.extensions", self.extensions, MAX_FILTER_VALUES)
        _require_at_most("filter.mime_categories", self.mime_categories, MAX_FILTER_VALUES)
        _require_at_most("filter.owner_ids", self.owner_ids, MAX_FILTER_VALUES)

    def canonical(self) -> dict[str, Any]:
        return {
            "extensions": sorted({extension.lower() for extension in self.extensions}),
            "mime_categories": sorted(set(self.mime_categories)),
            "owner_ids": sorted({str(owner_id) for owner_id in self.owner_ids}),
            "access_mode": self.access_mode.value if self.access_mode else None,
            "size_min_bytes": self.size_min_bytes,
            "size_max_bytes": self.size_max_bytes,
            "created_after": self.created_after.isoformat() if self.created_after else None,
            "created_before": self.created_before.isoformat() if self.created_before else None,
            "tag_ids": sorted({str(tag_id) for tag_id in self.tag_ids}),
        }


def _require_at_most(field_name: str, values: tuple[object, ...], limit: int) -> None:
    # Duplicates collapse into one condition, so only distinct values count.
    if len(set(values)) > limit:
        raise ValidationError(field_name, f"At most {limit} distinct values")


@dataclass(frozen=True, slots=True)
class FileListQuery:
    """Everything that decides which files a listing returns and in what order.

    ``folder_id`` None is the root, ``ParentSelection.ALL`` every folder. A non-empty
    ``folder_ids`` lists those folders instead and requires ``folder_id`` None.
    """

    folder_id: UUID | ParentSelection | None = None
    view_scope: FileViewScope = FileViewScope.ALL
    filters: FileFilters = field(default_factory=FileFilters)
    group_id: UUID | None = None
    include_deleted: bool = False
    sort_field: FileSortField = FileSortField.UPDATED_AT
    sort_order: SortOrder = SortOrder.DESCENDING
    folder_ids: tuple[UUID, ...] = ()

    def __post_init__(self) -> None:
        _require_at_most("folder_ids", self.folder_ids, MAX_FILTER_VALUES)
        if self.folder_ids and self.folder_id is not None:
            raise ValidationError("folder_ids", "Set folder_id or folder_ids, not both")

    def fingerprint(self) -> str:
        """Stable digest a cursor carries, so it resumes only the listing it came from."""
        folder = (
            self.folder_id.value if isinstance(self.folder_id, ParentSelection) else self.folder_id
        )
        shape = {
            "folder": str(folder) if folder is not None else None,
            "scope": self.view_scope.value,
            "filters": self.filters.canonical(),
            "group": str(self.group_id) if self.group_id else None,
            "deleted": self.include_deleted,
            "sort": [self.sort_field.value, self.sort_order.value],
        }
        # Only when set, so cursors of listings without it keep their digest.
        if self.folder_ids:
            shape["folders"] = sorted({str(folder_id) for folder_id in self.folder_ids})
        return hashlib.sha256(dumps_bytes(shape, option=OPTION_SORT_KEYS)).hexdigest()[:24]


@dataclass(frozen=True, slots=True)
class FileListPage:
    files: list[File]
    next_cursor: str | None
    # Counted on the first page only; later pages leave it to the caller's first count.
    total_count: int | None
    total_count_capped: bool = False


def sort_key(sort_field: FileSortField) -> Any:
    match sort_field:
        case FileSortField.CREATED_AT:
            return File.created_at
        case FileSortField.FILENAME:
            return func.lower(File.filename)
        case FileSortField.SIZE:
            return File.size_bytes
        case _:
            return File.updated_at


def keyset_order(key: Any, sort_order: SortOrder) -> tuple[Any, Any]:
    if sort_order == SortOrder.ASCENDING:
        return key.asc(), File.id.asc()
    return key.desc(), File.id.desc()


def keyset_after(key: Any, sort_order: SortOrder, position: KeysetCursor) -> Any:
    """Rows strictly past ``position`` in listing order, as one row comparison an index can seek."""
    row = tuple_(key, File.id)
    boundary = (position.value, position.row_id)
    return row > boundary if sort_order == SortOrder.ASCENDING else row < boundary


def access_mode_condition(modes: Iterable[AccessMode], default_mode: AccessMode) -> Any:
    """Rows whose reported access mode is in ``modes``, a NULL row mode reporting ``default_mode``.

    The default is resolved once per request, so the planner estimates plain column tests
    instead of a per-row ``coalesce`` over the defaults table.
    """
    wanted = sorted(set(modes), key=lambda mode: mode.value)
    stored = File.access_mode == wanted[0] if len(wanted) == 1 else File.access_mode.in_(wanted)
    if default_mode in wanted:
        return or_(stored, File.access_mode.is_(None))
    # A NULL row mode compares to NULL here and drops out, so this must never be negated.
    return stored


_NOT_OPEN_TO_ORG = tuple(mode for mode in AccessMode if mode != AccessMode.OPEN_TO_ORG)


def view_scope_condition(
    scope: FileViewScope,
    user_id: UUID,
    default_mode: AccessMode,
    granted_ids: Select,
) -> Any | None:
    """Same buckets as the client's ``bucketForContent`` on the reported access mode.

    Someone else's file that is not open to the organization is visible only through a grant,
    so naming ``granted_ids`` in the shared bucket keeps its rows and starts the read there.
    """
    match scope:
        case FileViewScope.ORGANIZATION:
            return access_mode_condition((AccessMode.OPEN_TO_ORG,), default_mode)
        case FileViewScope.PERSONAL:
            return (File.owner_id == user_id) & access_mode_condition(_NOT_OPEN_TO_ORG, default_mode)
        case FileViewScope.SHARED:
            # An array rather than IN: the planner then probes the primary key once per grant
            # instead of scanning every private file in the organization for a hash semi-join.
            granted = func.array(granted_ids.scalar_subquery(), type_=_UUID_ARRAY)
            return (
                (File.owner_id != user_id)
                & access_mode_condition(_NOT_OPEN_TO_ORG, default_mode)
                & (File.id == any_(granted))
            )
        case _:
            return None


def file_extension() -> Any:
    """Text after the last dot, lowercased; a name without a dot is its own extension."""
    return func.lower(func.regexp_replace(File.filename, r"^.*\.", ""))


def known_mime_categories(categories: Iterable[str]) -> tuple[str, ...]:
    return tuple(sorted(set(categories) & _MIME_CATEGORY_VALUES))


def mime_category_condition(categories: tuple[str, ...]) -> Any:
    """Calls the indexed SQL function, so one category reads its index in update order."""
    known = known_mime_categories(categories)
    if not known:
        return false()
    category = func.files_mime_category(File.mime_type, File.filename)
    return category == known[0] if len(known) == 1 else category.in_(known)


def mime_category_branches(listing: FileListQuery) -> tuple[str, ...]:
    """Categories a page reads as one ordered index branch each, then merges.

    Under several categories the planner sorts every match: it misjudges how many rows the
    access filter keeps. A file has one category, so the branches never repeat a row.
    """
    if listing.sort_field != FileSortField.UPDATED_AT:
        return ()
    known = known_mime_categories(listing.filters.mime_categories)
    return known if len(known) > 1 else ()


def has_tag(tag_id: UUID, organization_id: UUID) -> Any:
    """Semi-join on the ``(tag_id, content_urn)`` primary key, one probe per listed file."""
    return (
        select(TagAssignment.tag_id)
        .join(Tag, Tag.id == TagAssignment.tag_id)
        .where(
            TagAssignment.tag_id == tag_id,
            TagAssignment.content_urn == literal(_FILE_URN_PREFIX) + cast(File.id, String),
            Tag.organization_id == organization_id,
        )
        .exists()
    )


def filter_conditions(
    filters: FileFilters,
    organization_id: UUID,
    default_mode: AccessMode,
) -> list[Any]:
    conditions: list[Any] = []
    if filters.extensions:
        wanted = sorted({extension.lower() for extension in filters.extensions})
        conditions.append(file_extension().in_(wanted))
    if filters.mime_categories:
        conditions.append(mime_category_condition(filters.mime_categories))
    if filters.owner_ids:
        conditions.append(File.owner_id.in_(sorted(set(filters.owner_ids))))
    if filters.access_mode is not None:
        conditions.append(access_mode_condition((filters.access_mode,), default_mode))
    if filters.size_min_bytes is not None:
        conditions.append(File.size_bytes >= filters.size_min_bytes)
    if filters.size_max_bytes is not None:
        conditions.append(File.size_bytes <= filters.size_max_bytes)
    if filters.created_after is not None:
        conditions.append(File.created_at >= filters.created_after)
    if filters.created_before is not None:
        conditions.append(File.created_at <= filters.created_before)
    conditions.extend(has_tag(tag_id, organization_id) for tag_id in sorted(set(filters.tag_ids)))
    return conditions


def require_activity_days(day_starts: Sequence[datetime]) -> None:
    """Consecutive day starts, so the counted range stays one bounded run of days."""
    if not day_starts:
        raise ValidationError("day_starts", "At least one day")
    if len(day_starts) > MAX_ACTIVITY_DAYS:
        raise ValidationError("day_starts", f"At most {MAX_ACTIVITY_DAYS} days")
    for earlier, later in zip(day_starts, day_starts[1:], strict=False):
        if not timedelta(0) < later - earlier <= _MAX_ACTIVITY_DAY_GAP:
            raise ValidationError("day_starts", "Days must be consecutive and ascending")
