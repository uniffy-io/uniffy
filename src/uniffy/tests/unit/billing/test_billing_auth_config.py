"""Clients learn from the public auth config whether to show any billing surface."""

from collections.abc import AsyncGenerator, Callable
from contextlib import asynccontextmanager
from unittest.mock import AsyncMock, MagicMock, patch

from uniffy_proto.auth.v1.auth_pb import GetAuthConfigRequest, GetAuthConfigResponse

from uniffy.domains.auth.handlers import AuthHandlers

_HANDLERS = "uniffy.domains.auth.handlers"


async def _auth_config() -> GetAuthConfigResponse:
    @asynccontextmanager
    async def open_session() -> AsyncGenerator[MagicMock]:
        yield MagicMock()

    with (
        patch(f"{_HANDLERS}.open_session", open_session),
        patch(f"{_HANDLERS}.public_registration_enabled", AsyncMock(return_value=False)),
        patch(f"{_HANDLERS}.setup_required", AsyncMock(return_value=False)),
    ):
        return await AuthHandlers(MagicMock(), MagicMock()).get_auth_config(
            GetAuthConfigRequest(), MagicMock()
        )


async def test_a_self_hosted_deployment_reports_billing_off() -> None:
    assert (await _auth_config()).billing_enabled is False


async def test_a_configured_deployment_reports_billing_on(
    enable_billing: Callable[..., None],
) -> None:
    enable_billing()

    assert (await _auth_config()).billing_enabled is True
