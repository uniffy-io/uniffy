"""When a thumbnail object is final, and what one thumbnail read loads."""

import pytest

from uniffy.core.models.files.file import ExtractionStatus, File, ThumbnailStatus
from uniffy.core.types import generate_id
from uniffy.domains.files.thumbnails import thumbnail_key_query, thumbnail_settled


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
    file = File(
        organization_id=generate_id(),
        owner_id=generate_id(),
        filename="plan.png",
        original_filename="plan.png",
        mime_type="image/png",
        size_bytes=1,
        storage_key="original",
        storage_bucket="files",
        thumbnail_status=thumbnail_status,
        extraction_status=extraction_status,
    )

    assert thumbnail_settled(file) is settled


def test_the_read_selects_the_row_without_loading_media_info() -> None:
    sql = str(thumbnail_key_query(generate_id(), generate_id()))

    assert "files_media_info.thumbnail_key" in sql
    assert "LEFT OUTER JOIN files_media_info" in sql
    assert "files_files.storage_key" not in sql
