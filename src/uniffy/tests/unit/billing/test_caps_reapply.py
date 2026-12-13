"""The caps sweep after new terms walks a plan's organizations in batches, one at a time, and
finishes a version only when every organization came in line.
"""

from collections.abc import Callable, Iterator
from dataclasses import dataclass
from datetime import datetime
from types import SimpleNamespace as NS
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import UUID

import pytest

from uniffy.core.jobs import JobEnqueueOutcome, JobEnqueueResult
from uniffy.core.models.billing import BillingAccount, BillingPlan
from uniffy.core.types import generate_id
from uniffy.domains.billing.jobs import reapply
from uniffy.domains.billing.jobs.contracts import REAPPLY_CAPS, reapply_job_id
from uniffy.domains.billing.terms import build_terms_book
from uniffy.tests.unit.billing.fakes import fake_session, session_opener, terms_version

TERMS_ID = generate_id()


def _rows(count: int) -> list[NS]:
    return [
        NS(organization_id=generate_id(), terms_id=generate_id(), comp_terms_id=None)
        for _ in range(count)
    ]


@dataclass
class Sweep:
    batch: AsyncMock
    book: AsyncMock
    one: AsyncMock
    progress: AsyncMock
    swept: AsyncMock
    beat: AsyncMock

    def cursors(self) -> list[UUID | None]:
        return [call.args[2] for call in self.batch.await_args_list]


@pytest.fixture
def sweep(enable_billing: Callable[..., None]) -> Iterator[Callable[..., Sweep]]:
    enable_billing()
    stack: list[Any] = []

    def build(*batches: list[NS], outcomes: list[bool | None] | None = None) -> Sweep:
        queue = list(batches)

        async def next_batch(
            session: Any, plan: BillingPlan, after: UUID | None, now: datetime
        ) -> list[NS]:
            return queue.pop(0) if queue else []

        walked = sum(len(batch) for batch in batches)
        mocks = Sweep(
            batch=AsyncMock(side_effect=next_batch),
            book=AsyncMock(return_value=build_terms_book(())),
            one=AsyncMock(side_effect=outcomes or [False] * walked),
            progress=AsyncMock(side_effect=lambda *args, advance: advance),
            swept=AsyncMock(return_value=True),
            beat=AsyncMock(),
        )
        for name, mock in (
            ("_batch", mocks.batch),
            ("load_pinned_terms_book", mocks.book),
            ("_reapply_one", mocks.one),
            ("_record_progress", mocks.progress),
            ("_mark_swept", mocks.swept),
            ("_beat", mocks.beat),
        ):
            patcher = patch.object(reapply, name, mock)
            patcher.start()
            stack.append(patcher)
        return mocks

    with (
        patch.object(reapply, "REAPPLY_BATCH", 2),
        patch.object(reapply, "open_session", session_opener(fake_session())),
    ):
        yield build
    for patcher in stack:
        patcher.stop()


