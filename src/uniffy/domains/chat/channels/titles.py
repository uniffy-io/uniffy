"""Bring the copies of a conversation's title in line with the one it has now.

A direct or group conversation is titled with its participants' names, and calls, notifications
and audit events keep the title they saw. Each copy carries the conversation's id, so replacing
it with the current title can only remove people who are gone from it. A group that became a
channel has a name of its own by now, which people who left must not learn from an old copy, so
there only the person's entry in the copied list changes.
"""

from collections.abc import Sequence
from uuid import UUID

from sqlalchemy import Text, TextClause, Uuid, bindparam, text
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.audit.actions import Action
from uniffy.core.models.audit.event import AuditResourceType
from uniffy.core.users.erasure import ERASED_DISPLAY_NAME
from uniffy.domains.calls.erasure import retitle_conversation_calls
from uniffy.domains.chat.access import PERSONAL_CHANNEL_TYPES
from uniffy.domains.chat.channels.naming import NAME_SEPARATOR
from uniffy.infrastructure.database.session import allow_long_statements

_BATCH_SIZE = 1000
_NOTICE_TABLES = ("notifications", "notification_email_deliveries")
# Titles on these events are the conversation's name at the time.
_TITLED_EVENTS = (
    Action.CHAT_CHANNEL_CREATED,
    Action.CHAT_CHANNEL_UPDATED,
    Action.CHAT_CHANNEL_ARCHIVED,
    Action.CHAT_CHANNEL_UNARCHIVED,
    Action.CHAT_CHANNEL_DELETED,
)

# The separator on both ends matches a name as a whole entry of the list.
_LISTS_NAME = """
    (:name <> '' AND strpos(
        concat(CAST(:separator AS text), {title}, CAST(:separator AS text)),
        concat(CAST(:separator AS text), CAST(:name AS text), CAST(:separator AS text))
    ) > 0)
"""
_WITHOUT_NAME = """
    replace(
        concat(CAST(:separator AS text), {title}, CAST(:separator AS text)),
        concat(CAST(:separator AS text), CAST(:name AS text), CAST(:separator AS text)),
        concat(CAST(:separator AS text), CAST(:erased_name AS text), CAST(:separator AS text))
    )
"""
# A conversation that no longer exists had nobody left in it. One the person took no part in is
# touched only when its copy lists somebody of that name whom its own title does not list.
_IS_THEIRS = f"""
    (
        channel.id IS NULL
        OR channel.id = ANY(:conversation_ids)
        OR ({{title}} <> channel.name AND {_LISTS_NAME})
    )
"""


def _notice_statement(table: str) -> TextClause:
    frozen = "notice.notification_metadata ->> 'channel_name'"
    return _bound(
        f"""
        WITH outdated AS (
            SELECT notice.id, settled.title
            FROM "{table}" AS notice
            LEFT JOIN chat_channels AS channel
              ON channel.id::text = notice.notification_metadata ->> 'channel_id'
             AND channel.organization_id = :organization_id
            CROSS JOIN LATERAL (
                SELECT {_WITHOUT_NAME.format(title=frozen)} AS entries
            ) AS relabelled
            CROSS JOIN LATERAL (
                SELECT CASE
                    WHEN channel.id IS NULL THEN CAST(:erased_name AS text)
                    WHEN channel.channel_type::text = ANY(:personal_types) THEN channel.name
                    ELSE substr(
                        relabelled.entries,
                        length(CAST(:separator AS text)) + 1,
                        length(relabelled.entries) - 2 * length(CAST(:separator AS text))
                    )
                END AS title
            ) AS settled
            WHERE notice.organization_id = :organization_id
              AND notice.notification_metadata ->> 'channel_type' = ANY(:personal_types)
              AND {frozen} <> settled.title
              AND {_IS_THEIRS.format(title=frozen)}
            LIMIT :batch
        )
        UPDATE "{table}" AS notice
        SET title = left(replace(notice.title, {frozen}, outdated.title), 500),
            notification_metadata = jsonb_set(
                notice.notification_metadata, '{{channel_name}}', to_jsonb(outdated.title)
            )
        FROM outdated
        WHERE notice.id = outdated.id
        """
    )


def _bound(statement: str) -> TextClause:
    return text(statement).bindparams(
        bindparam("organization_id", type_=Uuid()),
        bindparam("conversation_ids", type_=ARRAY(Uuid())),
        bindparam("personal_types", type_=ARRAY(Text())),
        bindparam("name", type_=Text()),
    )


_AUDITED_TITLE = "event.details ->> 'name'"
# An archived event records no channel type, so the channel itself says what it is, and once that
# is gone too only the name can.
_AUDITED_TYPE = "coalesce(event.details ->> 'channel_type', channel.channel_type::text)"
_AUDIT_STATEMENT = _bound(
    f"""
    WITH titled AS (
        SELECT event.id, event.created_at
        FROM audit_events AS event
        LEFT JOIN chat_channels AS channel ON channel.id = event.resource_id
        WHERE event.organization_id = :organization_id
          AND event.action = ANY(:titled_events)
          AND event.resource_type = :chat_resource
          AND jsonb_exists(event.details, 'name')
          AND (
              {_AUDITED_TYPE} = ANY(:personal_types)
              OR ({_AUDITED_TYPE} IS NULL AND {_LISTS_NAME.format(title=_AUDITED_TITLE)})
          )
          AND {_IS_THEIRS.format(title=_AUDITED_TITLE)}
        LIMIT :batch
    )
    UPDATE audit_events AS event
    SET details = event.details - 'name'
    FROM titled
    WHERE event.id = titled.id AND event.created_at = titled.created_at
    """
).bindparams(bindparam("titled_events", type_=ARRAY(Text())))


async def forget_copied_titles(
    session: AsyncSession, organization_id: UUID, *, name: str, conversation_ids: Sequence[UUID]
) -> None:
    """Expects every conversation of the person to carry its settled title already.

    ``conversation_ids`` are those they took part in; a copy in any other conversation counts
    only when its title lists ``name``. Commits per batch, and a repeated run finds nothing left.
    """
    await retitle_conversation_calls(
        session, organization_id, name=name, conversation_ids=conversation_ids
    )
    scope = {
        "organization_id": organization_id,
        "conversation_ids": list(conversation_ids),
        "personal_types": sorted(channel_type.value for channel_type in PERSONAL_CHANNEL_TYPES),
        "name": name,
        "separator": NAME_SEPARATOR,
        "batch": _BATCH_SIZE,
    }
    for table in _NOTICE_TABLES:
        await _repeat(
            session, _notice_statement(table), scope | {"erased_name": ERASED_DISPLAY_NAME}
        )
    await _repeat(
        session,
        _AUDIT_STATEMENT,
        scope
        | {
            "titled_events": list(_TITLED_EVENTS),
            "chat_resource": AuditResourceType.CHAT.value,
        },
        audit=True,
    )


async def _repeat(
    session: AsyncSession, statement: TextClause, values: dict[str, object], *, audit: bool = False
) -> None:
    while True:
        await allow_long_statements(session)
        if audit:
            # The log is append-only by trigger; redaction is the one sanctioned edit.
            await session.execute(text("SET LOCAL uniffy.audit_maintenance = 'on'"))
        changed = (await session.execute(statement, values)).rowcount
        await session.commit()
        if not changed:
            return
