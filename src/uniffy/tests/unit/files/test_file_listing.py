"""Files listing shape: sort keys, cursors, scopes, filters and how a page is cut."""

import re
from datetime import UTC, datetime
from unittest.mock import AsyncMock, MagicMock

import pytest
from protobuf.wkt import Timestamp
from sqlalchemy import select, true
from sqlalchemy.dialects import postgresql
from uniffy_proto.files.v1.files_pb import FileSortField as ProtoFileSortField
from uniffy_proto.files.v1.files_pb import FileViewScope as ProtoFileViewScope
from uniffy_proto.files.v1.files_pb import FilterCriteria as ProtoFilterCriteria

from uniffy.core.converters import datetime_to_timestamp
from uniffy.core.errors import ValidationError
from uniffy.core.models.files.file import File
from uniffy.core.pagination import KeysetCursor, decode_keyset_cursor, encode_keyset_cursor
from uniffy.core.types import (
    AccessMode,
    ContentRole,
    ContentType,
    ParentSelection,
    SortOrder,
    generate_id,
)
from uniffy.domains.files.converters import (
    file_filters_from_proto,
    file_sort_field_from_proto,
    file_view_scope_from_proto,
)
from uniffy.domains.files.listing import (
    MAX_FILTER_TAGS,
    MAX_FILTER_VALUES,
    MAX_PAGE_SIZE,
    MIME_CATEGORY_PATTERNS,
    SORT_VALUE_TYPES,
    FileFilters,
    FileListQuery,
    FileSortField,
    FileViewScope,
    MimeCategory,
    access_mode_condition,
    filter_conditions,
    keyset_after,
    keyset_order,
    sort_key,
    view_scope_condition,
)
from uniffy.domains.files.queries import FileQueryOperations

USER = generate_id()
MOMENT = datetime(2026, 12, 13, 9, tzinfo=UTC)


def _sql(expression) -> str:
    return str(
        expression.compile(
            dialect=postgresql.dialect(),
            compile_kwargs={"literal_binds": True},
        )
    )


@pytest.mark.parametrize(
    ("sort_field", "column", "value_type"),
    [
        (FileSortField.UPDATED_AT, "files_files.updated_at", datetime),
        (FileSortField.CREATED_AT, "files_files.created_at", datetime),
        (FileSortField.FILENAME, "lower(files_files.filename)", str),
        (FileSortField.SIZE, "files_files.size_bytes", int),
    ],
)
def test_each_sort_field_orders_by_its_column_with_the_id_breaking_ties(
    sort_field: FileSortField, column: str, value_type: type
) -> None:
    key = sort_key(sort_field)

    assert _sql(key) == column
    assert SORT_VALUE_TYPES[sort_field] is value_type
    assert [_sql(term) for term in keyset_order(key, SortOrder.DESCENDING)] == [
        f"{column} DESC",
        "files_files.id DESC",
    ]
    assert [_sql(term) for term in keyset_order(key, SortOrder.ASCENDING)] == [
        f"{column} ASC",
        "files_files.id ASC",
    ]


def test_every_sort_field_has_a_cursor_value_type() -> None:
    assert set(SORT_VALUE_TYPES) == set(FileSortField)


@pytest.mark.parametrize(
    ("sort_order", "operator"),
    [(SortOrder.ASCENDING, ">"), (SortOrder.DESCENDING, "<")],
)
def test_the_keyset_seeks_past_the_cursor_as_one_row_comparison(
    sort_order: SortOrder, operator: str
) -> None:
    row_id = generate_id()
    predicate = keyset_after(
        sort_key(FileSortField.SIZE), sort_order, KeysetCursor(value=42, row_id=row_id)
    )

    sql = _sql(predicate)

    assert sql.startswith(f"(files_files.size_bytes, files_files.id) {operator} (42, ")
    assert str(row_id) in sql