class TestSweep:
    async def test_billing_off_walks_nothing(self) -> None:
        batch = AsyncMock()
        with patch.object(reapply, "_batch", batch):
            assert await reapply.reapply_caps({}, "TEAM", str(TERMS_ID)) == {"status": "disabled"}

        batch.assert_not_awaited()

    async def test_full_batches_are_followed_by_the_next_page_and_the_walk_finishes(
        self, sweep: Callable[..., Sweep]
    ) -> None:
        first, last = _rows(2), _rows(1)
        run = sweep(first, last, outcomes=[True, False, False])

        answer = await reapply.reapply_caps({}, "TEAM", str(TERMS_ID))

        assert answer == {"status": "done", "walked": 3, "rewritten": 1, "failed": 0}
        assert run.cursors() == [None, first[-1].organization_id]
        assert [call.args[0] for call in run.one.await_args_list] == [
            row.organization_id for row in [*first, *last]
        ]
        run.progress.assert_awaited_once_with(
            TERMS_ID, None, first[-1].organization_id, advance=True
        )
        run.swept.assert_awaited_once_with(TERMS_ID, first[-1].organization_id)

    async def test_one_terms_query_serves_each_batch(self, sweep: Callable[..., Sweep]) -> None:
        first = _rows(2)
        run = sweep(first, [])

        await reapply.reapply_caps({}, "TEAM", str(TERMS_ID))

        assert run.book.await_count == 2
        assert run.book.await_args_list[0].args[1] == {row.terms_id for row in first}
        book = run.book.return_value
        assert all(call.args[1] is book for call in run.one.await_args_list)

    async def test_a_failed_organization_leaves_the_version_unswept(
        self, sweep: Callable[..., Sweep]
    ) -> None:
        first, last = _rows(2), _rows(2)
        run = sweep(first, last, [], outcomes=[False, None, True, False])

        answer = await reapply.reapply_caps({}, "BUSINESS", str(TERMS_ID))

        assert answer == {"status": "incomplete", "walked": 4, "rewritten": 1, "failed": 1}
        run.swept.assert_not_awaited()
        # The stored cursor stays before the failure; the rest of the walk only beats.
        assert [call.kwargs["advance"] for call in run.progress.await_args_list] == [False, False]
        run.beat.assert_awaited()

    async def test_a_cursor_another_run_moved_keeps_the_version_unswept(
        self, sweep: Callable[..., Sweep]
    ) -> None:
        run = sweep(_rows(2), [])
        run.progress.side_effect = None
        run.progress.return_value = False

        answer = await reapply.reapply_caps({}, "TEAM", str(TERMS_ID))

        assert answer["status"] == "incomplete"
        run.swept.assert_not_awaited()

    async def test_a_long_walk_hands_the_rest_to_a_fresh_job(
        self, sweep: Callable[..., Sweep]
    ) -> None:
        first = _rows(2)
        run = sweep(first, _rows(1))
        enqueue = AsyncMock(
            return_value=JobEnqueueResult(job=MagicMock(), outcome=JobEnqueueOutcome.ENQUEUED)
        )
        with (
            patch.object(reapply, "REAPPLY_RUN_SECONDS", -1),
            patch.object(reapply, "enqueue_job_reconnecting", enqueue),
        ):
            answer = await reapply.reapply_caps({}, "FREE", str(TERMS_ID))

        assert answer["status"] == "continued"
        run.swept.assert_not_awaited()
        reached = first[-1].organization_id
        run.progress.assert_awaited_once_with(TERMS_ID, None, reached, advance=True)
        assert enqueue.await_args.args == (REAPPLY_CAPS,)
        assert enqueue.await_args.kwargs == {
            "_job_id": reapply_job_id(TERMS_ID, reached),
            "plan": "FREE",
            "terms_id": str(TERMS_ID),
            "after": str(reached),
        }

    async def test_a_continuation_resumes_from_where_the_last_run_stopped(
        self, sweep: Callable[..., Sweep]
    ) -> None:
        after = generate_id()
        run = sweep(_rows(1))

        await reapply.reapply_caps({}, "TEAM", str(TERMS_ID), str(after))

        assert run.cursors() == [after]
        run.swept.assert_awaited_once_with(TERMS_ID, after)

    async def test_a_continuation_that_cannot_be_queued_leaves_the_version_unswept(
        self, sweep: Callable[..., Sweep]
    ) -> None:
        run = sweep(_rows(2))
        with (
            patch.object(reapply, "REAPPLY_RUN_SECONDS", -1),
            patch.object(
                reapply, "enqueue_job_reconnecting", AsyncMock(side_effect=OSError("down"))
            ),
        ):
            answer = await reapply.reapply_caps({}, "TEAM", str(TERMS_ID))

        assert answer["status"] == "interrupted"
        run.swept.assert_not_awaited()


