"""Saves every buffered realtime edit to PostgreSQL, before Valkey is wiped or replaced."""

import contextlib
import sys
from typing import TextIO

from uniffy.core.jobs import QueueName
from uniffy.core.realtime.buffer import UpdateBuffer
from uniffy.core.realtime.checkpoint import checkpoint_all_pending
from uniffy.core.realtime.preflight import ensure_buffer_ready
from uniffy.core.search import SearchIndexer, WorkspaceSearch
from uniffy.domains.notes.adapter import register_note_realtime_adapter
from uniffy.domains.projects.realtime import register_task_realtime_adapter
from uniffy.domains.scheduling.calendar.realtime import register_event_realtime_adapter
from uniffy.infrastructure.database import close_db, init_db
from uniffy.infrastructure.search import MeiliSearchEngine
from uniffy.infrastructure.valkey.binary import close_binary_client
from uniffy.infrastructure.valkey.pubsub import close_pubsub, init_pubsub
from uniffy.infrastructure.valkey.queue import close_queue, init_queue


def install_realtime_adapters() -> None:
    """Locking a live document reads its domain policy, so every content adapter is registered."""
    # Checkpoints render nothing; projection jobs on the workers do, with their own indexer.
    search_indexer = SearchIndexer(WorkspaceSearch(MeiliSearchEngine()))
    register_note_realtime_adapter(search_indexer)
    register_task_realtime_adapter(search_indexer)
    register_event_realtime_adapter(search_indexer)


async def checkpoint_now(buffer: UpdateBuffer, out: TextIO) -> int:
    """Checkpoint every buffered stream; non-zero while Valkey still holds edits PostgreSQL lacks."""
    install_realtime_adapters()
    report = await checkpoint_all_pending(buffer)
    # Every other stream belonged to a replaced or deleted document and its keys are gone.
    retired = report.streams - report.checkpointed - len(report.unreadable)
    print(f"Buffered streams: {report.streams}", file=out)
    print(f"Checkpointed documents: {report.checkpointed} ({report.records} edits)", file=out)
    print(f"Retired streams of replaced or deleted documents: {retired}", file=out)
    print(f"Unreadable streams left in Valkey: {len(report.unreadable)}", file=out)
    for stream in report.unreadable:
        left = "unknown" if stream.records is None else stream.records
        print(f"  {stream.member} reason={stream.reason} records_left={left}", file=out)
    return 1 if report.unreadable else 0


async def run_checkpoint() -> int:
    async with contextlib.AsyncExitStack() as resources:
        await init_db(application_name="uniffy-realtime-checkpoint")
        resources.push_async_callback(close_db)
        await ensure_buffer_ready()
        resources.push_async_callback(close_binary_client)
        # Replicas learn the new watermark and projection follows, as after a worker checkpoint.
        await init_pubsub()
        resources.push_async_callback(close_pubsub)
        await init_queue(QueueName.CORE)
        resources.push_async_callback(close_queue, QueueName.CORE)
        return await checkpoint_now(UpdateBuffer(), sys.stdout)