def test_the_listing_fingerprint_ignores_order_case_and_duplicates_in_filters() -> None:
    owner_a, owner_b, tag = generate_id(), generate_id(), generate_id()
    first = FileListQuery(
        filters=FileFilters(
            extensions=("PDF", "docx"),
            mime_categories=("image", "document"),
            owner_ids=(owner_a, owner_b),
            tag_ids=(tag, tag),
        )
    )
    second = FileListQuery(
        filters=FileFilters(
            extensions=("docx", "pdf", "pdf"),
            mime_categories=("document", "image"),
            owner_ids=(owner_b, owner_a),
            tag_ids=(tag,),
        )
    )

    assert first.fingerprint() == second.fingerprint()


@pytest.mark.parametrize(
    "changed",
    [
        FileListQuery(sort_field=FileSortField.FILENAME),
        FileListQuery(sort_order=SortOrder.ASCENDING),
        FileListQuery(folder_id=ParentSelection.ALL),
        FileListQuery(folder_id=generate_id()),
        FileListQuery(view_scope=FileViewScope.SHARED),
        FileListQuery(include_deleted=True),
        FileListQuery(group_id=generate_id()),
        FileListQuery(filters=FileFilters(extensions=("pdf",))),
        FileListQuery(filters=FileFilters(access_mode=AccessMode.OPEN_TO_ORG)),
        FileListQuery(filters=FileFilters(size_min_bytes=1)),
        FileListQuery(filters=FileFilters(created_before=MOMENT)),
        FileListQuery(filters=FileFilters(tag_ids=(generate_id(),))),
    ],
)
def test_any_change_to_the_listing_changes_its_fingerprint(changed: FileListQuery) -> None:
    assert changed.fingerprint() != FileListQuery().fingerprint()


# Expected buckets follow the web client's MIME_CATEGORY_PATTERNS on the same types.
@pytest.mark.parametrize(
    ("mime_type", "categories"),
    [
        ("application/pdf", {MimeCategory.DOCUMENT}),
        ("application/msword", {MimeCategory.DOCUMENT}),
        ("application/vnd.ms-excel", {MimeCategory.DOCUMENT}),
        (
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            {MimeCategory.DOCUMENT},
        ),
        ("text/plain", {MimeCategory.DOCUMENT}),
        ("Text/CSV", {MimeCategory.DOCUMENT}),
        ("image/png", {MimeCategory.IMAGE}),
        ("image/x-targa", {MimeCategory.IMAGE, MimeCategory.ARCHIVE}),
        ("video/mp4", {MimeCategory.VIDEO}),
        ("audio/mpeg", {MimeCategory.AUDIO}),
        ("application/zip", {MimeCategory.ARCHIVE}),
        ("application/x-7z-compressed", {MimeCategory.ARCHIVE}),
        ("application/gzip", {MimeCategory.ARCHIVE}),
        ("application/vnd.rar", {MimeCategory.ARCHIVE}),
        ("application/json", set()),
        ("application/vnd.oasis.opendocument.text", set()),
    ],
)
def test_mime_categories_match_the_client_patterns(
    mime_type: str, categories: set[MimeCategory]
) -> None:
    matched = {
        category
        for category, pattern in MIME_CATEGORY_PATTERNS.items()
        if re.search(pattern, mime_type.lower())
    }

    assert matched == categories


def test_every_mime_category_has_a_pattern() -> None:
    assert set(MIME_CATEGORY_PATTERNS) == set(MimeCategory)


def test_an_unknown_mime_category_matches_no_file() -> None:
    conditions = filter_conditions(
        FileFilters(mime_categories=("spreadsheet",)), generate_id(), AccessMode.OPEN_TO_ORG
    )

    assert [_sql(condition) for condition in conditions] == ["false"]


def test_known_mime_categories_widen_each_other() -> None:
    (condition,) = filter_conditions(
        FileFilters(mime_categories=("video", "image", "spreadsheet")),
        generate_id(),
        AccessMode.OPEN_TO_ORG,
    )

    assert _sql(condition) == (
        "lower(files_files.mime_type) ~ '^image/' OR lower(files_files.mime_type) ~ '^video/'"
    )


