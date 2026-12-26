"""Propagate current labels to stored mentions and live realtime documents."""

from dataclasses import dataclass, field
from datetime import UTC, datetime
from enum import Enum, auto
from uuid import UUID

from loguru import logger
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.content.references import replace_mention_label, replace_mention_label_in_canvas
from uniffy.core.json_codec import dumps_str
from uniffy.core.models.calendar.event import CalendarEvent
from uniffy.core.models.notes.note import Note
from uniffy.core.models.projects.task import Task
from uniffy.core.models.realtime.yjs_snapshot import RealtimeYjsSnapshot
from uniffy.core.realtime.buffer import BufferUnavailable, RecoveryRequired, UpdateBuffer
from uniffy.core.realtime.checkpoint import Enqueue, enqueue_core
from uniffy.core.realtime.live import AfterCommit, LiveStateUnavailable, LiveStateUnreadable
from uniffy.core.realtime.publisher import publish_content_replace
from uniffy.core.realtime.rename import (
    checkpoint_holds_label,
    rename_batches,
    stage_checkpoint_rename,
    stage_mention_rename,
)
from uniffy.core.realtime.state import DocKey
from uniffy.core.realtime.storage import lock_documents
from uniffy.core.types import ContentType, NodeType, generate_id
from uniffy.domains.search.jobs.contracts import REINDEX_RENAMED_CONTENT
from uniffy.domains.search.metrics import MENTION_RENAME_SKIPPED_TOTAL, RenameSkip
from uniffy.infrastructure.database.session import allow_long_statements

logger = logger.bind(component="domains.search.rename")


class _Renamed(Enum):
    LIVE = auto()
    TRASHED = auto()


@dataclass(frozen=True, slots=True)
class RenameOutcome:
    renamed: int
    # Documents whose live edits could not be verified keep the old label until a later run.
    skipped: int
    # Documents whose live edits can never be read. Their stored text was renamed without them.
    unreadable: int
    # Without the buffer scan, documents whose only mention sits in unprojected edits were never
    # candidates, so nothing proves they were renamed.
    buffer_scanned: bool

    @property
    def complete(self) -> bool:
        return self.skipped == 0 and self.buffer_scanned


@dataclass(frozen=True, slots=True)
class _Rename:
    organization_id: UUID
    target_urn: str
    new_label: str
    buffer: UpdateBuffer
    enqueue: Enqueue
    everywhere: bool


@dataclass(frozen=True, slots=True)
class _BatchResult:
    changed: dict[DocKey, _Renamed] = field(default_factory=dict)
    settles: list[AfterCommit] = field(default_factory=list)
    skipped: list[DocKey] = field(default_factory=list)
    unreadable: list[DocKey] = field(default_factory=list)


_MODELS = {
    ContentType.NOTE: (Note, "content", "note_ids"),
    ContentType.CALENDAR_EVENT: (CalendarEvent, "description", "event_ids"),
    ContentType.TASK: (Task, "description", "task_ids"),
}


async def _candidates(
    session: AsyncSession,
    organization_id: UUID,
    target_urn: str,
    buffered: set[DocKey],
    *,
    everywhere: bool,
) -> list[DocKey]:
    candidates: list[DocKey] = []
    if everywhere:
        # Nothing indexes the text itself; the worker's budget bounds reading it whole.
        await allow_long_statements(session)
    for kind, (model, column, _) in _MODELS.items():
        # Accepted edits reach outgoing references only when they project, so unprojected
        # snapshots and buffered tails can mention the target before the column does.
        unprojected = select(RealtimeYjsSnapshot.content_id).where(
            RealtimeYjsSnapshot.content_type == kind,
            RealtimeYjsSnapshot.organization_id == organization_id,
            RealtimeYjsSnapshot.revision > RealtimeYjsSnapshot.rendered_revision,
        )
        pending = [content_id for content_type, content_id in buffered if content_type == kind]
        mentioning = [
            model.outgoing_references.contains([target_urn]),
            model.id.in_(unprojected),
            model.id.in_(pending),
        ]
        if everywhere:
            # Copies of recurring tasks and events carry the text without its references.
            mentioning.append(getattr(model, column).contains(target_urn, autoescape=True))
        query = select(model.id).where(model.organization_id == organization_id, or_(*mentioning))
        if not everywhere:
            query = query.where(model.is_deleted.is_(False))
        ids = (await session.execute(query)).scalars()
        candidates.extend((kind, content_id) for content_id in ids)
    return candidates


