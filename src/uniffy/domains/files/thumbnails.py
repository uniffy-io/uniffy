"""What a thumbnail read needs from the file row."""

from uuid import UUID

from sqlalchemy import Select, select
from sqlalchemy.orm import load_only

from uniffy.core.models.files.file import ExtractionStatus, File, ThumbnailStatus
from uniffy.core.models.files.media_info import FileMediaInfo

_THUMBNAIL_IN_FLIGHT = frozenset({ThumbnailStatus.PENDING, ThumbnailStatus.PROCESSING})
_EXTRACTION_IN_FLIGHT = frozenset({ExtractionStatus.PENDING, ExtractionStatus.PROCESSING})


def get_thumbnail_key(organization_id: UUID, file_id: UUID) -> str:
    """One object per file, overwritten by every regeneration."""
    return f"{organization_id}/thumbnails/{file_id}.jpg"


def thumbnail_settled(file: File) -> bool:
    """Neither pipeline can still write the thumbnail; album art comes from metadata extraction."""
    return (
        file.thumbnail_status not in _THUMBNAIL_IN_FLIGHT
        and file.extraction_status not in _EXTRACTION_IN_FLIGHT
    )


def thumbnail_key_query(file_id: UUID, organization_id: UUID) -> Select:
    """The file's access columns and its thumbnail key in one statement, without ``media_info``."""
    return (
        select(File, FileMediaInfo.thumbnail_key)
        .outerjoin(FileMediaInfo, FileMediaInfo.file_id == File.id)
        .where(File.id == file_id, File.organization_id == organization_id)
        .options(
            load_only(
                File.organization_id,
                File.owner_id,
                File.access_mode,
                File.baseline_role,
                File.is_deleted,
            )
        )
    )
