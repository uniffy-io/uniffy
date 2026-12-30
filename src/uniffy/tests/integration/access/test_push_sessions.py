"""Web push follows the login session: it moves with the browser and stops with the session."""

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from uuid import UUID

import pytest
from connectrpc.code import Code
from connectrpc.errors import ConnectError
from pywebpush import WebPushException
from requests import Response
from sqlalchemy import delete, select, update
from uniffy_proto.notifications.v1.notifications_pb import RegisterPushSubscriptionRequest

from uniffy.core.auth.tokens import REFRESH_TOKEN_LIFETIME
from uniffy.core.events.types import NotificationEvent
from uniffy.core.models.login.user_session import UserSession
from uniffy.core.models.notifications.push_subscription import PushSubscription
from uniffy.core.models.shared import NotificationType
from uniffy.core.types import generate_id
from uniffy.domains.notifications.delivery import push
from uniffy.domains.notifications.delivery.push import PushAdapter
from uniffy.domains.notifications.handlers import NotificationsHandlers
from uniffy.tests.integration.access.calls import _auth_session
from uniffy.tests.integration.access.rpc_calls import call_rpc

pytestmark = pytest.mark.asyncio(loop_scope="session")


def _endpoint() -> str:
    return f"https://push.example.test/{generate_id().hex}"


async def _signed_in(session, access, user_id) -> UUID:
    return (await _auth_session(session, user_id, access.org_id)).id


async def _register(access, user_id, session_id, endpoint, *, key="key", user_agent="Firefox"):
    return await call_rpc(
        NotificationsHandlers().register_push_subscription,
        RegisterPushSubscriptionRequest(
            endpoint=endpoint, p256dh_key=key, auth_key="auth", user_agent=user_agent
        ),
        user_id=user_id,
        organization_id=access.org_id,
        session_id=session_id,
    )


async def _registered(session, access) -> list[PushSubscription]:
    session.expire_all()
    rows = await session.scalars(
        select(PushSubscription).where(PushSubscription.user_id.in_(access.user_ids))
    )
    return list(rows)


@pytest.fixture
def sent(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """Endpoints the push service was asked to deliver to."""
    endpoints: list[str] = []
    monkeypatch.setattr(
        push,
        "get_vapid_config",
        lambda: SimpleNamespace(private_key="private", contact_email="mailto:ops@example.test"),
    )
    monkeypatch.setattr(
        push,
        "webpush",
        lambda *, subscription_info, **_: endpoints.append(subscription_info["endpoint"]),
    )
    return endpoints


async def _deliver(session, access, user_id) -> bool:
    event = NotificationEvent(
        notification_type=NotificationType.CHAT_MENTION,
        organization_id=access.org_id,
        actor_id=access.owner_id,
        title="Mentioned you",
        body="Private preview",
    )
    delivered = await PushAdapter().deliver_with_session(session, user_id, event)
    await session.commit()
    return delivered


async def test_a_token_without_a_session_cannot_register(session, access) -> None:
    with pytest.raises(ConnectError) as refused:
        await _register(access, access.member_id, None, _endpoint())

    assert refused.value.code is Code.FAILED_PRECONDITION
    assert await _registered(session, access) == []


async def test_registering_again_keeps_one_row_with_the_newest_keys(session, access) -> None:
    signed_in = await _signed_in(session, access, access.member_id)
    endpoint = _endpoint()

    first = await _register(access, access.member_id, signed_in, endpoint, key="old")
    second = await _register(access, access.member_id, signed_in, endpoint, key="new")

    [row] = await _registered(session, access)
    assert first.id == second.id == str(row.id)
    assert (row.session_id, row.p256dh_key) == (signed_in, "new")


async def test_an_endpoint_moves_to_whoever_signs_in_on_that_browser(session, access, sent) -> None:
    before = await _signed_in(session, access, access.member_id)
    after = await _signed_in(session, access, access.peer_id)
    endpoint = _endpoint()

    await _register(access, access.member_id, before, endpoint, user_agent="Member browser")
    await _register(access, access.peer_id, after, endpoint, user_agent="")

    [row] = await _registered(session, access)
    assert (row.user_id, row.session_id, row.user_agent) == (access.peer_id, after, None)
    assert not await _deliver(session, access, access.member_id)
    assert await _deliver(session, access, access.peer_id)
    assert sent == [endpoint]


async def test_push_reaches_only_sessions_that_can_still_be_used(session, access, sent) -> None:
    live, revoked, expired = [
        await _signed_in(session, access, access.member_id) for _ in range(3)
    ]
    endpoints = {session_id: _endpoint() for session_id in (live, revoked, expired)}
    for session_id, endpoint in endpoints.items():
        await _register(access, access.member_id, session_id, endpoint)
    await session.execute(
        update(UserSession).where(UserSession.id == revoked).values(is_revoked=True)
    )
    long_ago = datetime.now(UTC) - REFRESH_TOKEN_LIFETIME - timedelta(minutes=1)
    await session.execute(
        update(UserSession).where(UserSession.id == expired).values(last_activity=long_ago)
    )
    await session.commit()

    assert await _deliver(session, access, access.member_id)
    assert sent == [endpoints[live]]

    await session.execute(
        update(UserSession).where(UserSession.id == live).values(is_revoked=True)
    )
    await session.commit()
    assert not await _deliver(session, access, access.member_id)
    assert sent == [endpoints[live]]


async def test_removing_the_session_removes_its_subscription(session, access) -> None:
    signed_in = await _signed_in(session, access, access.member_id)
    await _register(access, access.member_id, signed_in, _endpoint())

    await session.execute(delete(UserSession).where(UserSession.id == signed_in))
    await session.commit()

    assert await _registered(session, access) == []


@pytest.mark.parametrize(("status", "kept"), [(410, 0), (503, 1)])
async def test_only_an_endpoint_the_push_service_dropped_is_pruned(
    session, access, sent, monkeypatch, status, kept
) -> None:
    signed_in = await _signed_in(session, access, access.member_id)
    await _register(access, access.member_id, signed_in, _endpoint())

    def refuse(**_) -> None:
        response = Response()
        response.status_code = status
        raise WebPushException("refused", response=response)

    monkeypatch.setattr(push, "webpush", refuse)

    assert not await _deliver(session, access, access.member_id)
    assert len(await _registered(session, access)) == kept
