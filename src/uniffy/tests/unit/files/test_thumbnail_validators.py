"""Thumbnail ETags and cache lifetimes follow the file version and the pipelines behind the bytes."""

import pytest

from uniffy.core.models.files.file import ExtractionStatus, ThumbnailStatus
from uniffy.core.types import generate_id
from uniffy.domains.files.thumbnails import (
    UNVERSIONED_CACHE_CONTROL,
    VERSIONED_CACHE_CONTROL,
    ThumbnailSource,
    etag_matches,
    thumbnail_source_query,
)

FILE_ID = generate_id()


def _source(
    version: int = 3,
    thumbnail_status: ThumbnailStatus = ThumbnailStatus.COMPLETED,
    extraction_status: ExtractionStatus = ExtractionStatus.COMPLETED,
) -> ThumbnailSource:
    return ThumbnailSource(
        file_id=FILE_ID,
        key="thumbs/key.jpg",
        version=version,
        thumbnail_status=thumbnail_status,
        extraction_status=extraction_status,
    )


def test_the_etag_names_the_version_and_both_pipeline_states() -> None:
    assert _source().etag == f'"{FILE_ID}.v3.COMPLETED.COMPLETED"'
    assert _source(version=4).etag != _source().etag
    assert _source(thumbnail_status=ThumbnailStatus.PENDING).etag != _source().etag
    assert _source(extraction_status=ExtractionStatus.PROCESSING).etag != _source().etag


@pytest.mark.parametrize(
    ("thumbnail_status", "extraction_status", "settled"),
    [
        (ThumbnailStatus.COMPLETED, ExtractionStatus.COMPLETED, True),
        (ThumbnailStatus.SKIPPED, ExtractionStatus.COMPLETED, True),
        (ThumbnailStatus.FAILED, ExtractionStatus.SKIPPED, True),
        (ThumbnailStatus.PENDING, ExtractionStatus.COMPLETED, False),
        (ThumbnailStatus.PROCESSING, ExtractionStatus.COMPLETED, False),
        (ThumbnailStatus.SKIPPED, ExtractionStatus.PENDING, False),
        (ThumbnailStatus.COMPLETED, ExtractionStatus.PROCESSING, False),
    ],
)
def test_only_finished_pipelines_count_as_settled(
    thumbnail_status, extraction_status, settled
) -> None:
    source = _source(thumbnail_status=thumbnail_status, extraction_status=extraction_status)

    assert source.settled is settled
    expected = VERSIONED_CACHE_CONTROL if settled else UNVERSIONED_CACHE_CONTROL
    assert source.cache_control("3") == expected


@pytest.mark.parametrize("requested", [None, "", "2", "03", "v3", "COMPLETED"])
def test_any_url_but_the_current_version_keeps_the_short_lifetime(requested) -> None:
    assert _source().cache_control(requested) == UNVERSIONED_CACHE_CONTROL


def test_both_lifetimes_stay_private() -> None:
    assert VERSIONED_CACHE_CONTROL.startswith("private")
    assert UNVERSIONED_CACHE_CONTROL.startswith("private")


@pytest.mark.parametrize(
    ("header", "matches"),
    [
        (None, False),
        ("", False),
        ('"{id}.v3.COMPLETED.COMPLETED"', True),
        ('W/"{id}.v3.COMPLETED.COMPLETED"', True),
        ('"other", "{id}.v3.COMPLETED.COMPLETED"', True),
        ("*", True),
        ('"{id}.v2.COMPLETED.COMPLETED"', False),
        ("{id}.v3.COMPLETED.COMPLETED", False),
    ],
    ids=["absent", "empty", "strong", "weak", "list", "any", "older-version", "unquoted"],
)
def test_if_none_match_uses_weak_comparison_over_a_list(header, matches) -> None:
    value = header.format(id=FILE_ID) if header is not None else None

    assert etag_matches(value, _source().etag) is matches


def test_the_read_selects_the_row_without_loading_media_info() -> None:
    sql = str(thumbnail_source_query(FILE_ID, generate_id()))

    assert "files_media_info.thumbnail_key" in sql
    assert "LEFT OUTER JOIN files_media_info" in sql
    assert "files_files.storage_key" not in sql
