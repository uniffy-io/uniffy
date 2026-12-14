"""Proto <-> domain converters for files domain."""

from datetime import datetime
from uuid import UUID

from protobuf.wkt import Timestamp
from uniffy_proto.files.v1.files_pb import (
    ExtractionStatus as ProtoExtractionStatus,
)
from uniffy_proto.files.v1.files_pb import (
    File as ProtoFile,
)
from uniffy_proto.files.v1.files_pb import (
    FileMetadata as ProtoFileMetadata,
)
from uniffy_proto.files.v1.files_pb import (
    FileOwner as ProtoFileOwner,
)
from uniffy_proto.files.v1.files_pb import (
    FileSortField as ProtoFileSortField,
)
from uniffy_proto.files.v1.files_pb import (
    FileVersion as ProtoFileVersion,
)
from uniffy_proto.files.v1.files_pb import (
    FileViewScope as ProtoFileViewScope,
)
from uniffy_proto.files.v1.files_pb import (
    FilterCriteria as ProtoFilterCriteria,
)
from uniffy_proto.files.v1.files_pb import (
    Folder as ProtoFolder,
)
from uniffy_proto.files.v1.files_pb import PlaybackStatus as ProtoPlaybackStatus
from uniffy_proto.files.v1.files_pb import (
    TranscodeStatus as ProtoTranscodeStatus,
)
from uniffy_proto.files.v1.files_pb import (
    TreeNode as ProtoTreeNode,
)
from uniffy_proto.files.v1.files_pb import (
    UploadStatus as ProtoUploadStatus,
)

from uniffy.core.converters import datetime_to_timestamp, timestamp_to_datetime
from uniffy.core.converters.common_proto import (
    access_mode_from_proto,
    access_mode_to_proto,
    content_role_to_proto,
)
from uniffy.core.errors import ValidationError
from uniffy.core.models.files.file import ExtractionStatus, File, PlaybackStatus, TranscodeStatus
from uniffy.core.models.files.file_version import FileVersion
from uniffy.core.models.files.folder import Folder
from uniffy.core.models.files.media_info import FileMediaInfo
from uniffy.core.models.files.multipart_upload import MultipartUpload, UploadStatus
from uniffy.core.models.tags.tag import Tag
from uniffy.core.types import AccessMode, ContentRole
from uniffy.domains.files.folders.tree_reads import FolderBranch, walk
from uniffy.domains.files.listing import FileFilters, FileSortField, FileViewScope
from uniffy.domains.files.uploads import effective_upload_status
from uniffy.domains.tags.converters import tag_to_proto

EXTRACTION_STATUS_TO_PROTO = {
    ExtractionStatus.PENDING: ProtoExtractionStatus.PENDING,
    ExtractionStatus.PROCESSING: ProtoExtractionStatus.PROCESSING,
    ExtractionStatus.COMPLETED: ProtoExtractionStatus.COMPLETED,
    ExtractionStatus.FAILED: ProtoExtractionStatus.FAILED,
    ExtractionStatus.SKIPPED: ProtoExtractionStatus.SKIPPED,
}

TRANSCODE_STATUS_TO_PROTO = {
    TranscodeStatus.NOT_NEEDED: ProtoTranscodeStatus.NOT_NEEDED,
    TranscodeStatus.PENDING: ProtoTranscodeStatus.PENDING,
    TranscodeStatus.PROCESSING: ProtoTranscodeStatus.PROCESSING,
    TranscodeStatus.COMPLETED: ProtoTranscodeStatus.COMPLETED,
    TranscodeStatus.FAILED: ProtoTranscodeStatus.FAILED,
}

PLAYBACK_STATUS_TO_PROTO = {
    PlaybackStatus.NOT_NEEDED: ProtoPlaybackStatus.NOT_NEEDED,
    PlaybackStatus.PENDING: ProtoPlaybackStatus.PENDING,
    PlaybackStatus.PROCESSING: ProtoPlaybackStatus.PROCESSING,
    PlaybackStatus.COMPLETED: ProtoPlaybackStatus.COMPLETED,
    PlaybackStatus.FAILED: ProtoPlaybackStatus.FAILED,
}

UPLOAD_STATUS_TO_PROTO = {
    UploadStatus.ACTIVE: ProtoUploadStatus.ACTIVE,
    UploadStatus.COMPLETED: ProtoUploadStatus.COMPLETED,
    UploadStatus.ABORTED: ProtoUploadStatus.ABORTED,
    UploadStatus.EXPIRED: ProtoUploadStatus.EXPIRED,
}


