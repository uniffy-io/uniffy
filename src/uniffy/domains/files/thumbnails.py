"""What a thumbnail read needs from the file row, and the HTTP validators derived from it."""

from dataclasses import dataclass
from uuid import UUID

from sqlalchemy import Select, select
from sqlalchemy.orm import load_only

from uniffy.core.models.files.file import ExtractionStatus, File, ThumbnailStatus
from uniffy.core.models.files.media_info import FileMediaInfo

# A versioned URL names bytes that no longer change once the pipelines settle.
VERSIONED_CACHE_CONTROL = "private, max-age=86400"
# Permission-gated bytes stay out of shared caches, and a revoked viewer's
# browser replays them for at most this long before revalidating.
UNVERSIONED_CACHE_CONTROL = "private, max-age=300, must-revalidate"

_THUMBNAIL_IN_FLIGHT = frozenset({ThumbnailStatus.PENDING, ThumbnailStatus.PROCESSING})
_EXTRACTION_IN_FLIGHT = frozenset({ExtractionStatus.PENDING, ExtractionStatus.PROCESSING})


def get_thumbnail_key(organization_id: UUID, file_id: UUID) -> str:
    """One object per file, overwritten by every regeneration."""
    return f"{organization_id}/thumbnails/{file_id}.jpg"


@dataclass(frozen=True, slots=True)
class ThumbnailSource:
    file_id: UUID
    key: str | None
    version: int
    thumbnail_status: ThumbnailStatus
    # Audio album art is written by metadata extraction rather than the thumbnail job.
    extraction_status: ExtractionStatus

    @property
    def settled(self) -> bool:
        """Neither pipeline can still overwrite the object behind ``key`` for this version."""
        return (
            self.thumbnail_status not in _THUMBNAIL_IN_FLIGHT
            and self.extraction_status not in _EXTRACTION_IN_FLIGHT
        )

    @property
    def etag(self) -> str:
        return (
            f'"{self.file_id}.v{self.version}'
            f'.{self.thumbnail_status.value}.{self.extraction_status.value}"'
        )

    def cache_control(self, requested_version: str | None) -> str:
        """Long caching only for the URL carrying this version once its thumbnail is final."""
        if requested_version == str(self.version) and self.settled:
            return VERSIONED_CACHE_CONTROL
        return UNVERSIONED_CACHE_CONTROL


def thumbnail_source_query(file_id: UUID, organization_id: UUID) -> Select:
    """The file's access columns and thumbnail facts in one statement, without ``media_info``."""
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
                File.version,
                File.thumbnail_status,
                File.extraction_status,
            )
        )
    )


def etag_matches(if_none_match: str | None, etag: str) -> bool:
    """Weak comparison over an ``If-None-Match`` list, as RFC 9110 requires for GET."""
    if not if_none_match:
        return False
    candidates = [candidate.strip() for candidate in if_none_match.split(",")]
    return any(
        candidate == "*" or candidate.removeprefix("W/") == etag  # noqa: PLR2004 - HTTP header token.
        for candidate in candidates
    )
