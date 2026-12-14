"""File model for the files feature."""

from datetime import UTC, datetime
from enum import Enum
from uuid import UUID

from sqlalchemy import BigInteger, Column, DateTime, Index, text
from sqlalchemy import Enum as SAEnum
from sqlmodel import Field, Relationship, SQLModel

from uniffy.core.models.files.media_info import FileMediaInfo  # noqa: F401
from uniffy.core.types import AccessMode, ContentRole, generate_id

# Listings never show trashed files, so the listing indexes leave them out.
_LIVE_ROWS = text("is_deleted = false")
_TRASHED_ROWS = text("is_deleted = true")


class ExtractionStatus(str, Enum):
    """Text-extraction pipeline state for full-text search indexing."""

    PENDING = "PENDING"
    PROCESSING = "PROCESSING"
    COMPLETED = "COMPLETED"
    FAILED = "FAILED"
    SKIPPED = "SKIPPED"


class ThumbnailStatus(str, Enum):
    """Thumbnail-generation pipeline state."""

    PENDING = "PENDING"
    PROCESSING = "PROCESSING"
    COMPLETED = "COMPLETED"
    FAILED = "FAILED"
    SKIPPED = "SKIPPED"


class TranscodeStatus(str, Enum):
    """Recording conversion gates downloads until the promised MP4 is available."""

    NOT_NEEDED = "NOT_NEEDED"
    PENDING = "PENDING"
    PROCESSING = "PROCESSING"
    COMPLETED = "COMPLETED"
    FAILED = "FAILED"


class PlaybackStatus(str, Enum):
    NOT_NEEDED = "NOT_NEEDED"
    PENDING = "PENDING"
    PROCESSING = "PROCESSING"
    COMPLETED = "COMPLETED"
    FAILED = "FAILED"


