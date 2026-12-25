"""A committed deletion or restore finishes its effects when the caller is gone."""

import asyncio
from collections.abc import Awaitable, Callable
from types import SimpleNamespace

import pytest

from uniffy.core.auth.revocation import TokenRevocation, token_revocation
from uniffy.core.models.login.account_deletion import AccountDeletionStatus
from uniffy.domains.users.deletion import effects
from uniffy.domains.users.deletion.mail import CANCELLED_TEMPLATE, SCHEDULED_TEMPLATE
from uniffy.infrastructure.database import open_session
from uniffy.tests.integration.access.account_deletions import (
    _deletions,
    _ops,
    _organization,
    _request,
    _user,
)
from uniffy.tests.integration.access.account_deletions import accounts as accounts

pytestmark = pytest.mark.asyncio(loop_scope="session")

_TIMEOUT_SECONDS = 10


@pytest.fixture
def mails(accounts, monkeypatch) -> asyncio.Queue[SimpleNamespace]:
    """The mail is the last effect, so its arrival says that all of them ran."""
    sent: asyncio.Queue[SimpleNamespace] = asyncio.Queue()

    async def record(**mail: object) -> bool:
        sent.put_nowait(SimpleNamespace(**mail))
        return True

    monkeypatch.setattr(effects, "enqueue_account_mail", record)
    return sent


async def _cancelled_while_blocked(
    monkeypatch, owner: object, name: str, call: Callable[[], Awaitable[object]]
) -> None:
    """Cancel the caller at the await of `name`, then let the interrupted work go on."""
    original = getattr(owner, name)
    reached, resume = asyncio.Event(), asyncio.Event()

    async def blocked(*args: object, **kwargs: object) -> object:
        reached.set()
        await resume.wait()
        return await original(*args, **kwargs)

    monkeypatch.setattr(owner, name, blocked)
    caller = asyncio.create_task(call())
    await asyncio.wait_for(reached.wait(), _TIMEOUT_SECONDS)
    caller.cancel()
    asyncio.get_running_loop().call_later(0.05, resume.set)
    with pytest.raises(asyncio.CancelledError):
        await caller


async def test_a_deletion_finishes_after_its_caller_disconnected(
    session, access, mails, monkeypatch
) -> None:
    version = (await _user(session, access.outsider_id)).token_version
    ended: list[object] = []
    finish = effects.finish_organization_deletion_after_commit

    async def record_end(own_session, organization, *args: object, **kwargs: object) -> None:
        await finish(own_session, organization, *args, **kwargs)
        ended.append(organization.id)

    monkeypatch.setattr(effects, "finish_organization_deletion_after_commit", record_end)

    async def request() -> None:
        async with open_session() as own:
            await _request(own, access.outsider_id)

    await _cancelled_while_blocked(
        monkeypatch, effects, "finish_revoke_all_access_after_commit", request
    )

    mail = await asyncio.wait_for(mails.get(), _TIMEOUT_SECONDS)
    assert mail.template == SCHEDULED_TEMPLATE
    assert (
        mail.context["deleted_organizations"]
        == (await _organization(session, access.other_org_id)).name
    )
    assert ended == [access.other_org_id]
    assert await token_revocation(access.outsider_id, version, None) is TokenRevocation.TOKEN


async def test_a_restore_finishes_after_its_caller_disconnected(
    session, access, mails, monkeypatch
) -> None:
    await _request(session, access.member_id)
    await mails.get()

    async def restore() -> None:
        async with open_session() as own:
            await _ops(own).cancel(
                access.member_id, actor_user_id=access.member_id, by_operator=False
            )

    await _cancelled_while_blocked(monkeypatch, effects, "invalidate_user_profile", restore)

    assert (await asyncio.wait_for(mails.get(), _TIMEOUT_SECONDS)).template == CANCELLED_TEMPLATE
    assert (await _user(session, access.member_id)).is_active is True


async def test_a_caller_cancelled_during_the_commit_still_gets_the_effects(
    session, access, mails, monkeypatch
) -> None:
    async with open_session() as own:
        await _cancelled_while_blocked(
            monkeypatch, own, "commit", lambda: _request(own, access.member_id)
        )

    mail = await asyncio.wait_for(mails.get(), _TIMEOUT_SECONDS)
    assert mail.template == SCHEDULED_TEMPLATE
    (deletion,) = await _deletions(session, access.member_id)
    assert deletion.status is AccountDeletionStatus.PENDING


async def test_a_refused_commit_has_no_effects(session, access, mails, monkeypatch) -> None:
    async def refused() -> None:
        raise RuntimeError("connection lost")

    async with open_session() as own:
        monkeypatch.setattr(own, "commit", refused)
        with pytest.raises(RuntimeError):
            await _request(own, access.member_id)

    assert mails.empty()
    assert await _deletions(session, access.member_id) == []


async def test_one_failed_effect_does_not_hold_back_the_others(
    session, access, mails, monkeypatch
) -> None:
    async def broken(*args: object) -> None:
        raise RuntimeError("cache unavailable")

    monkeypatch.setattr(effects, "finish_revoke_all_access_after_commit", broken)

    await _request(session, access.member_id)

    assert mails.get_nowait().template == SCHEDULED_TEMPLATE
