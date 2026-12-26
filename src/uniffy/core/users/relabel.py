"""Rewrite the name a mention froze next to an erased person's URN, column by column."""

from collections.abc import AsyncIterator, Awaitable, Callable
from typing import Any
from uuid import UUID

from loguru import logger
from sqlalchemy import Text, TextClause, Uuid, bindparam, text, update
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.ext.asyncio import AsyncSession
from sqlmodel import SQLModel

from uniffy.core.content.references import MENTION_PATTERN, replace_mention_label
from uniffy.core.json_codec import JSONDecodeError, dumps_str, loads
from uniffy.core.models.notifications.email_delivery import NotificationEmailDelivery
from uniffy.core.models.notifications.notification import Notification
from uniffy.core.search.indexer import build_content_urn
from uniffy.core.types import ContentType
from uniffy.core.users.erasure import ERASED_DISPLAY_NAME
from uniffy.core.users.erasure_text import columns_with_mentions, organization_scope, row_key
from uniffy.infrastructure.database.session import allow_long_statements

logger = logger.bind(component="core.users.relabel")

_BATCH_SIZE = 200
_FIRST_KEY = UUID(int=0)
_JSON_TYPES = frozenset({"json", "jsonb"})


async def relabel_table(
    session: AsyncSession, organization_id: UUID, user_id: UUID, table: str
) -> AsyncIterator[list[UUID]]:
    """Yields the rows each committed batch changed, for callers whose search documents quote
    them. Every column of ``table`` the manifest says can hold a mention is read. A repeated run
    changes nothing new.
    """
    urn = build_content_urn(ContentType.USER, user_id)
    types = await _column_types(session, table)
    select_rows, update_row = _statements(table, types)
    rewrites = [
        _relabel_json if column_type in _JSON_TYPES else relabel_text
        for column_type in types.values()
    ]
    after = _FIRST_KEY
    while True:
        # A column nothing indexes is read whole; the worker's budget bounds it.
        await allow_long_statements(session)
        rows = (
            await session.execute(
                select_rows,
                {
                    "organization_id": organization_id,
                    "after": after,
                    "needle": f"%{urn}%",
                    "batch": _BATCH_SIZE,
                },
            )
        ).all()
        changed: list[dict[str, Any]] = []
        for key, *values in rows:
            renamed = [
                None if value is None else rewrite(value, urn)
                for rewrite, value in zip(rewrites, values, strict=True)
            ]
            if renamed != values:
                changed.append({
                    "key": key,
                    **{f"value_{index}": value for index, value in enumerate(renamed)},
                })
        if changed:
            await session.execute(update_row, changed)
        await session.commit()
        if changed:
            yield [row["key"] for row in changed]
        if len(rows) < _BATCH_SIZE:
            return
        after = rows[-1][0]


async def relabel_content[Content: SQLModel](
    session: AsyncSession,
    organization_id: UUID,
    user_id: UUID,
    model: type[Content],
    refresh: Callable[[Content], Awaitable[object]],
) -> None:
    """For content whose search document or cache quotes the text; ``refresh`` renews that copy.
    The row is renamed already, so no later run repeats a refresh that fails here.
    """
    async for row_ids in relabel_table(session, organization_id, user_id, str(model.__tablename__)):
        for row_id in row_ids:
            row = await session.get(model, row_id, populate_existing=True)
            # Trashed content has no search document, and restoring it indexes it again.
            if row is None or getattr(row, "is_deleted", False):
                continue
            try:
                await refresh(row)
            except Exception:
                logger.opt(exception=True).warning(
                    "A copy of renamed content kept an erased name",
                    table=str(model.__tablename__),
                    row_id=str(row_id),
                )


def relabel_text(value: str, urn: str) -> str:
    return replace_mention_label(value, urn, ERASED_DISPLAY_NAME)


def relabel_strings(value: Any, urn: str) -> Any:
    """Every string inside a decoded JSON value, keys excluded."""
    if isinstance(value, str):
        return replace_mention_label(value, urn, ERASED_DISPLAY_NAME)
    if isinstance(value, list):
        return [relabel_strings(item, urn) for item in value]
    if isinstance(value, dict):
        return {key: relabel_strings(item, urn) for key, item in value.items()}
    return value


def relabel_cut_preview(content: str, limit: int, urn: str) -> str | None:
    """The preview ``content[:limit]`` without the name, when the cut falls inside a mention of
    ``urn``. Such a preview keeps the label but not the whole URN that says whose name it is.
    """
    for mention in MENTION_PATTERN.finditer(content):
        if mention.group(2) == urn and mention.start() < limit < mention.end():
            before = replace_mention_label(content[: mention.start()], urn, ERASED_DISPLAY_NAME)
            nameless = replace_mention_label(mention.group(0), urn, ERASED_DISPLAY_NAME)
            return before + nameless[: limit - mention.start()]
    return None


async def stage_preview_relabel(
    session: AsyncSession, organization_id: UUID, source_urn: str, *, previous: str, renamed: str
) -> None:
    """Notifications about ``source_urn`` that quote ``previous`` quote ``renamed`` instead; the
    caller commits it with the text the preview was cut from.
    """
    for notice in (Notification, NotificationEmailDelivery):
        await session.execute(
            update(notice)
            .where(
                notice.organization_id == organization_id,
                notice.source_urn == source_urn,
                notice.body == previous,
            )
            .values(body=renamed)
            .execution_options(synchronize_session=False)
        )


def _relabel_json(value: str, urn: str) -> str:
    try:
        document = loads(value)
    except JSONDecodeError:
        return value
    renamed = relabel_strings(document, urn)
    return value if renamed == document else dumps_str(renamed)


async def _column_types(session: AsyncSession, table: str) -> dict[str, str]:
    rows = await session.execute(
        text(
            "SELECT attname, format_type(atttypid, atttypmod) FROM pg_attribute "
            "WHERE attrelid = CAST(:table AS regclass) AND attname = ANY(:columns)"
        ).bindparams(bindparam("table", type_=Text()), bindparam("columns", type_=ARRAY(Text()))),
        {"table": table, "columns": list(columns_with_mentions(table))},
    )
    return {column: column_type for column, column_type in rows.all()}


def _statements(table: str, types: dict[str, str]) -> tuple[TextClause, TextClause]:
    """Table and column names come from the code-owned manifest, never from input.

    Values are cast to the exact column type, which cuts text the longer name pushed over its
    limit instead of refusing the row.
    """
    key = row_key(table)
    selected = ", ".join(f'"{column}"::text' for column in types)
    mentioned = " OR ".join(f'"{column}"::text LIKE :needle' for column in types)
    assignments = ", ".join(
        f'"{column}" = CAST(:value_{index} AS {column_type})'
        for index, (column, column_type) in enumerate(types.items())
    )
    select_rows = text(
        f'SELECT "{key}", {selected} FROM "{table}" '
        f'WHERE {organization_scope(table)} AND "{key}" > :after AND ({mentioned}) '
        f'ORDER BY "{key}" LIMIT :batch FOR NO KEY UPDATE'
    ).bindparams(
        bindparam("organization_id", type_=Uuid()),
        bindparam("after", type_=Uuid()),
        bindparam("needle", type_=Text()),
    )
    update_row = text(f'UPDATE "{table}" SET {assignments} WHERE "{key}" = :key').bindparams(
        bindparam("key", type_=Uuid()),
        *(bindparam(f"value_{index}", type_=Text()) for index in range(len(types))),
    )
    return select_rows, update_row
