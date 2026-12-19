"""Re-authentication: password, second factor, typed refusals and throttling."""

from dataclasses import dataclass
from unittest.mock import AsyncMock, MagicMock, patch
from uuid import UUID

import bcrypt
import pytest

from uniffy.core.errors import PermissionDeniedError, RateLimitExceededError
from uniffy.core.types import generate_id
from uniffy.domains.auth import reauth
from uniffy.domains.auth.errors import (
    MfaRateLimitedError,
    PasswordRequiredError,
    ReauthenticationFailedError,
    SecondFactorRequiredError,
)
from uniffy.domains.auth.reauth import verify_reauthentication

_PASSWORD = "correct horse battery staple"
_REAUTH_FAILED = "reauth_failed"
_PASSWORD_REQUIRED = "password_required"
_SECOND_FACTOR_REQUIRED = "second_factor_required"
_RECOVERY_CODE = "recovery_code"


@dataclass
class _User:
    id: UUID
    hashed_password: str | None


@pytest.fixture(scope="module")
def password_hash() -> str:
    # The cheapest cost bcrypt accepts: these tests check the decision, not the work factor.
    return bcrypt.hashpw(_PASSWORD.encode(), bcrypt.gensalt(rounds=4)).decode()


def _mfa_ops(*, enrolled: bool, code_ok: bool = True) -> MagicMock:
    ops = MagicMock()
    ops.load_enabled_mfa = AsyncMock(return_value=MagicMock() if enrolled else None)
    ops.check_second_factor = AsyncMock(return_value=code_ok)
    return ops


async def _verify(
    user: _User,
    mfa_ops: MagicMock,
    *,
    password: str = _PASSWORD,
    code: str | None = None,
    method: str | None = None,
    rate_limit: AsyncMock | None = None,
) -> AsyncMock:
    limiter = rate_limit or AsyncMock()
    with (
        patch.object(reauth, "check_rate_limit", limiter),
        patch.object(reauth, "client_ip_for_rate_limit", return_value="203.0.113.9"),
        patch.object(reauth, "MfaOperations", return_value=mfa_ops),
    ):
        await verify_reauthentication(
            MagicMock(),
            user,
            password=password,
            second_factor_code=code,
            second_factor_method=method,
            call_lifecycle=AsyncMock(),
        )
    return limiter


async def test_correct_password_passes_without_mfa(password_hash: str) -> None:
    user = _User(generate_id(), password_hash)
    mfa_ops = _mfa_ops(enrolled=False)

    limiter = await _verify(user, mfa_ops)

    mfa_ops.check_second_factor.assert_not_awaited()
    keys = [call.kwargs["key"] for call in limiter.await_args_list]
    assert keys == [f"rl:auth:reauth:user:{user.id}", "rl:auth:reauth:ip:203.0.113.9"]


async def test_wrong_password_is_a_permission_refusal_not_an_auth_failure(
    password_hash: str,
) -> None:
    user = _User(generate_id(), password_hash)

    with pytest.raises(ReauthenticationFailedError) as raised:
        await _verify(user, _mfa_ops(enrolled=False), password="wrong")

    assert isinstance(raised.value, PermissionDeniedError)
    assert raised.value.error_reason == _REAUTH_FAILED


async def test_wrong_password_never_reaches_the_second_factor(password_hash: str) -> None:
    user = _User(generate_id(), password_hash)
    mfa_ops = _mfa_ops(enrolled=True)

    with pytest.raises(ReauthenticationFailedError):
        await _verify(user, mfa_ops, password="wrong", code="123456")

    mfa_ops.check_second_factor.assert_not_awaited()


async def test_account_without_password_is_told_to_set_one() -> None:
    user = _User(generate_id(), None)

    with pytest.raises(PasswordRequiredError) as raised:
        await _verify(user, _mfa_ops(enrolled=False))

    assert raised.value.error_reason == _PASSWORD_REQUIRED


async def test_enrolled_account_needs_a_code(password_hash: str) -> None:
    user = _User(generate_id(), password_hash)

    with pytest.raises(SecondFactorRequiredError) as raised:
        await _verify(user, _mfa_ops(enrolled=True), code="  ")

    assert raised.value.error_reason == _SECOND_FACTOR_REQUIRED


async def test_enrolled_account_passes_with_a_valid_totp_code(password_hash: str) -> None:
    user = _User(generate_id(), password_hash)
    mfa_ops = _mfa_ops(enrolled=True)

    await _verify(user, mfa_ops, code=" 123456 ")

    args = mfa_ops.check_second_factor.await_args.args
    assert args[1:] == ("123456", "totp")


async def test_recovery_code_is_accepted_as_the_second_factor(password_hash: str) -> None:
    user = _User(generate_id(), password_hash)
    mfa_ops = _mfa_ops(enrolled=True)

    await _verify(user, mfa_ops, code="abcd-efgh", method=_RECOVERY_CODE)

    assert mfa_ops.check_second_factor.await_args.args[2] == _RECOVERY_CODE


async def test_wrong_code_is_refused(password_hash: str) -> None:
    user = _User(generate_id(), password_hash)

    with pytest.raises(ReauthenticationFailedError):
        await _verify(user, _mfa_ops(enrolled=True, code_ok=False), code="000000")


async def test_unknown_method_is_refused_without_checking_the_code(password_hash: str) -> None:
    user = _User(generate_id(), password_hash)
    mfa_ops = _mfa_ops(enrolled=True)

    with pytest.raises(ReauthenticationFailedError):
        await _verify(user, mfa_ops, code="123456", method="sms")

    mfa_ops.check_second_factor.assert_not_awaited()


async def test_second_factor_lockout_surfaces_as_a_rate_limit(password_hash: str) -> None:
    user = _User(generate_id(), password_hash)
    mfa_ops = _mfa_ops(enrolled=True)
    mfa_ops.check_second_factor = AsyncMock(side_effect=MfaRateLimitedError("locked"))

    with pytest.raises(RateLimitExceededError):
        await _verify(user, mfa_ops, code="123456")


async def test_throttle_runs_before_the_password_is_checked(password_hash: str) -> None:
    user = _User(generate_id(), password_hash)
    limiter = AsyncMock(side_effect=RateLimitExceededError("confirmation attempts", 10, 900))

    with (
        patch.object(reauth, "verify_password") as verify,
        pytest.raises(RateLimitExceededError),
    ):
        await _verify(user, _mfa_ops(enrolled=False), rate_limit=limiter)

    verify.assert_not_called()
