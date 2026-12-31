from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from connectrpc.errors import ConnectError
from connectrpc.method import IdempotencyLevel, MethodInfo, StreamType
from connectrpc.request import Headers, RequestContext
from starlette.requests import Request

from uniffy.core.auth import http, principal, revocation
from uniffy.core.auth.tokens import create_access_token
from uniffy.core.realtime.publisher import session_revoke_channel, token_revoke_channel
from uniffy.core.streaming.revoke_coordinator import StreamRevokeCoordinator
from uniffy.core.types import generate_id
from uniffy.domains.auth import interceptors
from uniffy.domains.auth.interceptors import AuthenticationInterceptor


class Clock:
    def __init__(self) -> None:
        self.now = 1000.0

    def monotonic(self) -> float:
        return self.now


@pytest.fixture
def clock(monkeypatch) -> Clock:
    clock = Clock()
    monkeypatch.setattr(revocation, "time", SimpleNamespace(monotonic=clock.monotonic))
    return clock


@pytest.fixture
def reads(monkeypatch) -> AsyncMock:
    read = AsyncMock(return_value=None)
    monkeypatch.setattr(revocation, "token_revocation", read)
    return read


@pytest.fixture(autouse=True)
def isolated_reuse(monkeypatch):
    monkeypatch.delenv("UNIFFY_AUTH_REVOCATION_CACHE_SECONDS", raising=False)
    monkeypatch.setattr(revocation, "get_ops_client", lambda: None)
    revocation._recent_allows.clear()
    yield
    revocation._recent_allows.clear()


async def test_an_allow_is_reused_inside_the_window_and_read_again_after(clock, reads):
    user_id, sid = generate_id(), generate_id()
    assert await revocation.recent_token_revocation(user_id, 1, sid) is None
    clock.now += 59.9
    assert await revocation.recent_token_revocation(user_id, 1, sid) is None
    assert reads.await_count == 1
    clock.now += 0.2
    assert await revocation.recent_token_revocation(user_id, 1, sid) is None
    assert reads.await_count == 2


async def test_a_revoked_answer_is_never_reused(clock, reads):
    reads.return_value = revocation.TokenRevocation.SESSION
    user_id, sid = generate_id(), generate_id()
    for _ in range(3):
        assert (
            await revocation.recent_token_revocation(user_id, 1, sid)
            == revocation.TokenRevocation.SESSION
        )
    assert reads.await_count == 3


async def test_an_outage_after_the_window_still_denies(clock, reads):
    user_id, sid = generate_id(), generate_id()
    await revocation.recent_token_revocation(user_id, 1, sid)
    reads.side_effect = revocation.RevocationUnavailableError("down")
    clock.now += 61
    for _ in range(2):
        with pytest.raises(revocation.RevocationUnavailableError):
            await revocation.recent_token_revocation(user_id, 1, sid)
    assert reads.await_count == 3


async def test_zero_reads_every_call(clock, reads, monkeypatch):
    monkeypatch.setenv("UNIFFY_AUTH_REVOCATION_CACHE_SECONDS", "0")
    user_id = generate_id()
    for _ in range(3):
        await revocation.recent_token_revocation(user_id, 1, None)
    assert reads.await_count == 3


async def test_other_token_facts_are_not_covered_by_an_allow(clock, reads):
    user_id, sid = generate_id(), generate_id()
    await revocation.recent_token_revocation(user_id, 1, sid)
    await revocation.recent_token_revocation(user_id, 2, sid)
    await revocation.recent_token_revocation(user_id, 1, generate_id())
    await revocation.recent_token_revocation(user_id, 1, None)
    assert reads.await_count == 4


@pytest.mark.parametrize(
    "revoke",
    [
        lambda user_id, sid: revocation.mark_session_revoked(sid),
        lambda user_id, sid: revocation.mark_sessions_revoked([generate_id(), sid]),
        lambda user_id, sid: revocation.mark_token_version_revoked(user_id, 2),
    ],
)
async def test_a_local_revocation_takes_effect_at_once(clock, reads, revoke):
    user_id, sid = generate_id(), generate_id()
    bystander = generate_id()
    await revocation.recent_token_revocation(user_id, 1, sid)
    await revocation.recent_token_revocation(bystander, 1, None)
    await revoke(user_id, sid)
    reads.return_value = revocation.TokenRevocation.SESSION
    assert (
        await revocation.recent_token_revocation(user_id, 1, sid)
        == revocation.TokenRevocation.SESSION
    )
    assert await revocation.recent_token_revocation(bystander, 1, None) is None
    assert reads.await_count == 3


@pytest.mark.parametrize(
    "announce",
    [
        lambda listener, user_id, sid: listener._handle_revoke(
            token_revoke_channel(user_id), {"token_version": 2}
        ),
        lambda listener, user_id, sid: listener._handle_revoke_sid(
            session_revoke_channel(user_id), {"session_id": str(sid)}
        ),
    ],
)
async def test_a_revocation_announced_by_another_process_takes_effect_on_arrival(
    clock, reads, announce
):
    user_id, sid = generate_id(), generate_id()
    bystander = generate_id()
    await revocation.recent_token_revocation(user_id, 1, sid)
    await revocation.recent_token_revocation(bystander, 1, None)
    await announce(StreamRevokeCoordinator(), user_id, sid)
    reads.return_value = revocation.TokenRevocation.TOKEN
    assert (
        await revocation.recent_token_revocation(user_id, 1, sid) == revocation.TokenRevocation.TOKEN
    )
    assert await revocation.recent_token_revocation(bystander, 1, None) is None
    assert reads.await_count == 3


