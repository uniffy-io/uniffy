from connectrpc.code import Code
from connectrpc.errors import ConnectError
from connectrpc.request import RequestContext
from loguru import logger
from uniffy_proto.users.v1.users_pb import (
    DeleteAvatarRequest,
    DeleteAvatarResponse,
    DeleteMyAccountRequest,
    DeleteMyAccountResponse,
    GetAccountDeletionPreviewRequest,
    GetAccountDeletionPreviewResponse,
    GetMyProfileRequest,
    GetMyProfileResponse,
    UpdateMyProfileRequest,
    UpdateMyProfileResponse,
    UploadAvatarRequest,
    UploadAvatarResponse,
)

from uniffy.core.auth.cookies import clear_browser_credentials
from uniffy.core.auth.principal import current_user_id
from uniffy.core.converters import datetime_to_timestamp
from uniffy.core.errors import NotFoundError, ValidationError
from uniffy.domains.users.converters import deletion_preview_to_proto, user_to_profile
from uniffy.domains.users.deletion.operations import AccountDeletionOperations
from uniffy.domains.users.operations import UserOperations
from uniffy.infrastructure.database import open_session

logger = logger.bind(component="users.handlers")


class UsersHandlers:
    async def get_my_profile(
        self,
        request: GetMyProfileRequest,
        ctx: RequestContext,
    ) -> GetMyProfileResponse:
        user_id = current_user_id()

        try:
            async with open_session() as session:
                ops = UserOperations(session, self.search_indexer)
                user = await ops.get_by_id(user_id)
                return GetMyProfileResponse(user=user_to_profile(user))
        except NotFoundError as e:
            raise ConnectError(Code.NOT_FOUND, str(e))
        except Exception as e:
            logger.exception(f"Error fetching user profile: {e}")
            raise ConnectError(Code.INTERNAL, "Internal server error")

    async def update_my_profile(
        self,
        request: UpdateMyProfileRequest,
        ctx: RequestContext,
    ) -> UpdateMyProfileResponse:
        user_id = current_user_id()

        try:
            async with open_session() as session:
                ops = UserOperations(session, self.search_indexer)
                user = await ops.update_profile(
                    user_id=user_id,
                    accent_color=request.accent_color if request.has_field("accent_color") else None,
                    font_family=request.font_family if request.has_field("font_family") else None,
                    pronouns=request.pronouns if request.has_field("pronouns") else None,
                )
                return UpdateMyProfileResponse(user=user_to_profile(user))
        except NotFoundError as e:
            raise ConnectError(Code.NOT_FOUND, str(e))
        except ValidationError as e:
            raise ConnectError(Code.INVALID_ARGUMENT, str(e))
        except Exception as e:
            logger.exception(f"Error updating profile: {e}")
            raise ConnectError(Code.INTERNAL, "Internal server error")

    async def upload_avatar(
        self,
        request: UploadAvatarRequest,
        ctx: RequestContext,
    ) -> UploadAvatarResponse:
        user_id = current_user_id()

        if not request.image_data:
            raise ConnectError(Code.INVALID_ARGUMENT, "Image data is required")
        if not request.filename:
            raise ConnectError(Code.INVALID_ARGUMENT, "Filename is required")

        try:
            async with open_session() as session:
                ops = UserOperations(session, self.search_indexer)
                user = await ops.upload_avatar(
                    storage=self.storage,
                    user_id=user_id,
                    image_data=request.image_data,
                    filename=request.filename,
                )
                return UploadAvatarResponse(user=user_to_profile(user))
        except ValueError as e:
            raise ConnectError(Code.INVALID_ARGUMENT, str(e))
        except NotFoundError as e:
            raise ConnectError(Code.NOT_FOUND, str(e))
        except Exception as e:
            logger.exception(f"Error uploading avatar: {e}")
            raise ConnectError(Code.INTERNAL, "Internal server error")

    async def delete_avatar(
        self,
        request: DeleteAvatarRequest,
        ctx: RequestContext,
    ) -> DeleteAvatarResponse:
        user_id = current_user_id()

        try:
            async with open_session() as session:
                ops = UserOperations(session, self.search_indexer)
                user = await ops.delete_avatar(self.storage, user_id)
                return DeleteAvatarResponse(user=user_to_profile(user))
        except NotFoundError as e:
            raise ConnectError(Code.NOT_FOUND, str(e))
        except Exception as e:
            logger.exception(f"Error deleting avatar: {e}")
            raise ConnectError(Code.INTERNAL, "Internal server error")

    async def get_account_deletion_preview(
        self,
        request: GetAccountDeletionPreviewRequest,
        ctx: RequestContext,
    ) -> GetAccountDeletionPreviewResponse:
        user_id = current_user_id()
        async with open_session() as session:
            preview = await AccountDeletionOperations(session, self.call_lifecycle).preview(user_id)
        return deletion_preview_to_proto(preview)

    async def delete_my_account(
        self,
        request: DeleteMyAccountRequest,
        ctx: RequestContext,
    ) -> DeleteMyAccountResponse:
        user_id = current_user_id()
        async with open_session() as session:
            deletion = await AccountDeletionOperations(
                session, self.call_lifecycle
            ).request_own_deletion(
                user_id,
                password=request.password,
                second_factor_code=(
                    request.second_factor_code if request.has_field("second_factor_code") else None
                ),
                second_factor_method=(
                    request.second_factor_method
                    if request.has_field("second_factor_method")
                    else None
                ),
                delete_authored_content=request.delete_authored_content,
            )
        clear_browser_credentials(ctx)
        return DeleteMyAccountResponse(scheduled_for=datetime_to_timestamp(deletion.scheduled_for))
