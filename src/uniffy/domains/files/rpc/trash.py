"""Files RPC handlers."""

from uuid import UUID

from connectrpc.code import Code
from connectrpc.errors import ConnectError
from connectrpc.request import RequestContext
from loguru import logger
from uniffy_proto.files.v1.files_pb import (
    EmptyTrashRequest,
    EmptyTrashResponse,
    ListTrashRequest,
    ListTrashResponse,
    RestoreFolderRequest,
    RestoreFolderResponse,
    TrashFolderSummary,
)
from uniffy_proto.files.v1.files_pb import Folder as ProtoFolder

from uniffy.core.auth.permissions import resolve_effective_policy
from uniffy.core.auth.permissions.checker import PermissionChecker
from uniffy.core.auth.principal import current_user_id, resolve_organization_id
from uniffy.core.errors import NotFoundError, PermissionDeniedError, ValidationError
from uniffy.core.models.files.folder import Folder
from uniffy.core.types import ContentType
from uniffy.domains.files.converters import (
    file_to_proto,
    folder_to_proto,
)
from uniffy.domains.files.listing import DEFAULT_PAGE_SIZE
from uniffy.domains.files.operations import FileOperations, FolderOperations
from uniffy.infrastructure.database import open_session

logger = logger.bind(component="files.rpc.trash")

from uniffy.domains.files.rpc.support import (
    _file_urn,
    _hydrate_file_tags,
    _resolve_folder_effective_policy,
)


class TrashHandlers:
    async def empty_trash(
        self,
        request: EmptyTrashRequest,
        ctx: RequestContext,
    ) -> EmptyTrashResponse:
        """Empty trash for the current user."""
        try:
            organization_id = resolve_organization_id(request.organization_id)
        except ValueError:
            raise ConnectError(Code.INVALID_ARGUMENT, "Invalid organization_id")

        user_id = current_user_id()

        try:
            async with open_session() as session:
                ops = FileOperations(session, self.storage, self.search_indexer)
                files_deleted, folders_deleted = await ops.empty_trash(
                    user_id=user_id,
                    organization_id=organization_id,
                )

                return EmptyTrashResponse(
                    success=True,
                    message=f"Deleted {files_deleted} files and {folders_deleted} folders",
                    files_deleted=files_deleted,
                    folders_deleted=folders_deleted,
                )

        except ConnectError:
            raise
        except Exception as e:
            logger.exception(f"Error emptying trash: {e}")
            raise ConnectError(Code.INTERNAL, "Internal server error")

    async def list_trash(
        self,
        request: ListTrashRequest,
        ctx: RequestContext,
    ) -> ListTrashResponse:
        """One page of one level of the caller's trash."""
        try:
            organization_id = resolve_organization_id(request.organization_id)
            folder_id = UUID(request.folder_id) if request.has_field("folder_id") else None
        except ValueError:
            raise ConnectError(Code.INVALID_ARGUMENT, "Invalid ID format")

        user_id = current_user_id()

        try:
            async with open_session() as session:
                ops = FileOperations(session, self.storage, self.search_indexer)
                page = await ops.list_trash_page(
                    user_id,
                    organization_id,
                    folder_id=folder_id,
                    cursor=request.cursor if request.has_field("cursor") else None,
                    page_size=request.page_size or DEFAULT_PAGE_SIZE,
                )
                tags_by_urn = await _hydrate_file_tags(session, organization_id, page.files)
                checker = PermissionChecker(session)
                file_defaults = await checker.get_org_defaults(organization_id, ContentType.FILE)
                folder_defaults = await checker.get_org_defaults(organization_id, ContentType.FOLDER)

                def folder_proto(folder: Folder) -> ProtoFolder:
                    mode, baseline = resolve_effective_policy(
                        folder.access_mode, folder.baseline_role, *folder_defaults
                    )
                    return folder_to_proto(
                        folder, effective_access_mode=mode, effective_baseline_role=baseline
                    )

                proto_files = []
                for f in page.files:
                    mode, baseline = resolve_effective_policy(
                        f.access_mode, f.baseline_role, *file_defaults
                    )
                    proto_files.append(
                        file_to_proto(
                            f,
                            tags=tags_by_urn.get(_file_urn(f.id), []),
                            effective_access_mode=mode,
                            effective_baseline_role=baseline,
                        )
                    )
                return ListTrashResponse(
                    files=proto_files,
                    folders=[folder_proto(folder) for folder in page.folders],
                    next_cursor=page.next_cursor,
                    path=[folder_proto(folder) for folder in page.path],
                    folder_summaries={
                        str(folder_id): TrashFolderSummary(
                            item_count=summary.item_count, size_bytes=summary.size_bytes
                        )
                        for folder_id, summary in page.summaries.items()
                    },
                )

        except NotFoundError:
            raise ConnectError(Code.NOT_FOUND, "Folder not found")
        except ValidationError as e:
            raise ConnectError(Code.INVALID_ARGUMENT, str(e))
        except ConnectError:
            raise
        except Exception as e:
            logger.exception(f"Error listing trash: {e}")
            raise ConnectError(Code.INTERNAL, "Internal server error")

    async def restore_folder(
        self,
        request: RestoreFolderRequest,
        ctx: RequestContext,
    ) -> RestoreFolderResponse:
        """Restore a soft-deleted folder (and its soft-deleted contents)."""
        try:
            folder_id = UUID(request.folder_id)
            organization_id = resolve_organization_id(request.organization_id)
        except ValueError:
            raise ConnectError(Code.INVALID_ARGUMENT, "Invalid ID format")

        user_id = current_user_id()

        try:
            async with open_session() as session:
                ops = FolderOperations(session, self.storage, self.search_indexer)
                folder = await ops.restore_folder(
                    user_id=user_id,
                    organization_id=organization_id,
                    folder_id=folder_id,
                )
                eff_mode, eff_baseline = await _resolve_folder_effective_policy(
                    session,
                    organization_id,
                    folder,
                )
                return RestoreFolderResponse(
                    folder=folder_to_proto(
                        folder,
                        effective_access_mode=eff_mode,
                        effective_baseline_role=eff_baseline,
                    )
                )

        except NotFoundError:
            raise ConnectError(Code.NOT_FOUND, "Folder not found")
        except PermissionDeniedError:
            raise ConnectError(Code.PERMISSION_DENIED, "Access denied")
        except ConnectError:
            raise
        except Exception as e:
            logger.exception(f"Error restoring folder: {e}")
            raise ConnectError(Code.INTERNAL, "Internal server error")