def file_to_proto(
    file: File,
    user_role: ContentRole | None = None,
    owner_info: dict | None = None,
    group_ids: list[str] | None = None,
    tags: list[Tag] | None = None,
    effective_access_mode: AccessMode | None = None,
    effective_baseline_role: ContentRole | None = None,
) -> ProtoFile:
    proto_extraction = EXTRACTION_STATUS_TO_PROTO.get(
        file.extraction_status,
        ProtoExtractionStatus.PENDING,
    )
    proto_transcode = TRANSCODE_STATUS_TO_PROTO.get(
        file.transcode_status,
        ProtoTranscodeStatus.NOT_NEEDED,
    )

    resolved_mode = effective_access_mode if effective_access_mode is not None else file.access_mode
    resolved_baseline = (
        effective_baseline_role if effective_baseline_role is not None else file.baseline_role
    )
    proto_file = ProtoFile(
        id=str(file.id),
        urn=file.urn,
        organization_id=str(file.organization_id),
        owner_id=str(file.owner_id),
        access_mode=access_mode_to_proto(resolved_mode) if resolved_mode is not None else 0,
        filename=file.filename,
        original_filename=file.original_filename,
        mime_type=file.mime_type,
        size_bytes=file.size_bytes,
        version=file.version,
        extraction_status=proto_extraction,
        transcode_status=proto_transcode,
        playback_status=PLAYBACK_STATUS_TO_PROTO.get(
            file.playback_status, ProtoPlaybackStatus.NOT_NEEDED
        ),
        is_deleted=file.is_deleted,
        created_at=datetime_to_timestamp(file.created_at),
        updated_at=datetime_to_timestamp(file.updated_at),
        group_ids=group_ids or [],
        tags=[tag_to_proto(t) for t in tags] if tags else [],
    )

    if resolved_baseline is not None:
        proto_file.baseline_role = content_role_to_proto(resolved_baseline)

    if user_role is not None:
        proto_file.user_role = content_role_to_proto(user_role)

    if file.folder_id:
        proto_file.folder_id = str(file.folder_id)

    if file.description:
        proto_file.description = file.description

    if file.deleted_at:
        proto_file.deleted_at = datetime_to_timestamp(file.deleted_at)

    if owner_info:
        proto_file.owner_info = ProtoFileOwner(
            id=str(owner_info.get("id", "")),
            name=owner_info.get("name", ""),
            email=owner_info.get("email", ""),
        )

    if file.media_info:
        proto_file.metadata = _build_file_metadata_from_model(file.media_info)

    return proto_file


def _build_file_metadata_from_model(info: FileMediaInfo) -> ProtoFileMetadata:
    proto_meta = ProtoFileMetadata(
        has_thumbnail=info.thumbnail_key is not None,
    )

    if info.width is not None:
        proto_meta.width = info.width
    if info.height is not None:
        proto_meta.height = info.height
    if info.format:
        proto_meta.format = info.format
    if info.color_mode:
        proto_meta.color_mode = info.color_mode
    if info.duration_seconds is not None:
        proto_meta.duration_seconds = info.duration_seconds
    if info.page_count is not None:
        proto_meta.page_count = info.page_count
    if info.exif and isinstance(info.exif, dict):
        for key, value in info.exif.items():
            proto_meta.exif[str(key)] = str(value)
    if info.bitrate is not None:
        proto_meta.bitrate = info.bitrate
    if info.sample_rate is not None:
        proto_meta.sample_rate = info.sample_rate
    if info.channels is not None:
        proto_meta.channels = info.channels
    if info.extraction_error:
        proto_meta.error = info.extraction_error

    return proto_meta


def folder_to_proto(
    folder: Folder,
    effective_access_mode: AccessMode | None = None,
    effective_baseline_role: ContentRole | None = None,
) -> ProtoFolder:
    resolved_mode = (
        effective_access_mode if effective_access_mode is not None else folder.access_mode
    )
    resolved_baseline = (
        effective_baseline_role if effective_baseline_role is not None else folder.baseline_role
    )
    proto_folder = ProtoFolder(
        id=str(folder.id),
        urn=folder.urn,
        organization_id=str(folder.organization_id),
        owner_id=str(folder.owner_id),
        access_mode=access_mode_to_proto(resolved_mode) if resolved_mode is not None else 0,
        name=folder.name,
        is_deleted=folder.is_deleted,
        created_at=datetime_to_timestamp(folder.created_at),
        updated_at=datetime_to_timestamp(folder.updated_at),
        is_system=folder.is_system,
    )

    if resolved_baseline is not None:
        proto_folder.baseline_role = content_role_to_proto(resolved_baseline)

    if folder.parent_id:
        proto_folder.parent_id = str(folder.parent_id)

    if folder.deleted_at:
        proto_folder.deleted_at = datetime_to_timestamp(folder.deleted_at)

    return proto_folder


def file_version_to_proto(version: FileVersion) -> ProtoFileVersion:
    proto_version = ProtoFileVersion(
        id=str(version.id),
        file_id=str(version.file_id),
        version_number=version.version_number,
        size_bytes=version.size_bytes,
        uploaded_by=str(version.uploaded_by),
        created_at=datetime_to_timestamp(version.created_at),
    )

    if version.checksum_sha256:
        proto_version.checksum_sha256 = version.checksum_sha256

    return proto_version


def upload_to_proto_status(upload: MultipartUpload) -> ProtoUploadStatus:
    return UPLOAD_STATUS_TO_PROTO.get(
        effective_upload_status(upload),
        ProtoUploadStatus.ACTIVE,
    )


