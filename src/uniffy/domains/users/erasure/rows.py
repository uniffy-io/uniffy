"""The manifest-driven pass over every column that names the erased person."""

from uuid import UUID

from sqlalchemy import TextClause, Uuid, bindparam, text
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.users.erasure import Disposition, columns_with
from uniffy.infrastructure.database.session import allow_long_statements

_USER_ID = "user_id"
_MEMBER = "member"
_LIMIT = "batch"
# Rows changed per transaction, so no erasure holds locks on a large share of a hot table.
_BATCH_SIZE = 1000
_ROW_DISPOSITIONS = (Disposition.ERASE, Disposition.NULLIFY, Disposition.STRIP)
# No organization eraser looks at these. Others do matter to one: a draft shows which conversations
# carried the person's name, and an attendee row which search documents to refresh.
_READ_BY_NO_ERASER = frozenset({
    "bookmarks",
    "files_saved_filters",
    "notification_email_deliveries",
    "notifications",
    "people_collaborator_scores",
    "people_identity_links",
    "people_profiles",
    "push_subscriptions",
    "settings_profiles",
    "tags_saved_filters",
})


def personal_columns(*, settled: bool) -> list[tuple[str, str, Disposition]]:
    """While an organization is unsettled, only what its erasers will not miss on their next try."""
    return [
        (table, column, disposition)
        for disposition in _ROW_DISPOSITIONS
        for table, column in columns_with(disposition)
        if settled or table in _READ_BY_NO_ERASER
    ]


def _statement(table: str, column: str, disposition: Disposition) -> TextClause:
    """Table and column names come from the code-owned manifest, never from input.

    A batch is picked by row address, because some manifest tables have no single column key.
    Every disposition leaves a row that no longer matches, so the next batch moves on.
    """
    if disposition is Disposition.STRIP:
        match = f'"{column}" @> to_jsonb(CAST(:{_MEMBER} AS text))'
        change = f'UPDATE "{table}" SET "{column}" = "{column}" - :{_MEMBER}'
    else:
        match = f'"{column}" = :{_USER_ID}'
        change = (
            f'DELETE FROM "{table}"'
            if disposition is Disposition.ERASE
            else f'UPDATE "{table}" SET "{column}" = NULL'
        )
    statement = text(
        f"{change} WHERE ctid = ANY(ARRAY("
        f'SELECT ctid FROM "{table}" WHERE {match} LIMIT :{_LIMIT}'
        f")) AND {match}"
    )
    if disposition is Disposition.STRIP:
        return statement
    return statement.bindparams(bindparam(_USER_ID, type_=Uuid()))


async def erase_personal_rows(
    session: AsyncSession, user_id: UUID, table: str, column: str, disposition: Disposition
) -> int:
    """Commits per batch and is safe to run again, so an interrupted column simply restarts.

    It stops on a batch that changed nothing: a row a concurrent write moved is picked up by the
    next batch instead of ending the loop early.
    """
    statement = _statement(table, column, disposition)
    values = (
        {_MEMBER: str(user_id), _LIMIT: _BATCH_SIZE}
        if disposition is Disposition.STRIP
        else {_USER_ID: user_id, _LIMIT: _BATCH_SIZE}
    )
    total = 0
    while True:
        # A column without an index of its own is read whole; the worker's budget bounds it.
        await allow_long_statements(session)
        changed = int((await session.execute(statement, values)).rowcount or 0)
        await session.commit()
        if changed == 0:
            return total
        total += changed
