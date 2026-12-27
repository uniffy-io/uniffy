"""Download a file, extract its text, persist to FileMediaInfo, and re-index it."""

from typing import Any, cast
from uuid import UUID

from loguru import logger
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import selectinload

from uniffy.core.auth.permissions.defaults import (
    resolve_content_defaults,
    resolve_effective_policy,
)
from uniffy.core.events.realtime import NotificationPayloadType, publish_notification
from uniffy.core.extraction import UnsupportedFormatError, extract_text
from uniffy.core.models.files.attachment import Attachment
from uniffy.core.models.files.file import ExtractionStatus, File
from uniffy.core.models.files.folder import Folder
from uniffy.core.models.files.media_info import FileMediaInfo
from uniffy.core.search.indexer import SEARCH_INDEXER_CTX_KEY, SearchIndexer, build_content_urn
from uniffy.core.storage import OBJECT_STORAGE_CTX_KEY, ObjectStorage
from uniffy.core.types import ContentType
from uniffy.domains.files.attachments.folders import is_attachment_staging_folder
from uniffy.domains.files.jobs.processing import commit_processing
from uniffy.domains.tags.reader import TagReader
from uniffy.infrastructure.database.session import open_session
from uniffy.vendor.arq import Retry

logger = logger.bind(component="files.jobs.content")

_task = "content_extraction"

_MAX_DOWNLOAD_BYTES = 50 * 1024 * 1024


async def extract_document_content(
    ctx: dict[str, Any],
    file_id: str,
    organization_id: str,
) -> dict[str, Any]:
    """Extract text content from a document file and re-index it for search."""
    log = logger.bind(task=_task, file_id=file_id)
    log.info("Started")

    file_uuid = UUID(file_id)
    storage = cast(ObjectStorage, ctx[OBJECT_STORAGE_CTX_KEY])

    async with open_session() as session:
        file = await session.get(
            File,
            file_uuid,
            options=[selectinload(File.media_info)],
        )
        if not file:
            log.warning("File not found")
            return {"status": "not_found", "file_id": file_id}

        if file.extraction_status in (ExtractionStatus.COMPLETED, ExtractionStatus.SKIPPED):
            return {"status": "skipped", "reason": "terminal_status", "file_id": file_id}

        file.extraction_status = ExtractionStatus.PROCESSING
        await commit_processing(session, file)

        mime_type = file.mime_type or ""

        try:
            data = await storage.download_bytes(file.storage_key)
            log.info("Downloaded file", bytes=len(data))

            if len(data) > _MAX_DOWNLOAD_BYTES:
                data = data[:_MAX_DOWNLOAD_BYTES]

            result = extract_text(data, mime_type)
            log.info(
                "Extracted text",
                chars=len(result.text),
                page_count=result.page_count,
                word_count=result.word_count,
                truncated=result.truncated,
            )

            upsert_values: dict[str, Any] = {
                "file_id": file_uuid,
                "extracted_text": result.text,
                "extraction_error": None,
            }
            update_set: dict[str, Any] = {
                "extracted_text": pg_insert(FileMediaInfo).excluded.extracted_text,
                "extraction_error": pg_insert(FileMediaInfo).excluded.extraction_error,
            }

            if result.page_count is not None:
                upsert_values["page_count"] = result.page_count
                update_set["page_count"] = pg_insert(FileMediaInfo).excluded.page_count

            stmt = pg_insert(FileMediaInfo).values(**upsert_values)
            stmt = stmt.on_conflict_do_update(
                index_elements=["file_id"],
                set_=update_set,
            )
            await session.execute(stmt)

            file.extraction_status = ExtractionStatus.COMPLETED
            await commit_processing(session, file)

            await _reindex_file(
                session,
                file,
                result.text,
                ctx[SEARCH_INDEXER_CTX_KEY],
            )

            try:
                await publish_notification(
                    file.owner_id,
                    {
                        "_type": NotificationPayloadType.FILE_UPDATED,
                        "file_id": str(file.id),
                    },
                    organization_id=file.organization_id,
                )
            except Exception:
                log.opt(exception=True).warning("Failed to publish file update event")

            log.info("Done")
            return {
                "status": "success",
                "chars": len(result.text),
                "page_count": result.page_count,
                "word_count": result.word_count,
            }

        except UnsupportedFormatError:
            log.info("Unsupported format, skipping", mime_type=mime_type)
            file.extraction_status = ExtractionStatus.SKIPPED
            await commit_processing(session, file)
            return {"status": "skipped", "file_id": file_id}

        except Exception as e:
            log.error("Failed", error=str(e))

            job_try = ctx.get("job_try", 1)
            if job_try < 3:
                raise Retry(defer=job_try * 10)

            error_stmt = pg_insert(FileMediaInfo).values(
                file_id=file_uuid,
                extraction_error=str(e)[:2000],
            )
            error_stmt = error_stmt.on_conflict_do_update(
                index_elements=["file_id"],
                set_={"extraction_error": error_stmt.excluded.extraction_error},
            )
            await session.execute(error_stmt)
            file.extraction_status = ExtractionStatus.FAILED
            await commit_processing(session, file)

            return {"status": "failed", "error": str(e)}


async def _is_staged_attachment(session: Any, file: File) -> bool:
    """Unclaimed upload in a staging folder - attached files DO carry a doc."""
    if file.folder_id is None:
        return False
    folder = (
        await session.execute(select(Folder).where(Folder.id == file.folder_id))
    ).scalar_one_or_none()
    if not is_attachment_staging_folder(folder):
        return False
    claimed = (
        await session.execute(select(Attachment.id).where(Attachment.file_id == file.id).limit(1))
    ).first()
    return claimed is None


async def _reindex_file(
    session: Any,
    file: File,
    extracted_text: str,
    search_indexer: SearchIndexer,
) -> None:
    try:
        if await _is_staged_attachment(session, file):
            # Staged/private attachment uploads have no search document;
            # reindexing here would recreate one.
            return

        urn = build_content_urn(ContentType.FILE, file.id)
        parts = [file.filename, file.original_filename]
        if file.description:
            parts.append(file.description)
        if file.mime_type:
            parts.append(file.mime_type)
        if extracted_text:
            parts.append(extracted_text)

        keywords = " ".join(filter(None, parts))

        tag_ops = TagReader(session)
        tags_by_urn = await tag_ops.get_for_urns(
            organization_id=file.organization_id,
            content_urns=[urn],
        )
        tag_slugs = sorted({t.slug for t in tags_by_urn.get(urn, [])}) or None

        # Fall back to an extracted snippet so mention previews show file content.
        description = file.description or (extracted_text[:300].strip() if extracted_text else None)

        default_mode, default_baseline = await resolve_content_defaults(
            session,
            file.organization_id,
            ContentType.FILE,
        )
        effective_mode, effective_baseline = resolve_effective_policy(
            file.access_mode,
            file.baseline_role,
            default_mode,
            default_baseline,
        )

        await search_indexer.index(
            urn=urn,
            organization_id=file.organization_id,
            title=file.filename,
            entity_type=ContentType.FILE.value,
            url_path=f"/files/{file.id}",
            access_mode=effective_mode.value,
            baseline_role=(effective_baseline.value if effective_baseline is not None else None),
            owner_id=file.owner_id,
            keywords=keywords,
            description=description,
            tags=tag_slugs,
        )
    except Exception:
        logger.opt(exception=True).warning(
            "Failed to re-index file after extraction", file_id=str(file.id)
        )