class TestOneOrganization:
    @pytest.fixture
    def session(self) -> MagicMock:
        return fake_session()

    async def test_drifted_caps_are_rewritten_and_pins_filled(
        self, enable_billing: Callable[..., None], session: MagicMock
    ) -> None:
        enable_billing()
        account = BillingAccount(organization_id=generate_id(), applied_max_members=5)
        book = build_terms_book(())
        stage = AsyncMock()
        with (
            patch.object(reapply, "open_session", session_opener(session)),
            patch.object(reapply, "lock_billing_account", AsyncMock(return_value=account)),
            patch.object(reapply, "load_account_terms", AsyncMock()) as load,
            patch.object(reapply, "fill_missing_pins", MagicMock(return_value=True)) as fill,
            patch.object(reapply, "resolve_entitlement", MagicMock()),
            patch.object(reapply, "caps_in_line", AsyncMock(return_value=False)),
            patch.object(reapply, "stage_billing_caps", stage),
        ):
            assert await reapply._reapply_one(account.organization_id, book) is True

        load.assert_not_awaited()
        assert fill.call_args.args == (book, account)
        stage.assert_awaited_once()
        session.commit.assert_awaited_once()

    async def test_pins_the_batch_book_does_not_hold_are_read_again(
        self, enable_billing: Callable[..., None], session: MagicMock
    ) -> None:
        enable_billing()
        moved = terms_version(BillingPlan.TEAM, 3)
        account = BillingAccount(
            organization_id=generate_id(), applied_max_members=5, terms_id=moved.id
        )
        fresh = build_terms_book([moved])
        with (
            patch.object(reapply, "open_session", session_opener(session)),
            patch.object(reapply, "lock_billing_account", AsyncMock(return_value=account)),
            patch.object(reapply, "load_account_terms", AsyncMock(return_value=fresh)) as load,
            patch.object(reapply, "fill_missing_pins", MagicMock(return_value=False)) as fill,
            patch.object(reapply, "resolve_entitlement", MagicMock()),
            patch.object(reapply, "caps_in_line", AsyncMock(return_value=True)),
        ):
            await reapply._reapply_one(account.organization_id, build_terms_book(()))

        load.assert_awaited_once()
        assert fill.call_args.args[0] is fresh

    async def test_caps_in_line_are_left_alone(
        self, enable_billing: Callable[..., None], session: MagicMock
    ) -> None:
        enable_billing()
        stage = AsyncMock()
        with (
            patch.object(reapply, "open_session", session_opener(session)),
            patch.object(reapply, "lock_billing_account", AsyncMock(return_value=MagicMock())),
            patch.object(reapply, "fill_missing_pins", MagicMock(return_value=False)),
            patch.object(reapply, "resolve_entitlement", MagicMock()),
            patch.object(reapply, "caps_in_line", AsyncMock(return_value=True)),
            patch.object(reapply, "stage_billing_caps", stage),
        ):
            assert await reapply._reapply_one(generate_id()) is False

        stage.assert_not_awaited()

    async def test_one_failure_is_reported_without_raising(
        self, enable_billing: Callable[..., None], session: MagicMock
    ) -> None:
        enable_billing()
        with (
            patch.object(reapply, "open_session", session_opener(session)),
            patch.object(
                reapply, "lock_billing_account", AsyncMock(side_effect=RuntimeError("deadlock"))
            ),
        ):
            assert await reapply._reapply_one(generate_id()) is None

        session.commit.assert_not_awaited()

    async def test_caps_billing_never_wrote_are_left_to_the_backfill(
        self, enable_billing: Callable[..., None], session: MagicMock
    ) -> None:
        enable_billing()
        account = BillingAccount(organization_id=generate_id())
        stage = AsyncMock()
        with (
            patch.object(reapply, "open_session", session_opener(session)),
            patch.object(reapply, "lock_billing_account", AsyncMock(return_value=account)),
            patch.object(reapply, "caps_in_line", AsyncMock(return_value=False)),
            patch.object(reapply, "stage_billing_caps", stage),
        ):
            assert await reapply._reapply_one(account.organization_id) is False

        stage.assert_not_awaited()
        session.commit.assert_not_awaited()
        assert account.terms_id is None