def test_no_criteria_add_no_conditions() -> None:
    assert filter_conditions(FileFilters(), generate_id(), AccessMode.OPEN_TO_ORG) == []


def test_each_tag_is_its_own_org_scoped_semi_join() -> None:
    organization_id, tag_a, tag_b = generate_id(), generate_id(), generate_id()

    conditions = filter_conditions(
        FileFilters(tag_ids=(tag_a, tag_b, tag_a)), organization_id, AccessMode.OPEN_TO_ORG
    )

    assert len(conditions) == 2
    for condition in conditions:
        sql = _sql(select(File.id).where(condition))
        # Correlated on the listed file: the subquery reads no files of its own.
        assert "FROM tag_assignments JOIN tags ON tags.id = tag_assignments.tag_id \nWHERE" in sql
        assert (
            "tag_assignments.content_urn = ('urn:uniffy:content:FILE:' "
            "|| CAST(files_files.id AS VARCHAR))"
        ) in sql
        assert f"tags.organization_id = '{organization_id}'" in sql
        assert "GROUP BY" not in sql


def test_criteria_map_to_one_condition_each() -> None:
    conditions = filter_conditions(
        FileFilters(
            extensions=("PDF",),
            owner_ids=(USER,),
            access_mode=AccessMode.EXPLICIT_MEMBERS,
            size_min_bytes=10,
            size_max_bytes=20,
            created_after=MOMENT,
            created_before=MOMENT,
        ),
        generate_id(),
        AccessMode.OPEN_TO_ORG,
    )

    sql = [_sql(condition) for condition in conditions]
    assert sql[0] == ("lower(regexp_replace(files_files.filename, '^.*\\.', '')) IN ('pdf')")
    assert sql[1] == f"files_files.owner_id IN ('{USER}')"
    assert sql[2] == "files_files.access_mode = 'EXPLICIT_MEMBERS'"
    assert sql[3:5] == ["files_files.size_bytes >= 10", "files_files.size_bytes <= 20"]
    assert sql[5].startswith("files_files.created_at >= ")
    assert sql[6].startswith("files_files.created_at <= ")


GRANTED = select(File.id).where(File.owner_id == USER)


def test_the_all_scope_adds_nothing() -> None:
    assert view_scope_condition(FileViewScope.ALL, USER, AccessMode.OPEN_TO_ORG, GRANTED) is None


_OPEN = "files_files.access_mode = 'OPEN_TO_ORG'"
_PRIVATE = "files_files.access_mode IN ('EXPLICIT_MEMBERS', 'OWNER_ONLY')"
_NULL = "files_files.access_mode IS NULL"


@pytest.mark.parametrize(
    ("scope", "default_mode", "expected"),
    [
        (FileViewScope.ORGANIZATION, AccessMode.OPEN_TO_ORG, f"{_OPEN} OR {_NULL}"),
        (FileViewScope.ORGANIZATION, AccessMode.OWNER_ONLY, _OPEN),
        (
            FileViewScope.PERSONAL,
            AccessMode.OPEN_TO_ORG,
            f"files_files.owner_id = '{USER}' AND {_PRIVATE}",
        ),
        (
            FileViewScope.PERSONAL,
            AccessMode.EXPLICIT_MEMBERS,
            f"files_files.owner_id = '{USER}' AND ({_PRIVATE} OR {_NULL})",
        ),
    ],
)
def test_scopes_test_the_stored_mode_with_the_default_resolved_up_front(
    scope: FileViewScope, default_mode: AccessMode, expected: str
) -> None:
    assert _sql(view_scope_condition(scope, USER, default_mode, GRANTED)) == expected


def test_the_shared_scope_also_names_the_granted_files() -> None:
    sql = _sql(view_scope_condition(FileViewScope.SHARED, USER, AccessMode.OWNER_ONLY, GRANTED))

    assert sql.startswith(f"files_files.owner_id != '{USER}' AND ({_PRIVATE} OR {_NULL}) AND ")
    assert "files_files.id = ANY (array((SELECT files_files.id" in sql


