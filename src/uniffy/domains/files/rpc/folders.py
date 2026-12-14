"""Files RPC handlers."""

from uuid import UUID

from connectrpc.code import Code
from connectrpc.errors import ConnectError
from connectrpc.request import RequestContext
from loguru import logger
from uniffy_proto.files.v1.files_pb import (
    CreateFolderRequest,
    CreateFolderResponse,
    DeleteFolderRequest,
    DeleteFolderResponse,
    GetFilesTreeRequest,
    GetFilesTreeResponse,
    UpdateFolderRequest,
    UpdateFolderResponse,
)

from uniffy.core.auth.permissions import resolve_access_policy
from uniffy.core.auth.principal import current_user_id, resolve_organization_id
from uniffy.core.converters.common_proto import (
    access_mode_from_proto,
    content_role_from_proto,
)
from uniffy.core.errors import NotFoundError, PermissionDeniedError, ValidationError
from uniffy.core.types import ContentType
from uniffy.domains.files.converters import (
    files_tree_to_proto,
    folder_to_proto,
)
from uniffy.domains.files.folders.tree_reads import FolderTreeReader
from uniffy.domains.files.operations import FolderOperations
from uniffy.domains.permissions.members import ContentMembersOperations
from uniffy.infrastructure.database import open_session

logger = logger.bind(component="files.rpc.folders")

from uniffy.domains.files.rpc.support import (
    _resolve_folder_effective_policy,
)