class File(SQLModel, table=True):
    """Uploaded file row. Org-scoped, supports versioning and folder placement."""

    __tablename__ = "files_files"
    __table_args__ = (
        # Serves the per-folder COUNT/SUM aggregate behind folder mention stats.
        Index("ix_files_files_folder_id_is_deleted", "folder_id", "is_deleted"),
        # Every folder by update time: organization leads, id breaks ties for keyset pages.
        Index(
            "ix_files_files_org_updated_at",
            "organization_id",
            "updated_at",
            "id",
            postgresql_where=_LIVE_ROWS,
        ),
        # Every folder by creation time: organization leads, id breaks ties.
        Index(
            "ix_files_files_org_created_at",
            "organization_id",
            "created_at",
            "id",
            postgresql_where=_LIVE_ROWS,
        ),
        # Every folder by case-folded name: organization leads, id breaks ties between equal names.
        Index(
            "ix_files_files_org_filename",
            "organization_id",
            text("lower(filename)"),
            "id",
            postgresql_where=_LIVE_ROWS,
        ),
        # Every folder by size: organization leads, id breaks ties.
        Index(
            "ix_files_files_org_size",
            "organization_id",
            "size_bytes",
            "id",
            postgresql_where=_LIVE_ROWS,
        ),
        # One folder by update time: organization and folder lead, id breaks ties. A root page
        # (folder IS NULL) gets no order from these, so it reads the every-folder index instead.
        Index(
            "ix_files_files_org_folder_updated_at",
            "organization_id",
            "folder_id",
            "updated_at",
            "id",
            postgresql_where=_LIVE_ROWS,
        ),
        # One folder by creation time: organization and folder lead, id breaks ties.
        Index(
            "ix_files_files_org_folder_created_at",
            "organization_id",
            "folder_id",
            "created_at",
            "id",
            postgresql_where=_LIVE_ROWS,
        ),
        # One folder by case-folded name: organization and folder lead, id breaks ties.
        Index(
            "ix_files_files_org_folder_filename",
            "organization_id",
            "folder_id",
            text("lower(filename)"),
            "id",
            postgresql_where=_LIVE_ROWS,
        ),
        # One folder by size: organization and folder lead, id breaks ties.
        Index(
            "ix_files_files_org_folder_size",
            "organization_id",
            "folder_id",
            "size_bytes",
            "id",
            postgresql_where=_LIVE_ROWS,
        ),
        # A file category filter by update time. `files_mime_category` is a SQL function the
        # migrations define; the listing filter calls the same function so the index matches.
        Index(
            "ix_files_files_org_mime_updated_at",
            "organization_id",
            text("files_mime_category(mime_type, filename)"),
            "updated_at",
            "id",
            postgresql_where=_LIVE_ROWS,
        ),
        # A member's trash, most recently deleted first; id breaks ties for keyset pages.
        Index(
            "ix_files_files_trash",
            "organization_id",
            "owner_id",
            "deleted_at",
            "id",
            postgresql_where=_TRASHED_ROWS,
        ),
    )

    id: UUID = Field(default_factory=generate_id, primary_key=True, nullable=False)
    organization_id: UUID = Field(foreign_key="login_organizations.id", nullable=False, index=True)
    owner_id: UUID = Field(foreign_key="login_users.id", nullable=False, index=True)
    access_mode: AccessMode | None = Field(
        default=None,
        sa_column=Column(
            SAEnum(
                AccessMode,
                name="accessmode",
                values_callable=lambda x: [e.value for e in x],
                create_type=False,
            ),
            nullable=True,
            index=True,
        ),
    )
    baseline_role: ContentRole | None = Field(
        default=None,
        sa_column=Column(
            SAEnum(
                ContentRole,
                name="contentrole",
                values_callable=lambda x: [e.value for e in x],
                create_type=False,
            ),
            nullable=True,
        ),
    )
    filename: str = Field(max_length=500, nullable=False)
    original_filename: str = Field(max_length=500, nullable=False)
    mime_type: str = Field(max_length=255, nullable=False)
    size_bytes: int = Field(sa_column=Column(BigInteger, nullable=False))
    storage_key: str = Field(max_length=1000, nullable=False)
    storage_bucket: str = Field(max_length=255, nullable=False)
    folder_id: UUID | None = Field(default=None, foreign_key="files_folders.id", index=True)
    description: str | None = Field(default=None, max_length=2000)
    version: int = Field(default=1, nullable=False)
    current_version_id: UUID | None = Field(
        default=None, foreign_key="files_file_versions.id", nullable=True
    )
    extraction_status: ExtractionStatus = Field(
        default=ExtractionStatus.PENDING,
        sa_column=Column(
            SAEnum(
                ExtractionStatus,
                name="extractionstatus",
                values_callable=lambda x: [e.value for e in x],
            ),
            nullable=False,
            server_default="PENDING",
        ),
    )
    thumbnail_status: ThumbnailStatus = Field(
        default=ThumbnailStatus.SKIPPED,
        sa_column=Column(
            SAEnum(
                ThumbnailStatus,
                name="thumbnailstatus",
                values_callable=lambda x: [e.value for e in x],
                create_type=False,
            ),
            nullable=False,
            server_default="SKIPPED",
        ),
    )
    transcode_status: TranscodeStatus = Field(
        default=TranscodeStatus.NOT_NEEDED,
        sa_column=Column(
            SAEnum(
                TranscodeStatus,
                name="transcodestatus",
                values_callable=lambda x: [e.value for e in x],
                create_type=False,
            ),
            nullable=False,
            server_default="NOT_NEEDED",
        ),
    )
    playback_status: PlaybackStatus = Field(
        default=PlaybackStatus.NOT_NEEDED,
        sa_column=Column(
            SAEnum(PlaybackStatus, name="playbackstatus", create_type=False),
            nullable=False,
            server_default="NOT_NEEDED",
        ),
    )
    playback_key: str | None = Field(default=None, max_length=1000)
    playback_version: int | None = Field(default=None)
    playback_attempts: int = Field(default=0, nullable=False)
    playback_started_at: datetime | None = Field(
        default=None, sa_column=Column(DateTime(timezone=True))
    )
    playback_error: str | None = Field(default=None, max_length=2000)
    is_deleted: bool = Field(default=False, nullable=False)
    deleted_at: datetime | None = Field(default=None, sa_column=Column(DateTime(timezone=True)))
    created_at: datetime = Field(
        default_factory=lambda: datetime.now(UTC),
        sa_column=Column(DateTime(timezone=True), nullable=False),
    )
    updated_at: datetime = Field(
        default_factory=lambda: datetime.now(UTC),
        sa_column=Column(
            DateTime(timezone=True),
            nullable=False,
            # Bulk inserts skip the Python default; listings sort and page on this column.
            server_default=text("now()"),
            onupdate=lambda: datetime.now(UTC),
        ),
    )
    # Processing status writes move this instead of updated_at. It and the status columns stay
    # unindexed so those writes touch no indexed column and can be heap-only updates.
    processing_changed_at: datetime = Field(
        default_factory=lambda: datetime.now(UTC),
        sa_column=Column(DateTime(timezone=True), nullable=False, server_default=text("now()")),
    )

    media_info: FileMediaInfo | None = Relationship(
        sa_relationship_kwargs={
            "uselist": False,
            "lazy": "noload",
            "cascade": "all, delete-orphan",
        },
    )

    @property
    def urn(self) -> str:
        return f"urn:uniffy:content:FILE:{self.id}"

    def __repr__(self) -> str:
        return (
            f"<File(id={self.id}, filename={self.filename!r}, "
            f"access_mode={self.access_mode}, organization_id={self.organization_id})>"
        )