def tree_node_from_folder(
    folder: Folder,
    child_count: int = 0,
    size_bytes: int | None = None,
    effective_access_mode: AccessMode | None = None,
    present_as_root: bool = False,
) -> ProtoTreeNode:
    resolved_mode = (
        effective_access_mode if effective_access_mode is not None else folder.access_mode
    )
    node = ProtoTreeNode(
        id=str(folder.id),
        name=folder.name,
        is_folder=True,
        access_mode=access_mode_to_proto(resolved_mode) if resolved_mode is not None else 0,
        child_count=child_count,
        owner_id=str(folder.owner_id),
    )

    # A shared folder whose real parent the viewer cannot see is presented as
    # a root: echoing the hidden parent id would both leak it and detach the
    # node from every parent-keyed frontend lookup.
    if folder.parent_id and not present_as_root:
        node.parent_id = str(folder.parent_id)

    if size_bytes is not None:
        node.size_bytes = size_bytes

    return node


def files_tree_to_proto(roots: list[FolderBranch]) -> list[ProtoTreeNode]:
    # Leaves first, without recursion, so folder depth never meets the interpreter's limit.
    nodes: dict[UUID, ProtoTreeNode] = {}
    for branch in reversed(walk(roots)):
        node = tree_node_from_folder(
            branch.folder,
            branch.child_count,
            branch.size_bytes,
            effective_access_mode=branch.access_mode,
            present_as_root=branch.present_as_root,
        )
        node.children.extend(nodes.pop(child.folder.id) for child in branch.folders)
        nodes[branch.folder.id] = node
    return [nodes[branch.folder.id] for branch in roots]


FILE_SORT_FIELD_FROM_PROTO = {
    ProtoFileSortField.UNSPECIFIED: FileSortField.UPDATED_AT,
    ProtoFileSortField.UPDATED_AT: FileSortField.UPDATED_AT,
    ProtoFileSortField.CREATED_AT: FileSortField.CREATED_AT,
    ProtoFileSortField.FILENAME: FileSortField.FILENAME,
    ProtoFileSortField.SIZE: FileSortField.SIZE,
}

FILE_VIEW_SCOPE_FROM_PROTO = {
    ProtoFileViewScope.UNSPECIFIED: FileViewScope.ALL,
    ProtoFileViewScope.ALL: FileViewScope.ALL,
    ProtoFileViewScope.PERSONAL: FileViewScope.PERSONAL,
    ProtoFileViewScope.SHARED: FileViewScope.SHARED,
    ProtoFileViewScope.ORGANIZATION: FileViewScope.ORGANIZATION,
}


def file_sort_field_from_proto(value: ProtoFileSortField) -> FileSortField:
    sort_field = FILE_SORT_FIELD_FROM_PROTO.get(value)
    if sort_field is None:
        raise ValidationError("sort_field", "Unknown sort field")
    return sort_field


def file_view_scope_from_proto(value: ProtoFileViewScope) -> FileViewScope:
    scope = FILE_VIEW_SCOPE_FROM_PROTO.get(value)
    if scope is None:
        raise ValidationError("view_scope", "Unknown view scope")
    return scope


def file_filters_from_proto(criteria: ProtoFilterCriteria | None) -> FileFilters:
    if criteria is None:
        return FileFilters()
    access_mode = None
    if criteria.access_mode:
        access_mode = access_mode_from_proto(criteria.access_mode)
        # Dropping a criterion the server does not know would widen the listing.
        if access_mode is None:
            raise ValidationError("filter.access_mode", "Unknown access mode")
    return FileFilters(
        extensions=tuple(criteria.extensions),
        mime_categories=tuple(criteria.mime_categories),
        owner_ids=_uuid_tuple(criteria.owner_ids, "filter.owner_ids"),
        access_mode=access_mode,
        size_min_bytes=(criteria.size_min_bytes if criteria.has_field("size_min_bytes") else None),
        size_max_bytes=(criteria.size_max_bytes if criteria.has_field("size_max_bytes") else None),
        created_after=(
            _moment(criteria.created_after, "filter.created_after")
            if criteria.has_field("created_after")
            else None
        ),
        created_before=(
            _moment(criteria.created_before, "filter.created_before")
            if criteria.has_field("created_before")
            else None
        ),
        tag_ids=_uuid_tuple(criteria.tag_ids, "filter.tag_ids"),
    )


def _moment(timestamp: Timestamp, field: str) -> datetime:
    try:
        return timestamp_to_datetime(timestamp)
    except ValueError, OverflowError, OSError:
        raise ValidationError(field, "Out of range") from None


def folder_ids_from_proto(values: list[str]) -> tuple[UUID, ...]:
    return _uuid_tuple(values, "folder_ids")


def _uuid_tuple(values: list[str], field: str) -> tuple[UUID, ...]:
    try:
        return tuple(UUID(value) for value in values)
    except ValueError:
        raise ValidationError(field, "Not a valid id") from None
