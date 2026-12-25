"""After an erasure no column anywhere names the person any more."""

from collections.abc import AsyncIterator
from types import SimpleNamespace as NS
from unittest.mock import AsyncMock

import pytest
import pytest_asyncio
from sqlalchemy import update

from uniffy.core.models.login.account_deletion import AccountDeletion
from uniffy.core.models.login.organization import Organization
from uniffy.core.realtime.adapter import register_realtime_adapter
from uniffy.core.users.erasure_text import TEXT_COLUMNS, TextKind
from uniffy.domains.notes.adapter import NoteRealtimeAdapter
from uniffy.domains.organizations.purge import purge_organization
from uniffy.tests.integration.access.account_erasures import accounts as accounts
from uniffy.tests.integration.access.account_erasures import domain_erasers as domain_erasers
from uniffy.tests.integration.access.account_erasures import erasure, schedule
from uniffy.tests.integration.access.named_person import NamedPerson, columns_naming
from uniffy.tests.integration.access.named_surfaces import NamedSurfaces
from uniffy.tests.integration.access.recording_search import recording_indexer
from uniffy.tests.integration.access.recording_storage import RecordingStorage

pytestmark = pytest.mark.asyncio(loop_scope="session")

# A name people typed proves nothing about whose it is, and an outbox row leaves by itself.
_NOT_REWRITTEN = {TextKind.TYPED, TextKind.TRANSIENT}
_CHECKPOINT = ("realtime_yjs_snapshots", "updates")


@pytest_asyncio.fixture(loop_scope="session")
async def person(session, access, accounts) -> AsyncIterator[NamedPerson]:
    register_realtime_adapter(NoteRealtimeAdapter(AsyncMock()))
    named = NamedPerson.unmistakable(access.member_id)
    try:
        await NamedSurfaces(session, access, named).seed()
        yield named
    finally:
        await session.rollback()
        await session.execute(
            update(Organization)
            .where(Organization.id == access.org_id)
            .values(deleted_at=Organization.created_at)
        )
        await session.commit()
        await purge_organization(
            session,
            access.org_id,
            storage=RecordingStorage(),
            search_indexer=recording_indexer(),
            actor_user_id=None,
        )


class TestEveryColumn:
    async def test_nothing_names_the_person_after_an_erasure(
        self, session, access: NS, person: NamedPerson
    ) -> None:
        deletion = await schedule(session, person.user_id)
        await session.execute(
            update(AccountDeletion)
            .where(AccountDeletion.id == deletion.id)
            .values(
                reason=person.full_name, last_error=person.full_name, hold_reason=person.full_name
            )
        )
        await session.commit()
        expected = {
            (table, column)
            for table, columns in TEXT_COLUMNS.items()
            for column, kind in columns.items()
            if kind not in _NOT_REWRITTEN
        }
        before = await columns_naming(session, person, access.org_ids)
        # A column that never held the name would pass without proving anything.
        assert sorted((expected | {_CHECKPOINT}) - before) == []

        assert await erasure(session).run(deletion.id) is True

        assert sorted(await columns_naming(session, person, access.org_ids)) == []
