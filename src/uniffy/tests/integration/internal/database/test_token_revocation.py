"""Durable credential checks against PostgreSQL."""

from types import SimpleNamespace as NS

import pytest
import pytest_asyncio
from sqlalchemy import delete, update

from uniffy.core.auth.revocation import TokenRevocation, token_revocation
from uniffy.core.models.login.user import User
from uniffy.core.models.login.user_session import UserSession
from uniffy.core.types import generate_id
from uniffy.infrastructure.database import open_session

pytestmark = pytest.mark.asyncio(loop_scope="session")


@pytest_asyncio.fixture(loop_scope="session")
async def accounts(session):
    suffix = generate_id().hex[:12]
    active = User(
        email=f"revocation-active-{suffix}@test.local",
        username=f"revocation-active-{suffix}",
        token_version=3,
    )
    inactive = User(
        email=f"revocation-inactive-{suffix}@test.local",
        username=f"revocation-inactive-{suffix}",
        is_active=False,
    )
    legacy = User(
        email=f"revocation-legacy-{suffix}@test.local",
        username=f"revocation-legacy-{suffix}",
    )
    session.add_all([active, inactive, legacy])
    await session.flush()
    live = UserSession(user_id=active.id)
    revoked = UserSession(user_id=active.id, is_revoked=True)
    foreign = UserSession(user_id=legacy.id)
    session.add_all([live, revoked, foreign])
    await session.commit()
    env = NS(
        active=active.id,
        inactive=inactive.id,
        legacy=legacy.id,
        live=live.id,
        revoked=revoked.id,
        foreign=foreign.id,
    )
    try:
        yield env
    finally:
        await session.rollback()
        user_ids = [env.active, env.inactive, env.legacy]
        await session.execute(delete(UserSession).where(UserSession.user_id.in_(user_ids)))
        await session.execute(delete(User).where(User.id.in_(user_ids)))
        await session.commit()


@pytest.mark.parametrize(
    ("user", "version", "sid", "expected"),
    [
        ("active", 3, "live", None),
        ("active", 3, None, None),
        ("legacy", None, None, None),
        ("active", 2, "live", TokenRevocation.TOKEN),
        ("active", None, "live", TokenRevocation.TOKEN),
        ("inactive", 1, None, TokenRevocation.TOKEN),
        ("missing", 1, None, TokenRevocation.TOKEN),
        ("active", 3, "revoked", TokenRevocation.SESSION),
        ("active", 3, "foreign", TokenRevocation.SESSION),
        ("active", 3, "missing", TokenRevocation.SESSION),
    ],
)
async def test_outcomes_follow_the_stored_account_and_session(
    accounts, user, version, sid, expected
):
    user_id = generate_id() if user == "missing" else getattr(accounts, user)
    session_id = (
        None if sid is None else generate_id() if sid == "missing" else getattr(accounts, sid)
    )
    assert await token_revocation(user_id, version, session_id) == expected


async def test_a_committed_revocation_is_seen_by_the_next_read(accounts):
    assert await token_revocation(accounts.active, 3, accounts.live) is None
    async with open_session() as writer:
        await writer.execute(
            update(UserSession).where(UserSession.id == accounts.live).values(is_revoked=True)
        )
        await writer.commit()
    assert await token_revocation(accounts.active, 3, accounts.live) == TokenRevocation.SESSION

    async with open_session() as writer:
        await writer.execute(update(User).where(User.id == accounts.active).values(token_version=4))
        await writer.commit()
    assert await token_revocation(accounts.active, 3, None) == TokenRevocation.TOKEN
