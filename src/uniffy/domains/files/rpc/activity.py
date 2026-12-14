"""Files RPC handlers for dashboard activity."""

from connectrpc.code import Code
from connectrpc.errors import ConnectError
from connectrpc.request import RequestContext
from loguru import logger
from uniffy_proto.files.v1.files_pb import GetFileActivityRequest, GetFileActivityResponse

from uniffy.core.auth.principal import current_user_id, resolve_organization_id
from uniffy.core.converters import timestamp_to_datetime
from uniffy.core.errors import ValidationError
from uniffy.domains.files.operations import FileOperations
from uniffy.infrastructure.database import open_session

logger = logger.bind(component="files.rpc.activity")


class ActivityHandlers:
    async def get_file_activity(
        self,
        request: GetFileActivityRequest,
        ctx: RequestContext,
    ) -> GetFileActivityResponse:
        try:
            organization_id = resolve_organization_id(request.organization_id)
        except ValueError:
            raise ConnectError(Code.INVALID_ARGUMENT, "Invalid organization_id")
        try:
            day_starts = [timestamp_to_datetime(start) for start in request.day_starts]
        except ValueError, OverflowError, OSError:
            raise ConnectError(Code.INVALID_ARGUMENT, "Invalid day_starts") from None

        user_id = current_user_id()
        try:
            async with open_session() as session:
                ops = FileOperations(session, self.storage, self.search_indexer)
                counts = await ops.count_updates_by_day(user_id, organization_id, day_starts)
        except ValidationError as e:
            raise ConnectError(Code.INVALID_ARGUMENT, str(e))
        except Exception:
            logger.exception("Error counting file activity")
            raise ConnectError(Code.INTERNAL, "Internal server error")
        return GetFileActivityResponse(counts=counts)
