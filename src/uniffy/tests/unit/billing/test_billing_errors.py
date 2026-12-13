"""Billing refusals reach clients with their Connect code and typed reason."""

import asyncio
from collections.abc import Iterator
from types import SimpleNamespace
from typing import Any

import pytest
from connectrpc.code import Code
from connectrpc.errors import ConnectError, ErrorDetail
from loguru import logger

from uniffy.core.errors import MemberLimitReachedError, PermissionDeniedError, UNIFFYError
from uniffy.domains.billing.errors import (
    BillingActorRefusedError,
    BillingDisabledError,
    BillingFreeOrgLimitError,
    BillingPriceUnavailableError,
    BillingProviderUnavailableError,
    BillingReason,
    BillingSeatsBelowMembersError,
    BillingSeatsOutOfRangeError,
    BillingStorageQuotaLockedError,
    BillingSubscriptionExistsError,
    billing_error,
)
from uniffy.domains.billing.jobs import common as jobs_common
from uniffy.domains.billing.jobs.common import run_call
from uniffy.domains.billing.stripe import StripeError
from uniffy.tests.billing_settings import TEST_API_KEY
from uniffy.transport.rpc import (
    MEMBER_LIMIT_REACHED_REASON,
    LoggingInterceptor,
    code_for_domain_error,
    details_for_domain_error,
    error_info_detail,
)

CUSTOMER_EMAIL = "owner@customer.example"
CONTEXT = SimpleNamespace(method=SimpleNamespace(name="files.v1.FilesService/SetOrgStorageQuota"))


def _wire(details: tuple[ErrorDetail, ...] | list[ErrorDetail]) -> list[tuple[str, bytes]]:
    return [(detail.type_name, detail.message_bytes) for detail in details]


def _reason(reason: str) -> list[tuple[str, bytes]]:
    return _wire([error_info_detail(reason)])


class TestReasonsRoundTrip:
    @pytest.mark.parametrize("reason", list(BillingReason))
    def test_every_job_reason_rebuilds_its_typed_error(self, reason: BillingReason) -> None:
        error = billing_error(reason.value)

        assert error.error_reason == reason
        assert _wire(details_for_domain_error(error)) == _reason(reason.value)

    def test_an_unknown_reason_reads_as_provider_unavailable(self) -> None:
        assert isinstance(billing_error("card_declined"), BillingProviderUnavailableError)

    @pytest.mark.parametrize("reason", list(BillingReason))
    def test_every_reason_names_billing(self, reason: BillingReason) -> None:
        # Clients route on the prefix, so a billing refusal never reads as another domain's.
        assert reason.value.startswith("billing_")


class TestConnectCodes:
    @pytest.mark.parametrize(
        ("error", "code"),
        [
            (BillingDisabledError(), Code.FAILED_PRECONDITION),
            (BillingSeatsOutOfRangeError(5, 50), Code.INVALID_ARGUMENT),
            (BillingSeatsBelowMembersError(12), Code.INVALID_ARGUMENT),
            (BillingSubscriptionExistsError(), Code.ALREADY_EXISTS),
            (BillingPriceUnavailableError(), Code.UNAVAILABLE),
            (BillingStorageQuotaLockedError(), Code.PERMISSION_DENIED),
            (BillingActorRefusedError(), Code.PERMISSION_DENIED),
            (BillingFreeOrgLimitError(), Code.FAILED_PRECONDITION),
        ],
    )
    def test_billing_errors_map_to_their_code(self, error: UNIFFYError, code: Code) -> None:
        assert code_for_domain_error(error) == code

    def test_the_member_cap_carries_its_reason(self) -> None:
        error = MemberLimitReachedError(10)

        assert code_for_domain_error(error) == Code.INVALID_ARGUMENT
        assert _wire(details_for_domain_error(error)) == _reason(MEMBER_LIMIT_REACHED_REASON)

    def test_messages_name_the_bounds(self) -> None:
        assert "between 5 and 50" in str(BillingSeatsOutOfRangeError(5, 50))
        assert "12 active members" in str(BillingSeatsBelowMembersError(12))


async def test_a_handler_mapping_the_error_itself_still_sends_the_reason() -> None:
    async def refuse(request: Any, context: Any) -> None:
        try:
            raise BillingStorageQuotaLockedError()
        except PermissionDeniedError as e:
            raise ConnectError(Code.PERMISSION_DENIED, str(e))

    with pytest.raises(ConnectError) as refused:
        await LoggingInterceptor().intercept_unary(refuse, object(), CONTEXT)

    assert refused.value.code is Code.PERMISSION_DENIED
    assert _wire(refused.value.details) == _reason(BillingReason.STORAGE_QUOTA_LOCKED.value)


class TestWorkerFailuresStayQuiet:
    """A job answers a bare reason, and its log line names types and codes, never their text."""

    @pytest.fixture
    def records(self) -> Iterator[list[dict[str, Any]]]:
        captured: list[dict[str, Any]] = []
        sink = logger.add(lambda message: captured.append(message.record), level="DEBUG")
        yield captured
        logger.remove(sink)

    @staticmethod
    def _rendered(records: list[dict[str, Any]]) -> str:
        return " ".join(f"{record['message']} {record['extra']}" for record in records)

    async def test_a_stripe_refusal_answers_provider_unavailable(
        self, records: list[dict[str, Any]]
    ) -> None:
        async def refused() -> None:
            raise StripeError(402, "card_error", "card_declined", param="source")

        assert await run_call("create_checkout", refused()) == {
            "error": BillingReason.PROVIDER_UNAVAILABLE.value
        }
        assert "card_declined" in self._rendered(records)

    async def test_an_unexpected_failure_logs_only_its_type(
        self, records: list[dict[str, Any]]
    ) -> None:
        async def broken() -> None:
            raise RuntimeError(f"{TEST_API_KEY} {CUSTOMER_EMAIL}")

        assert await run_call("list_invoices", broken()) == {
            "error": BillingReason.PROVIDER_UNAVAILABLE.value
        }
        rendered = self._rendered(records)
        assert "RuntimeError" in rendered
        assert TEST_API_KEY not in rendered
        assert CUSTOMER_EMAIL not in rendered
        # No traceback either: its frames could hold the key or a payload.
        assert all(record["exception"] is None for record in records)

    async def test_a_typed_refusal_keeps_its_reason(self) -> None:
        async def refused() -> None:
            raise BillingSeatsBelowMembersError(7)

        assert await run_call("preview_change", refused()) == {
            "error": BillingReason.SEATS_BELOW_MEMBERS.value
        }

    async def test_a_slow_stripe_answers_before_the_api_stops_waiting(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        monkeypatch.setattr(jobs_common, "BILLING_CALL_JOB_TIMEOUT_SECONDS", 0.01)

        assert await run_call("create_portal_session", asyncio.sleep(1)) == {
            "error": BillingReason.PROVIDER_UNAVAILABLE.value
        }

    def test_the_client_message_of_an_outage_is_generic(self) -> None:
        message = str(BillingProviderUnavailableError())

        assert "stripe" not in message.lower()
