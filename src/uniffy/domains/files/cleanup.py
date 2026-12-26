"""Organization-scoped cleanup of a departing member's in-flight uploads."""

from datetime import UTC, datetime
from uuid import UUID

from botocore.exceptions import ClientError
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.models.files.multipart_upload import MultipartUpload, UploadStatus
from uniffy.core.storage import ObjectStorage

_BATCH_SIZE = 100


async def stage_member_upload_expiry(
    session: AsyncSession,
    *,
    organization_id: UUID,
    user_id: UUID,
    expired_at: datetime,
) -> int:
    """Expire the member's ACTIVE uploads in the caller's transaction.

    An expired upload takes no further parts and cannot complete. The multipart reaper
    aborts its storage parts and marks it EXPIRED, so the caller needs no storage handle.
    """
    result = await session.execute(
        update(MultipartUpload)
        .where(
            MultipartUpload.organization_id == organization_id,
            MultipartUpload.user_id == user_id,
            MultipartUpload.status == UploadStatus.ACTIVE,
            MultipartUpload.expires_at > expired_at,
        )
        .values(expires_at=expired_at, updated_at=expired_at)
    )
    return result.rowcount


async def abort_stored_upload(storage: ObjectStorage, key: str, upload_id: str) -> None:
    """Storage no longer knowing the upload is the outcome an abort asks for."""
    try:
        await storage.abort_multipart_upload(key, upload_id)
    except ClientError as error:
        if error.response.get("Error", {}).get("Code") != "NoSuchUpload":  # noqa: PLR2004 - S3 error code.
            raise


async def remove_member_uploads(
    session: AsyncSession,
    storage: ObjectStorage,
    *,
    organization_id: UUID,
    user_id: UUID,
) -> int:
    """Abort the person's unfinished uploads and delete every upload row they left.

    Commits per batch. The uploads expire first, so no part can land between an abort and the
    removal of its row, and the multipart reaper finishes the aborts if this run stops halfway.
    """
    await stage_member_upload_expiry(
        session, organization_id=organization_id, user_id=user_id, expired_at=datetime.now(UTC)
    )
    await session.commit()
    removed = 0
    while True:
        uploads = (
            (
                await session.execute(
                    select(MultipartUpload)
                    .where(
                        MultipartUpload.organization_id == organization_id,
                        MultipartUpload.user_id == user_id,
                    )
                    .order_by(MultipartUpload.id)
                    .limit(_BATCH_SIZE)
                    .execution_options(populate_existing=True)
                )
            )
            .scalars()
            .all()
        )
        if not uploads:
            return removed
        for upload in uploads:
            if upload.status == UploadStatus.ACTIVE:
                await abort_stored_upload(storage, upload.storage_key, upload.s3_upload_id)
            await session.delete(upload)
        await session.commit()
        removed += len(uploads)
