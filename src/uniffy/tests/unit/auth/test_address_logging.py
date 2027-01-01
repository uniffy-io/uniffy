"""Sign-in, password reset and two-factor notices keep the mail address out of the log."""

from collections.abc import AsyncIterator, Iterator
from contextlib import asynccontextmanager
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from loguru import logger
from uniffy_proto.auth.v1.auth_pb import SendPasswordResetRequest

from uniffy.core.audit.actions import Action
from uniffy.core.models.login.user import User
from uniffy.core.types import generate_id
from uniffy.domains.auth.handlers import AuthHandlers
from uniffy.domains.auth.mfa import operations as mfa_operations
from uniffy.domains.auth.mfa.enforcement import MfaRequirement
from uniffy.domains.auth.mfa.operations import MfaOperations
from uniffy.domains.auth.operations import AuthOperations

_OPERATIONS = "uniffy.domains.auth.operations"
_HANDLERS = "uniffy.domains.auth.handlers"
_EMAIL = "someone@example.com"


@pytest.fixture
def log() -> Iterator[list[str]]:
    lines: list[str] = []
    sink = logger.add(lambda message: lines.append(f"{message} {message.record['extra']}"), level=0)
    try:
        yield lines
    finally:
        logger.remove(sink)


def _user() -> User:
    return User(
        id=generate_id(),
        email=_EMAIL,
        username="someone",
        full_name="Someone",
        hashed_password="hash",
        is_active=True,
        token_version=1,
    )


def _session() -> AsyncMock:
    session = AsyncMock()
    session.add = MagicMock()
    return session


async def test_a_sign_in_names_the_account(log: list[str], monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("UNIFFY_JWT_SECRET_KEY", "unit-test-secret-of-at-least-32-bytes")
    user = _user()
    operations = AuthOperations(_session(), AsyncMock())
    with (
        patch(f"{_OPERATIONS}.check_rate_limit", AsyncMock()),
        patch(f"{_OPERATIONS}.verify_password", AsyncMock(return_value=True)),
        patch(f"{_OPERATIONS}.write_audit_event", AsyncMock()),
        patch(
            f"{_OPERATIONS}.evaluate_mfa_requirement",
            AsyncMock(return_value=MagicMock(requirement=MfaRequirement.NOT_REQUIRED)),
        ),
        patch.object(operations, "_get_user_by_email", AsyncMock(return_value=user)),
        patch.object(operations, "_load_user_mfa", AsyncMock(return_value=None)),
        patch.object(
            operations, "_stage_session", AsyncMock(return_value=MagicMock(id=generate_id()))
        ),
    ):
        await operations.authenticate(_EMAIL, "correct-horse-battery")

    assert any(str(user.id) in line for line in log)
    assert not any(_EMAIL in line for line in log)


async def test_a_failed_reset_request_logs_only_the_kind_of_error(log: list[str]) -> None:
    @asynccontextmanager
    async def open_session() -> AsyncIterator[MagicMock]:
        yield MagicMock()

    reset = MagicMock()
    reset.return_value.request = AsyncMock(side_effect=ConnectionError(f"lookup of {_EMAIL}"))
    with (
        patch(f"{_HANDLERS}.open_session", open_session),
        patch(f"{_HANDLERS}.PasswordResetOperations", reset),
    ):
        await AuthHandlers(MagicMock(), MagicMock()).send_password_reset(
            SendPasswordResetRequest(email=_EMAIL), MagicMock()
        )

    assert any(ConnectionError.__name__ in line for line in log)
    assert not any(_EMAIL in line for line in log)


async def test_an_undelivered_two_factor_notice_does_not_quote_the_recipient(
    log: list[str],
) -> None:
    target, actor = _user(), _user()
    operations = MfaOperations(_session(), AsyncMock())
    refused = AsyncMock(side_effect=ConnectionError(f"550 no mailbox <{_EMAIL}>"))
    with (
        patch.object(mfa_operations, "stage_revoke_user_sessions", AsyncMock(return_value=[])),
        patch.object(mfa_operations, "finish_revoke_all_access_after_commit", AsyncMock()),
        patch.object(mfa_operations, "write_audit_event", AsyncMock()),
        patch("uniffy.core.mail.sender.MailSender", MagicMock(return_value=MagicMock(send=refused))),
    ):
        await operations._perform_reset(
            target=target,
            actor_user_id=actor.id,
            actor_user=actor,
            action=Action.AUTH_MFA_ADMIN_RESET,
            reason="lost phone",
            organization_id=None,
        )

    refused.assert_awaited_once()
    assert any(str(target.id) in line for line in log)
    assert not any(_EMAIL in line for line in log)