@pytest.mark.parametrize("default_mode", list(AccessMode))
def test_a_null_row_mode_matches_exactly_when_the_default_is_wanted(
    default_mode: AccessMode,
) -> None:
    for wanted in AccessMode:
        sql = _sql(access_mode_condition((wanted,), default_mode))

        assert (_NULL in sql) is (wanted == default_mode), (wanted, default_mode)


def test_unset_proto_enums_list_everything_by_update_time() -> None:
    assert file_sort_field_from_proto(ProtoFileSortField.UNSPECIFIED) == FileSortField.UPDATED_AT
    assert file_view_scope_from_proto(ProtoFileViewScope.UNSPECIFIED) == FileViewScope.ALL
    assert file_sort_field_from_proto(ProtoFileSortField.SIZE) == FileSortField.SIZE
    assert file_view_scope_from_proto(ProtoFileViewScope.SHARED) == FileViewScope.SHARED


def test_filter_criteria_convert_with_presence_kept() -> None:
    tag = generate_id()

    filters = file_filters_from_proto(
        ProtoFilterCriteria(
            extensions=["pdf"],
            mime_categories=["image"],
            owner_ids=[str(USER)],
            size_min_bytes=0,
            created_after=datetime_to_timestamp(MOMENT),
            tag_ids=[str(tag)],
        )
    )

    assert filters == FileFilters(
        extensions=("pdf",),
        mime_categories=("image",),
        owner_ids=(USER,),
        size_min_bytes=0,
        created_after=MOMENT,
        tag_ids=(tag,),
    )
    assert file_filters_from_proto(None) == FileFilters()


def test_a_malformed_id_in_the_filter_is_a_validation_error() -> None:
    with pytest.raises(ValidationError) as refused:
        file_filters_from_proto(ProtoFilterCriteria(tag_ids=["not-a-uuid"]))

    assert refused.value.field == "filter.tag_ids"


def test_an_unknown_access_mode_criterion_is_refused_not_dropped() -> None:
    with pytest.raises(ValidationError) as refused:
        file_filters_from_proto(ProtoFilterCriteria(access_mode=99))

    assert refused.value.field == "filter.access_mode"


@pytest.mark.parametrize(
    ("criteria", "field"),
    [
        (ProtoFilterCriteria(created_after=Timestamp(seconds=10**12)), "filter.created_after"),
        (ProtoFilterCriteria(created_after=Timestamp(seconds=-(10**12))), "filter.created_after"),
        (ProtoFilterCriteria(created_before=Timestamp(nanos=-5)), "filter.created_before"),
        (ProtoFilterCriteria(created_before=Timestamp(seconds=10**20)), "filter.created_before"),
    ],
    ids=["after-past-year-9999", "after-before-year-1", "negative-nanos", "seconds-overflow"],
)
def test_an_out_of_range_creation_bound_is_a_validation_error(criteria, field: str) -> None:
    with pytest.raises(ValidationError) as refused:
        file_filters_from_proto(criteria)

    assert refused.value.field == field


def test_a_request_with_more_tags_than_the_cap_is_refused() -> None:
    tag_ids = [str(generate_id()) for _ in range(MAX_FILTER_TAGS + 1)]

    with pytest.raises(ValidationError) as refused:
        file_filters_from_proto(ProtoFilterCriteria(tag_ids=tag_ids))

    assert refused.value.field == "filter.tag_ids"


def test_repeated_tags_count_once_against_the_cap() -> None:
    tag_ids = tuple(generate_id() for _ in range(MAX_FILTER_TAGS))

    filters = FileFilters(tag_ids=tag_ids + tag_ids)

    assert len(filter_conditions(filters, generate_id(), AccessMode.OPEN_TO_ORG)) == MAX_FILTER_TAGS


