"""Deleting the account signs this browser out as completely as signing out does."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from unittest.mock import AsyncMock, MagicMock

import pytest
from connectrpc.request import Headers
from uniffy_proto.auth.v1.auth_pb import LogoutRequest
from uniffy_proto.users.v1.users_pb import DeleteMyAccountRequest

from uniffy.core.auth.cookies import build_clear_cookie, resolve_asset_cookie_config
from uniffy.core.types import generate_id
from uniffy.domains.auth import handlers as auth_handlers
from uniffy.domains.auth.errors import ReauthenticationFailedError
from uniffy.domains.auth.handlers import AuthHandlers
from uniffy.domains.users import handlers as users_handlers
from uniffy.domains.users.service import UsersServiceImpl


def _ctx() -> MagicMock:
    return MagicMock(response_headers=Headers())


@pytest.fixture
def request_deletion(monkeypatch: pytest.MonkeyPatch) -> AsyncMock:
    @asynccontextmanager
    async def open_session() -> AsyncIterator[MagicMock]:
        yield MagicMock()

    request = AsyncMock(return_value=MagicMock(scheduled_for=datetime.now(UTC)))
    monkeypatch.setattr(users_handlers, "open_session", open_session)
    monkeypatch.setattr(users_handlers, "current_user_id", generate_id)
    monkeypatch.setattr(
        users_handlers,
        "AccountDeletionOperations",
        MagicMock(return_value=MagicMock(request_own_deletion=request)),
    )
    return request


def _service() -> UsersServiceImpl:
    return UsersServiceImpl(MagicMock(), MagicMock(), MagicMock())


async def test_the_answer_clears_what_a_sign_out_clears(
    request_deletion: AsyncMock, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(auth_handlers, "current_session_id", lambda: None)
    monkeypatch.setattr(auth_handlers, "current_user_id", generate_id)
    deleting, signing_out = _ctx(), _ctx()

    await _service().delete_my_account(DeleteMyAccountRequest(password="secret"), deleting)
    await AuthHandlers(MagicMock(), MagicMock()).logout(LogoutRequest(), signing_out)

    assert dict(deleting.response_headers) == {
        "set-cookie": build_clear_cookie(resolve_asset_cookie_config()),
        "clear-site-data": '"cache"',
    }
    assert deleting.response_headers == signing_out.response_headers


async def test_a_refused_deletion_leaves_the_browser_signed_in(request_deletion: AsyncMock) -> None:
    request_deletion.side_effect = ReauthenticationFailedError
    ctx = _ctx()

    with pytest.raises(ReauthenticationFailedError):
        await _service().delete_my_account(DeleteMyAccountRequest(password="wrong"), ctx)

    assert not ctx.response_headers
