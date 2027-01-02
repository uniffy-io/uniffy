"""Attachment lists come back in the order the files were sent."""

from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest
from sqlalchemy.dialects import postgresql

from uniffy.core.types import ContentType, generate_id
from uniffy.domains.files.attachments import operations as operations_module
from uniffy.domains.files.attachments.operations import AttachmentOperations

USER, ORG, MESSAGE = generate_id(), generate_id(), generate_id()
# The id settles equal times. It is a uuid7, so it follows the send order too.
OLDEST_FIRST = "ORDER BY attachments_attachments.attached_at, attachments_attachments.id"


def _session(rows: list[tuple]) -> AsyncMock:
    session = AsyncMock()
    session.execute.return_value = MagicMock(all=MagicMock(return_value=rows))
    return session


def _sql(session: AsyncMock) -> str:
    statement = session.execute.await_args.args[0]
    return " ".join(str(statement.compile(dialect=postgresql.dialect())).split())


async def test_attachments_of_one_message_list_oldest_first(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    session = _session([])
    monkeypatch.setattr(AttachmentOperations, "_verify_content_access", AsyncMock())

    await AttachmentOperations(session).list_attachments(
        USER, ORG, ContentType.CHAT_MESSAGE, MESSAGE
    )

    assert _sql(session).endswith(OLDEST_FIRST)


async def test_attachments_of_a_page_list_oldest_first_per_message(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    other = generate_id()
    wide, between, tall = (
        (SimpleNamespace(content_id=content_id), SimpleNamespace(filename=name), None)
        for content_id, name in ((MESSAGE, "wide"), (other, "between"), (MESSAGE, "tall"))
    )
    session = _session([wide, between, tall])
    resolver = MagicMock()
    resolver.resolve = AsyncMock(
        side_effect=lambda *, keys, **_: {key: SimpleNamespace(can_view=True) for key in keys}
    )
    monkeypatch.setattr(
        operations_module, "ResourceAccessResolver", MagicMock(return_value=resolver)
    )

    grouped = await AttachmentOperations(session).batch_list_attachments(
        USER, ORG, ContentType.CHAT_MESSAGE, [MESSAGE, other]
    )

    assert _sql(session).endswith(OLDEST_FIRST)
    assert grouped == {MESSAGE: [wide, tall], other: [between]}
