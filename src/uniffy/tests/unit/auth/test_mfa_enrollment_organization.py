"""The session MFA enrollment mints keeps the organization the caller was working in."""

from __future__ import annotations

import contextlib
from collections.abc import Iterator
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import UUID

import pytest
from connectrpc.method import IdempotencyLevel, MethodInfo, StreamType
from connectrpc.request import Headers, RequestContext
from uniffy_proto.auth.v1.mfa_pb import ConfirmEnrollmentRequest

from uniffy.core.auth.principal import (
    AuthenticatedPrincipal,
    reset_current_principal,
    set_current_principal,
)
from uniffy.core.types import generate_id
from uniffy.domains.auth.mfa import handlers
from uniffy.domains.auth.mfa.operations import ConfirmEnrollmentResult


def _context() -> RequestContext:
    return RequestContext(
        method=MethodInfo(
            name="ConfirmEnrollment",
            service_name="auth.v1.MfaService",
            input=ConfirmEnrollmentRequest,
            output=object,
            idempotency_level=IdempotencyLevel.UNKNOWN,
            stream_type=StreamType.UNARY,
        ),
        http_method="POST",
        request_headers=Headers({"authorization": "Bearer token"}),
    )


@contextlib.contextmanager
def _signed_in(user_id: UUID, organization_id: UUID | None) -> Iterator[None]:
    token = set_current_principal(
        AuthenticatedPrincipal(
            user_id=user_id,
            organization_id=organization_id,
            session_id=generate_id(),
            token_version=1,
            full_name="Diana",
            avatar_key="",
        )
    )
    try:
        yield
    finally:
        reset_current_principal(token)


@pytest.fixture
def confirm() -> Iterator[AsyncMock]:
    user_id = generate_id()
    operation = AsyncMock(
        return_value=ConfirmEnrollmentResult(
            recovery_codes=["code"],
            access_token="access",
            refresh_token="refresh",
            session_id=generate_id(),
        )
    )
    operations = MagicMock(return_value=MagicMock(confirm_enrollment=operation))
    operation.user_id = user_id

    @contextlib.asynccontextmanager
    async def session():
        yield MagicMock()

    with (
        patch.object(handlers, "open_session", session),
        patch.object(handlers, "MfaOperations", operations),
        patch.object(handlers, "attach_asset_cookie", return_value=""),
        patch.object(handlers, "enrollment_user_id", return_value=user_id),
    ):
        yield operation


async def _confirm() -> None:
    await handlers.MfaHandlers(AsyncMock()).confirm_enrollment(
        ConfirmEnrollmentRequest(code="123456"), _context()
    )


async def test_enabling_mfa_while_signed_in_keeps_the_callers_organization(confirm) -> None:
    organization_id = generate_id()
    with _signed_in(confirm.user_id, organization_id):
        await _confirm()

    assert confirm.await_args.kwargs["pending_organization_id"] == organization_id


async def test_a_caller_outside_any_organization_gets_a_session_without_one(confirm) -> None:
    with _signed_in(confirm.user_id, None):
        await _confirm()

    assert confirm.await_args.kwargs["pending_organization_id"] is None


async def test_enrollment_required_at_sign_in_keeps_the_organization_of_its_token(confirm) -> None:
    organization_id = generate_id()
    with patch.object(handlers, "enrollment_organization_id", return_value=organization_id):
        await _confirm()

    assert confirm.await_args.kwargs["pending_organization_id"] == organization_id