async def test_a_session_announcement_keeps_the_users_other_sessions(clock, reads):
    user_id, revoked, kept = generate_id(), generate_id(), generate_id()
    await revocation.recent_token_revocation(user_id, 1, revoked)
    await revocation.recent_token_revocation(user_id, 1, kept)
    await StreamRevokeCoordinator()._handle_revoke_sid(
        session_revoke_channel(user_id), {"session_id": str(revoked)}
    )
    await revocation.recent_token_revocation(user_id, 1, kept)
    assert reads.await_count == 2
    await revocation.recent_token_revocation(user_id, 1, revoked)
    assert reads.await_count == 3


async def test_a_read_racing_a_local_revocation_is_not_stored(clock, monkeypatch):
    user_id, sid = generate_id(), generate_id()

    async def read_while_revoked_here(*_args):
        await revocation.mark_session_revoked(sid)
        return None

    read = AsyncMock(side_effect=read_while_revoked_here)
    monkeypatch.setattr(revocation, "token_revocation", read)
    await revocation.recent_token_revocation(user_id, 1, sid)
    await revocation.recent_token_revocation(user_id, 1, sid)
    assert read.await_count == 2


def test_the_oldest_allow_is_dropped_at_capacity():
    allows = revocation._RecentAllows(max_entries=2)
    keys = [(generate_id(), 1, None) for _ in range(3)]
    for key in keys:
        allows.remember(key, 0.0)
    assert not allows.fresh(keys[0], 60, 1.0)
    assert allows.fresh(keys[1], 60, 1.0)
    assert allows.fresh(keys[2], 60, 1.0)


def _rpc_context(
    token: str,
    qualified: str = "notes.v1.NotesService/GetNote",
    stream_type: StreamType = StreamType.UNARY,
) -> RequestContext:
    service, name = qualified.split("/")
    headers = Headers()
    headers["authorization"] = f"Bearer {token}"
    return RequestContext(
        method=MethodInfo(
            name=name,
            service_name=service,
            input=object,
            output=object,
            idempotency_level=IdempotencyLevel.UNKNOWN,
            stream_type=stream_type,
        ),
        http_method="POST",
        request_headers=headers,
    )


async def test_rpc_and_asset_authentication_share_the_reuse(clock, reads, monkeypatch):
    monkeypatch.setenv("UNIFFY_JWT_SECRET_KEY", "unit-test-secret-of-at-least-32-bytes-long-value")
    token = create_access_token(
        generate_id(), generate_id(), token_version=1, session_id=generate_id()
    )
    interceptor = AuthenticationInterceptor()
    for _ in range(2):
        principal.reset_current_principal(await interceptor.on_start(_rpc_context(token)))
    await http.get_current_user_id(Request({"type": "http", "headers": []}), f"Bearer {token}")
    assert reads.await_count == 1


@pytest.mark.parametrize(
    ("qualified", "stream_type"),
    [
        ("auth.v1.MfaService/ConfirmEnrollment", StreamType.UNARY),
        ("auth.v1.AuthService/RefreshToken", StreamType.UNARY),
        ("auth.v1.MfaService/RegenerateRecoveryCodes", StreamType.UNARY),
        ("auth.v1.AuthService/RevokeOtherSessions", StreamType.UNARY),
        ("notifications.v1.NotificationsService/StreamNotifications", StreamType.SERVER_STREAM),
    ],
)
async def test_credential_methods_and_stream_opens_ignore_a_reused_allow(
    clock, reads, monkeypatch, qualified, stream_type
):
    monkeypatch.setenv("UNIFFY_JWT_SECRET_KEY", "unit-test-secret-of-at-least-32-bytes-long-value")
    monkeypatch.setattr(interceptors, "token_revocation", reads)
    token = create_access_token(
        generate_id(), generate_id(), token_version=1, session_id=generate_id()
    )
    interceptor = AuthenticationInterceptor()
    principal.reset_current_principal(await interceptor.on_start(_rpc_context(token)))

    reads.return_value = revocation.TokenRevocation.SESSION
    principal.reset_current_principal(await interceptor.on_start(_rpc_context(token)))
    with pytest.raises(ConnectError):
        await interceptor.on_start(_rpc_context(token, qualified, stream_type))
    assert reads.await_count == 2


@pytest.mark.parametrize(
    ("configured", "window"),
    [("inf", 60.0), ("nan", 60.0), ("1e9", 300.0), ("-5", 0.0), ("junk", 60.0), ("45", 45.0)],
)
def test_the_window_is_bounded(monkeypatch, configured, window):
    monkeypatch.setenv("UNIFFY_AUTH_REVOCATION_CACHE_SECONDS", configured)
    assert revocation._reuse_seconds() == window


def test_forgetting_touches_only_the_named_user_and_sessions():
    allows = revocation._RecentAllows(max_entries=10)
    user, other = generate_id(), generate_id()
    session, other_session = generate_id(), generate_id()
    keys = [(user, 1, session), (user, 1, None), (other, 1, other_session), (other, 2, None)]
    for key in keys:
        allows.remember(key, 0.0)

    allows.forget(user_id=user)
    assert [allows.fresh(key, 60, 1.0) for key in keys] == [False, False, True, True]
    allows.forget(session_ids=frozenset({other_session}))
    assert [allows.fresh(key, 60, 1.0) for key in keys] == [False, False, False, True]
    assert len(allows) == 1


def test_an_allow_dropped_at_capacity_leaves_nothing_to_forget():
    allows = revocation._RecentAllows(max_entries=1)
    first, second = (generate_id(), 1, generate_id()), (generate_id(), 1, generate_id())
    allows.remember(first, 0.0)
    allows.remember(second, 0.0)
    allows.forget(user_id=first[0], session_ids=frozenset({first[2]}))
    assert allows._by_user.keys() == {second[0]}
    assert allows._by_session.keys() == {second[2]}