async def _load(
    session: AsyncSession, key: DocKey, rename: _Rename
) -> Note | CalendarEvent | Task | None:
    model, _, _ = _MODELS[key[0]]
    row = (
        await session.execute(
            select(model)
            .where(model.id == key[1], model.organization_id == rename.organization_id)
            .execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()
    return None if row is None or (row.is_deleted and not rename.everywhere) else row


async def _stage_document(
    session: AsyncSession, key: DocKey, rename: _Rename
) -> tuple[_Renamed | None, AfterCommit | None]:
    """How the document changed, and the cleanup its live checkpoint needs after commit."""
    row = await _load(session, key, rename)
    if row is None:
        return None, None
    settle = await stage_mention_rename(
        rename.buffer,
        session,
        key,
        rename.organization_id,
        rename.target_urn,
        rename.new_label,
        enqueue=rename.enqueue,
    )
    if not _rename_columns(row, key, rename) and settle is None:
        return None, None
    return _mark_changed(row), settle


async def _stage_unreadable(session: AsyncSession, key: DocKey, rename: _Rename) -> _Renamed | None:
    """The tail can never be read, so nothing will project it over the renamed column."""
    row = await _load(session, key, rename)
    if row is None:
        return None
    await stage_checkpoint_rename(
        session, key, rename.organization_id, rename.target_urn, rename.new_label
    )
    return _mark_changed(row) if _rename_columns(row, key, rename) else None


def _rename_columns(row: Note | CalendarEvent | Task, key: DocKey, rename: _Rename) -> bool:
    if isinstance(row, Note) and row.node_type == NodeType.CANVAS:
        canvas, changed = replace_mention_label_in_canvas(
            row.canvas_content or {}, rename.target_urn, rename.new_label
        )
        if changed:
            row.canvas_content = canvas
        return changed
    _, column, _ = _MODELS[key[0]]
    source = getattr(row, column) or ""
    renamed = replace_mention_label(source, rename.target_urn, rename.new_label)
    if renamed == source:
        return False
    setattr(row, column, renamed)
    return True


def _mark_changed(row: Note | CalendarEvent | Task) -> _Renamed:
    row.updated_at = datetime.now(UTC)
    if isinstance(row, (Note, Task)):
        row.version += 1
    return _Renamed.TRASHED if row.is_deleted else _Renamed.LIVE


async def _may_name_target(
    session: AsyncSession, key: DocKey, rename: _Rename, buffered: set[DocKey] | None
) -> bool:
    """Whether a document that could not be verified may hold the old label anywhere. With
    nothing waiting in the buffer, its stored text and its checkpoint are all there is.
    """
    if buffered is None or key in buffered:
        return True
    model, column, _ = _MODELS[key[0]]
    stored = await session.scalar(
        select(model.id).where(
            model.id == key[1],
            or_(
                model.outgoing_references.contains([rename.target_urn]),
                getattr(model, column).contains(rename.target_urn, autoescape=True),
            ),
        )
    )
    return stored is not None or await checkpoint_holds_label(
        session, key, rename.target_urn, rename.new_label
    )


async def _stage_batch(
    session: AsyncSession, batch: list[DocKey], rename: _Rename, buffered: set[DocKey] | None
) -> _BatchResult:
    await lock_documents(session, batch)
    result = _BatchResult()
    for key in batch:
        try:
            # An unverifiable document keeps its old label in the column too; projecting its
            # tail later would bring the old label back anyway.
            async with session.begin_nested():
                renamed, settle = await _stage_document(session, key, rename)
        except LiveStateUnreadable:
            async with session.begin_nested():
                renamed, settle = await _stage_unreadable(session, key, rename), None
            result.unreadable.append(key)
        except LiveStateUnavailable:
            if await _may_name_target(session, key, rename, buffered):
                result.skipped.append(key)
            continue
        if settle is not None:
            result.settles.append(settle)
        if renamed is not None:
            result.changed[key] = renamed
    return result


async def _reindex(organization_id: UUID, changed: list[DocKey], enqueue: Enqueue) -> None:
    ids: dict[str, list[str]] = {name: [] for _, _, name in _MODELS.values()}
    for kind, content_id in changed:
        ids[_MODELS[kind][2]].append(str(content_id))
    payload = dumps_str({"organization_id": str(organization_id), **ids})
    try:
        await enqueue(REINDEX_RENAMED_CONTENT, generate_id().hex, (payload,))
    except Exception:
        logger.opt(exception=True).warning(
            "Renamed content not reindexed", organization_id=str(organization_id)
        )


async def _buffered(buffer: UpdateBuffer, organization_id: UUID) -> set[DocKey] | None:
    """None when the scan failed."""
    try:
        return await buffer.pending_documents(organization_id)
    except BufferUnavailable, RecoveryRequired:
        # Documents with an epoch then fail one by one; the rest still take the label.
        MENTION_RENAME_SKIPPED_TOTAL.labels(reason=RenameSkip.BUFFER_SCAN).inc()
        logger.opt(exception=True).warning(
            "Rename runs without buffered candidates", organization_id=str(organization_id)
        )
        return None


async def propagate_rename(
    session: AsyncSession,
    organization_id: UUID,
    target_urn: str,
    new_label: str,
    *,
    buffer: UpdateBuffer,
    enqueue: Enqueue = enqueue_core,
    everywhere: bool = False,
) -> RenameOutcome:
    """Rename ``target_urn`` labels in domain columns and live documents, one batch per commit.

    Live documents take the label together with their buffered tail. A document whose live state
    cannot be verified for now keeps its old label and is counted; every other document is
    renamed. One whose live edits can never be read is renamed without them and counted too.
    An ordinary rename accepts that best effort; a caller that must not leave the old label
    behind checks ``complete`` and runs again. It also asks for ``everywhere``: otherwise trashed
    documents, and text whose references were never extracted, keep the old label.
    """
    buffered = await _buffered(buffer, organization_id)
    batches = rename_batches(
        await _candidates(
            session, organization_id, target_urn, buffered or set(), everywhere=everywhere
        )
    )
    # Each batch locks and commits in a transaction of its own.
    await session.commit()
    rename = _Rename(organization_id, target_urn, new_label, buffer, enqueue, everywhere)
    renamed = skipped = unreadable = 0
    for batch in batches:
        # The savepoint keeps a failed batch out of the caller's later commits and leaves the
        # caller's loaded rows unexpired.
        async with session.begin_nested():
            result = await _stage_batch(session, batch, rename, buffered)
        await session.commit()
        skipped += len(result.skipped)
        unreadable += len(result.unreadable)
        _report(
            organization_id,
            result.skipped,
            "Rename left documents with unverifiable live edits unrenamed",
        )
        _report(
            organization_id,
            result.unreadable,
            "Rename left out live edits that can never be read",
        )
        for settle in result.settles:
            await settle()
        # Nobody has a trashed document open, and search dropped it when it was trashed.
        live = [key for key, state in result.changed.items() if state is _Renamed.LIVE]
        for kind, content_id in live:
            await publish_content_replace(kind, content_id)
        if live:
            await _reindex(organization_id, live, enqueue)
        renamed += len(result.changed)
    return RenameOutcome(
        renamed=renamed,
        skipped=skipped,
        unreadable=unreadable,
        buffer_scanned=buffered is not None,
    )


def _report(organization_id: UUID, documents: list[DocKey], outcome: str) -> None:
    if not documents:
        return
    MENTION_RENAME_SKIPPED_TOTAL.labels(reason=RenameSkip.DOCUMENT).inc(len(documents))
    logger.warning(
        "{}",
        outcome,
        organization_id=str(organization_id),
        documents=[f"{kind.value}:{content_id}" for kind, content_id in documents],
    )
