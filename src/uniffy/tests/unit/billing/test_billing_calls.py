"""The API waits on billing jobs with a bound; each answer becomes a result or a typed refusal."""

from datetime import UTC, datetime
from unittest.mock import AsyncMock, patch

import pytest

from uniffy.core.errors import UnavailableError
from uniffy.core.models.billing import BillingPlan
from uniffy.domains.billing.calls import (
    InvoiceStatus,
    PaymentHold,
    call_billing_job,
    read_invoices,
    read_payment_hold,
    read_preview,
    read_url,
)
from uniffy.domains.billing.errors import (
    BillingProviderUnavailableError,
    BillingSeatsBelowMembersError,
)
from uniffy.domains.billing.jobs.contracts import (
    BILLING_CALL_JOB_TIMEOUT_SECONDS,
    BILLING_CALL_WAIT_SECONDS,
    LIST_INVOICES,
    PREVIEW_CHANGE,
    UPDATE_SUBSCRIPTION,
)
from uniffy.domains.billing.pending import PaymentIssue

_MODULE = "uniffy.domains.billing.calls"
REF = PREVIEW_CHANGE
ARGS = {"organization_id": "org", "plan": "TEAM", "seats": 3}
LEAKED_KEY = "sk_test_secret_leaked"
HOSTED_URL = "https://invoice.stripe.com/i/abc"


class TestCallBillingJob:
    async def test_waits_bounded_and_forwards_keyword_arguments(self) -> None:
        run = AsyncMock(return_value={"amount_due_now": 0})
        with patch(f"{_MODULE}.run_job_and_wait", run):
            assert await call_billing_job(REF, ARGS) == {"amount_due_now": 0}

        run.assert_awaited_once()
        assert run.await_args.args == (REF,)
        kwargs = run.await_args.kwargs
        assert kwargs["timeout"] == BILLING_CALL_WAIT_SECONDS
        # A job that starts late could outlive the wait and apply a change reported as failed.
        assert kwargs["_expires"] + BILLING_CALL_JOB_TIMEOUT_SECONDS <= BILLING_CALL_WAIT_SECONDS
        assert {key: kwargs[key] for key in ARGS} == ARGS

    @pytest.mark.parametrize(
        "failure",
        [UnavailableError("queue down"), TimeoutError(), RuntimeError(LEAKED_KEY)],
    )
    async def test_no_answer_reads_as_provider_unavailable(self, failure: Exception) -> None:
        with (
            patch(f"{_MODULE}.run_job_and_wait", AsyncMock(side_effect=failure)),
            pytest.raises(BillingProviderUnavailableError) as raised,
        ):
            await call_billing_job(REF, ARGS)

        assert LEAKED_KEY not in str(raised.value)
        assert raised.value.__cause__ is None

    async def test_a_job_refusal_becomes_its_typed_error(self) -> None:
        answer = {"error": "billing_seats_below_members"}
        with (
            patch(f"{_MODULE}.run_job_and_wait", AsyncMock(return_value=answer)),
            pytest.raises(BillingSeatsBelowMembersError),
        ):
            await call_billing_job(REF, ARGS)

    @pytest.mark.parametrize("answer", [None, "ok", ["url"]])
    async def test_an_answer_of_the_wrong_shape_is_unavailable(self, answer: object) -> None:
        with (
            patch(f"{_MODULE}.run_job_and_wait", AsyncMock(return_value=answer)),
            pytest.raises(BillingProviderUnavailableError),
        ):
            await call_billing_job(REF, ARGS)


class TestReaders:
    def test_an_applied_change_holds_nothing(self) -> None:
        assert read_payment_hold(UPDATE_SUBSCRIPTION, {"applied": True}) is None

    def test_a_waiting_change_says_where_and_why(self) -> None:
        hold = read_payment_hold(
            UPDATE_SUBSCRIPTION,
            {
                "applied": False,
                "payment_pending": True,
                "payment_url": HOSTED_URL,
                "payment_issue": "declined",
            },
        )

        assert hold == PaymentHold(issue=PaymentIssue.DECLINED, url=HOSTED_URL)

    def test_an_unknown_issue_or_unsafe_link_is_left_out(self) -> None:
        hold = read_payment_hold(
            UPDATE_SUBSCRIPTION,
            {
                "applied": False,
                "payment_pending": True,
                "payment_url": "javascript:x",
                "payment_issue": "something_new",
            },
        )

        assert hold == PaymentHold(issue=None, url=None)

    def test_a_hold_without_the_applied_flag_is_malformed(self) -> None:
        with pytest.raises(BillingProviderUnavailableError):
            read_payment_hold(UPDATE_SUBSCRIPTION, {"payment_pending": True})

    @pytest.mark.parametrize("url", [None, 7, "http://checkout.stripe.com", "javascript:x"])
    def test_only_an_https_url_is_handed_to_the_browser(self, url: object) -> None:
        with pytest.raises(BillingProviderUnavailableError):
            read_url(REF, {"url": url})

    def test_preview_keeps_minor_units_the_direction_and_the_renewal_time(self) -> None:
        preview = read_preview(
            PREVIEW_CHANGE,
            {
                "increase": True,
                "charged_now": 1234,
                "next_invoice_credit": 0,
                "currency": "eur",
                "next_amount": 3500,
                "next_at": 1767225600,
            },
            BillingPlan.TEAM,
            5,
        )

        assert (preview.increase, preview.charged_now, preview.next_invoice_credit) == (
            True,
            1234,
            0,
        )
        assert (preview.next_amount, preview.currency) == (3500, "eur")
        assert preview.next_at == datetime(2026, 1, 1, tzinfo=UTC)

    @pytest.mark.parametrize(
        "broken",
        [{"charged_now": 12.5}, {"next_invoice_credit": None}, {"increase": 1}],
        ids=["fractional", "missing_credit", "direction_not_a_bool"],
    )
    def test_preview_refuses_a_malformed_answer(self, broken: dict[str, object]) -> None:
        answer = {
            "increase": False,
            "charged_now": 0,
            "next_invoice_credit": 700,
            "currency": "eur",
            "next_amount": 0,
            "next_at": None,
        }
        with pytest.raises(BillingProviderUnavailableError):
            read_preview(PREVIEW_CHANGE, {**answer, **broken}, BillingPlan.TEAM, 5)

    def test_invoices_skip_malformed_rows_and_unsafe_links(self) -> None:
        good = {
            "id": "in_1",
            "number": None,
            "status": "paid",
            "amount_due": 700,
            "currency": "eur",
            "created": 1767225600,
            "hosted_invoice_url": HOSTED_URL,
            "invoice_pdf": "http://insecure.example/pdf",
        }
        odd_status = {**good, "id": "in_2", "status": "mystery"}

        invoices = read_invoices(LIST_INVOICES, {"invoices": [good, {"id": "in_bad"}, odd_status]})

        assert [invoice.id for invoice in invoices] == ["in_1", "in_2"]
        first = invoices[0]
        assert first.status is InvoiceStatus.PAID
        assert first.number == ""
        assert first.hosted_invoice_url == HOSTED_URL
        assert first.invoice_pdf_url is None
        assert first.period_start is None
        assert invoices[1].status is None