class FolderHandlers:
    async def create_folder(
        self,
        request: CreateFolderRequest,
        ctx: RequestContext,
    ) -> CreateFolderResponse:
        """Create a new folder."""
        try:
            organization_id = resolve_organization_id(request.organization_id)
        except ValueError:
            raise ConnectError(Code.INVALID_ARGUMENT, "Invalid organization_id")

        user_id = current_user_id()

        parent_id = None
        if request.has_field("parent_id"):
            try:
                parent_id = UUID(request.parent_id)
            except ValueError:
                raise ConnectError(Code.INVALID_ARGUMENT, "Invalid parent_id")

        access_mode = None
        if request.access_mode:
            access_mode = access_mode_from_proto(request.access_mode)
        baseline_role = None
        if request.baseline_role:
            baseline_role = content_role_from_proto(request.baseline_role)

        try:
            async with open_session() as session:
                ops = FolderOperations(session, self.storage, self.search_indexer)
                folder = await ops.create(
                    user_id=user_id,
                    organization_id=organization_id,
                    name=request.name,
                    parent_id=parent_id,
                    access_mode=access_mode,
                    baseline_role=baseline_role,
                )
                eff_mode, eff_baseline = await _resolve_folder_effective_policy(
                    session,
                    organization_id,
                    folder,
                )
                return CreateFolderResponse(
                    folder=folder_to_proto(
                        folder,
                        effective_access_mode=eff_mode,
                        effective_baseline_role=eff_baseline,
                    )
                )

        except ValidationError as e:
            raise ConnectError(Code.INVALID_ARGUMENT, str(e))
        except ConnectError:
            raise
        except Exception as e:
            logger.exception(f"Error creating folder: {e}")
            raise ConnectError(Code.INTERNAL, "Internal server error")

    async def update_folder(
        self,
        request: UpdateFolderRequest,
        ctx: RequestContext,
    ) -> UpdateFolderResponse:
        """Update a folder."""
        try:
            folder_id = UUID(request.folder_id)
            organization_id = resolve_organization_id(request.organization_id)
        except ValueError:
            raise ConnectError(Code.INVALID_ARGUMENT, "Invalid ID format")

        user_id = current_user_id()

        parent_id = None
        if request.has_field("parent_id"):
            if request.parent_id == "":
                parent_id = ""  # Move to root
            else:
                try:
                    parent_id = UUID(request.parent_id)
                except ValueError:
                    raise ConnectError(Code.INVALID_ARGUMENT, "Invalid parent_id")

        try:
            async with open_session() as session:
                ops = FolderOperations(session, self.storage, self.search_indexer)

                if request.access_mode:
                    new_access_mode = access_mode_from_proto(request.access_mode)
                    if new_access_mode is None:
                        raise ConnectError(Code.INVALID_ARGUMENT, "Invalid access_mode")
                    new_baseline_role = None
                    if request.baseline_role:
                        new_baseline_role = content_role_from_proto(request.baseline_role)
                    new_access_mode, new_baseline_role = await resolve_access_policy(
                        session,
                        organization_id,
                        ContentType.FOLDER,
                        new_access_mode,
                        new_baseline_role,
                    )
                    members_ops = ContentMembersOperations(session, self.search_indexer)
                    await members_ops.set_access_mode(
                        actor_user_id=user_id,
                        organization_id=organization_id,
                        content_type=ContentType.FOLDER,
                        content_id=folder_id,
                        new_access_mode=new_access_mode,
                        new_baseline_role=new_baseline_role,
                    )

                folder = await ops.update(
                    user_id=user_id,
                    organization_id=organization_id,
                    folder_id=folder_id,
                    name=request.name if request.has_field("name") else None,
                    parent_id=parent_id,
                )
                eff_mode, eff_baseline = await _resolve_folder_effective_policy(
                    session,
                    organization_id,
                    folder,
                )
                return UpdateFolderResponse(
                    folder=folder_to_proto(
                        folder,
                        effective_access_mode=eff_mode,
                        effective_baseline_role=eff_baseline,
                    )
                )

        except NotFoundError:
            raise ConnectError(Code.NOT_FOUND, "Folder not found")
        except ValidationError as e:
            raise ConnectError(Code.INVALID_ARGUMENT, str(e))
        except PermissionDeniedError as e:
            raise ConnectError(Code.PERMISSION_DENIED, str(e) or "Access denied")
        except ConnectError:
            raise
        except Exception as e:
            logger.exception(f"Error updating folder: {e}")
            raise ConnectError(Code.INTERNAL, "Internal server error")

    async def delete_folder(
        self,
        request: DeleteFolderRequest,
        ctx: RequestContext,
    ) -> DeleteFolderResponse:
        """Delete a folder."""
        try:
            folder_id = UUID(request.folder_id)
            organization_id = resolve_organization_id(request.organization_id)
        except ValueError:
            raise ConnectError(Code.INVALID_ARGUMENT, "Invalid ID format")

        user_id = current_user_id()

        try:
            async with open_session() as session:
                ops = FolderOperations(session, self.storage, self.search_indexer)
                files_deleted, folders_deleted = await ops.delete(
                    user_id=user_id,
                    organization_id=organization_id,
                    folder_id=folder_id,
                    permanent=request.permanent,
                    recursive=request.recursive,
                )

                return DeleteFolderResponse(
                    success=True,
                    message="Folder deleted successfully",
                    files_deleted=files_deleted,
                    folders_deleted=folders_deleted,
                )

        except NotFoundError:
            raise ConnectError(Code.NOT_FOUND, "Folder not found")
        except PermissionDeniedError:
            raise ConnectError(Code.PERMISSION_DENIED, "Access denied")
        except ConnectError:
            raise
        except Exception as e:
            logger.exception(f"Error deleting folder: {e}")
            raise ConnectError(Code.INTERNAL, "Internal server error")

    async def get_files_tree(
        self,
        request: GetFilesTreeRequest,
        ctx: RequestContext,
    ) -> GetFilesTreeResponse:
        """Get the file/folder tree."""
        try:
            organization_id = resolve_organization_id(request.organization_id)
        except ValueError:
            raise ConnectError(Code.INVALID_ARGUMENT, "Invalid organization_id")

        user_id = current_user_id()

        root_folder_id = None
        if request.has_field("root_folder_id"):
            try:
                root_folder_id = UUID(request.root_folder_id)
            except ValueError:
                raise ConnectError(Code.INVALID_ARGUMENT, "Invalid root_folder_id")

        try:
            async with open_session() as session:
                roots = await FolderTreeReader(session).read(
                    user_id,
                    organization_id,
                    root_folder_id=root_folder_id,
                    personal_only=request.personal_only,
                )
                return GetFilesTreeResponse(nodes=files_tree_to_proto(roots))

        except ConnectError:
            raise
        except Exception as e:
            logger.exception(f"Error getting files tree: {e}")
            raise ConnectError(Code.INTERNAL, "Internal server error")