@pytest.mark.parametrize(
    ("field", "make_value"),
    [
        ("tag_ids", lambda _: generate_id()),
        ("extensions", lambda index: f"ext{index}"),
        ("mime_categories", lambda index: f"category{index}"),
        ("owner_ids", lambda _: generate_id()),
    ],
)
def test_every_list_criterion_is_capped_where_filters_are_built(field, make_value) -> None:
    limit = MAX_FILTER_TAGS if field == "tag_ids" else MAX_FILTER_VALUES
    values = tuple(make_value(index) for index in range(limit + 1))

    FileFilters(**{field: values[:limit]})
    with pytest.raises(ValidationError) as refused:
        FileFilters(**{field: values})

    assert refused.value.field == f"filter.{field}"


def _file(size: int) -> File:
    return File(
        organization_id=generate_id(),
        owner_id=USER,
        filename=f"file-{size}.txt",
        original_filename=f"file-{size}.txt",
        mime_type="text/plain",
        size_bytes=size,
        storage_key=f"key/{size}",
        storage_bucket="bucket",
    )


def _operations(*results: object) -> FileQueryOperations:
    files = MagicMock()
    files.content_type = ContentType.FILE
    # The access filter lands in a WHERE clause, so it has to be real SQL.
    files.access_query.build_accessible_filter = AsyncMock(return_value=true())
    files.permission_checker.get_org_defaults = AsyncMock(
        return_value=(AccessMode.OPEN_TO_ORG, ContentRole.VIEWER)
    )
    files.session.execute = AsyncMock(side_effect=list(results))
    return FileQueryOperations(files)


def _count(total: int) -> MagicMock:
    return MagicMock(scalar_one=MagicMock(return_value=total))


def _rows(files: list[File]) -> MagicMock:
    return MagicMock(all=MagicMock(return_value=[(file, file.size_bytes) for file in files]))


SIZE_LISTING = FileListQuery(sort_field=FileSortField.SIZE)


async def test_the_first_page_counts_and_points_its_cursor_at_the_last_row_handed_out() -> None:
    files = [_file(size) for size in (40, 30, 20, 10)]
    operations = _operations(_count(4), _rows(files))

    page = await operations.list_files(USER, generate_id(), SIZE_LISTING, page_size=3)

    assert page.files == files[:3]
    assert page.total_count == 4
    assert page.next_cursor is not None
    cursor = decode_keyset_cursor(page.next_cursor, int, fingerprint=SIZE_LISTING.fingerprint())
    assert cursor == KeysetCursor(value=20, row_id=files[2].id)


async def test_a_cursor_page_skips_the_count_and_a_short_page_ends_the_walk() -> None:
    files = [_file(size) for size in (20, 10)]
    operations = _operations(_rows(files))
    cursor = encode_keyset_cursor(30, generate_id(), SIZE_LISTING.fingerprint())

    page = await operations.list_files(USER, generate_id(), SIZE_LISTING, cursor=cursor, page_size=3)

    assert page.files == files
    assert page.total_count is None
    assert page.next_cursor is None
    operations.session.execute.assert_awaited_once()


async def test_page_size_is_capped_however_much_the_caller_asks_for() -> None:
    files = [_file(size) for size in range(MAX_PAGE_SIZE + 2, 0, -1)]
    operations = _operations(_count(len(files)), _rows(files))

    page = await operations.list_files(USER, generate_id(), SIZE_LISTING, page_size=10_000)

    assert len(page.files) == MAX_PAGE_SIZE
    assert page.next_cursor is not None


@pytest.mark.parametrize(
    "cursor",
    [
        "not-a-real-cursor",
        encode_keyset_cursor(30, generate_id(), FileListQuery().fingerprint()),
        encode_keyset_cursor("file-30.txt", generate_id(), SIZE_LISTING.fingerprint()),
    ],
    ids=["garbage", "other-listing", "other-position-type"],
)
async def test_a_foreign_or_tampered_cursor_is_refused_before_any_query(cursor: str) -> None:
    operations = _operations()

    with pytest.raises(ValidationError):
        await operations.list_files(USER, generate_id(), SIZE_LISTING, cursor=cursor)

    operations.session.execute.assert_not_awaited()
    operations.access_query.build_accessible_filter.assert_not_awaited()
