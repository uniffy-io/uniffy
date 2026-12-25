"""Due accounts erase side by side, never two that share an organization."""

import asyncio
from collections.abc import Iterable
from uuid import UUID, uuid4

import pytest

from uniffy.domains.users.jobs import jobs

pytestmark = pytest.mark.asyncio


class _Due:
    """The due queue as the job sees it: every id not attempted yet, in a fixed order."""

    def __init__(self, organizations: dict[UUID, set[UUID]]) -> None:
        self.organizations = organizations
        self.erased: set[UUID] = set()

    async def batch(self, attempted: set[UUID], *, only_started: bool) -> list[UUID]:
        return [i for i in self.organizations if i not in attempted and i not in self.erased]

    async def organizations_of(self, deletion_id: UUID) -> set[UUID]:
        return self.organizations[deletion_id]


def _install(monkeypatch, due: _Due, erase) -> None:
    monkeypatch.setattr(jobs, "_due_batch", due.batch)
    monkeypatch.setattr(jobs, "_organizations_of", due.organizations_of)
    monkeypatch.setattr(jobs, "_erase_one", erase)


def _ids(count: int) -> list[UUID]:
    return [uuid4() for _ in range(count)]


def _overlapping(running: Iterable[UUID], due: _Due) -> bool:
    seen: set[UUID] = set()
    for deletion_id in running:
        if due.organizations[deletion_id] & seen:
            return True
        seen |= due.organizations[deletion_id]
    return False


async def test_accounts_in_different_organizations_erase_at_once(monkeypatch) -> None:
    deletions = _ids(3)
    due = _Due({deletion_id: {uuid4()} for deletion_id in deletions})
    running: set[UUID] = set()
    peak = 0
    gate = asyncio.Event()

    async def erase(ctx, deletion_id):
        nonlocal peak
        running.add(deletion_id)
        peak = max(peak, len(running))
        if len(running) == len(deletions):
            gate.set()
        await asyncio.wait_for(gate.wait(), timeout=1)
        running.discard(deletion_id)
        due.erased.add(deletion_id)
        return True

    _install(monkeypatch, due, erase)

    erased, failed = await jobs._ErasureLanes({}, deadline=float("inf")).run()

    assert (erased, failed, peak) == (3, 0, 3)


async def test_two_accounts_of_one_organization_never_erase_together(monkeypatch) -> None:
    shared = uuid4()
    first, second, elsewhere = _ids(3)
    due = _Due({first: {shared}, second: {shared, uuid4()}, elsewhere: {uuid4()}})
    running: list[UUID] = []
    overlaps = []

    async def erase(ctx, deletion_id):
        running.append(deletion_id)
        overlaps.append(_overlapping(running, due))
        await asyncio.sleep(0.01)
        running.remove(deletion_id)
        due.erased.add(deletion_id)
        return True

    _install(monkeypatch, due, erase)

    erased, failed = await jobs._ErasureLanes({}, deadline=float("inf")).run()

    assert (erased, failed) == (3, 0)
    assert not any(overlaps)


async def test_a_failed_erasure_is_counted_and_the_rest_go_on(monkeypatch) -> None:
    broken, fine = _ids(2)
    due = _Due({broken: {uuid4()}, fine: {uuid4()}})

    async def erase(ctx, deletion_id):
        if deletion_id == broken:
            raise RuntimeError("storage is down")
        due.erased.add(deletion_id)
        return True

    _install(monkeypatch, due, erase)

    assert await jobs._ErasureLanes({}, deadline=float("inf")).run() == (1, 1)


async def test_nothing_new_starts_past_the_deadline(monkeypatch) -> None:
    due = _Due({deletion_id: {uuid4()} for deletion_id in _ids(2)})
    started: list[UUID] = []

    async def erase(ctx, deletion_id):
        started.append(deletion_id)
        return True

    _install(monkeypatch, due, erase)

    assert await jobs._ErasureLanes({}, deadline=0.0).run() == (0, 0)
    assert started == []


async def test_cancelling_the_run_cancels_every_erasure_in_flight(monkeypatch) -> None:
    due = _Due({deletion_id: {uuid4()} for deletion_id in _ids(2)})
    cancelled: list[UUID] = []
    started = asyncio.Event()

    async def erase(ctx, deletion_id):
        started.set()
        try:
            await asyncio.sleep(60)
        except asyncio.CancelledError:
            cancelled.append(deletion_id)
            raise
        return True

    _install(monkeypatch, due, erase)
    run = asyncio.create_task(jobs._ErasureLanes({}, deadline=float("inf")).run())
    await asyncio.wait_for(started.wait(), timeout=1)
    await asyncio.sleep(0)

    run.cancel()
    with pytest.raises(asyncio.CancelledError):
        await run

    assert len(cancelled) == 2
