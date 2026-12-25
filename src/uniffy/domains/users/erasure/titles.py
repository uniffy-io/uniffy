"""Remove the titles of destroyed private items from the audit trail."""

from uuid import UUID

from sqlalchemy import Uuid, bindparam, text
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.audit.actions import Action
from uniffy.core.models.audit.event import AuditResourceType
from uniffy.core.users.erasure import ERASURE_AUDIT_REASON
from uniffy.infrastructure.database.session import allow_long_statements

_DESTRUCTIONS = (
    Action.NOTE_PERMANENTLY_DELETED,
    Action.FILE_PERMANENTLY_DELETED,
    Action.PROJECT_PERMANENTLY_DELETED,
    Action.TASK_PERMANENTLY_DELETED,
    Action.CALENDAR_DELETED,
    Action.CALENDAR_EVENT_PERMANENTLY_DELETED,
    Action.ROOM_DELETED,
    Action.CHAT_CHANNEL_DELETED,
)
_TITLE_KEYS = ("title", "filename", "name", "slug")
_BATCH_SIZE = 500
_SMALLEST_ID = UUID(int=0)

# A meeting colleagues were told about was never private, so its title stays.
_DESTROYED = text(
    """
    SELECT id, organization_id, resource_type, resource_id
    FROM audit_events
    WHERE id > :after
      AND actor_user_id = :user_id
      AND action = ANY(CAST(:destructions AS text[]))
      AND details ->> 'reason' = :erasure
      AND details ->> 'attendees_told' IS DISTINCT FROM 'true'
    ORDER BY id
    LIMIT :batch
    """
).bindparams(bindparam("after", type_=Uuid()), bindparam("user_id", type_=Uuid()))

_FORGET = text(
    """
    WITH destroyed AS (
        SELECT * FROM unnest(
            CAST(:organization_ids AS uuid[]),
            CAST(:resource_types AS text[]),
            CAST(:resource_ids AS uuid[])
        ) AS item(organization_id, resource_type, resource_id)
    )
    UPDATE audit_events AS event
    SET details = event.details - CAST(:title_keys AS text[])
    FROM destroyed
    WHERE jsonb_typeof(event.details) = 'object'
      AND event.details ?| CAST(:title_keys AS text[])
      AND event.organization_id = destroyed.organization_id
      AND event.resource_type = destroyed.resource_type
      AND event.resource_id = destroyed.resource_id
    """
)

# Tasks go with their project without a record of their own, and name it in their events.
_FORGET_TASKS = text(
    """
    UPDATE audit_events AS event
    SET details = event.details - CAST(:title_keys AS text[])
    WHERE event.organization_id = ANY(CAST(:organization_ids AS uuid[]))
      AND event.action = ANY(CAST(:task_actions AS text[]))
      AND jsonb_typeof(event.details) = 'object'
      AND event.details ?| CAST(:title_keys AS text[])
      AND event.details ->> 'project_id' = ANY(CAST(:project_ids AS text[]))
    """
)

# An attachment goes with what it hung on and leaves no record. One that somebody deleted on
# purpose has a record, and keeps its name in it.
_FORGET_ATTACHMENTS = text(
    """
    UPDATE audit_events AS event
    SET details = event.details - CAST(:title_keys AS text[])
    WHERE event.actor_user_id = :user_id
      AND event.resource_type = :file
      AND jsonb_typeof(event.details) = 'object'
      AND event.details ?| CAST(:title_keys AS text[])
      AND NOT EXISTS (SELECT 1 FROM files_files AS kept WHERE kept.id = event.resource_id)
      AND NOT EXISTS (
          SELECT 1
          FROM audit_events AS deletion
          WHERE deletion.resource_type = :file
            AND deletion.resource_id = event.resource_id
            AND deletion.action = ANY(CAST(:file_deletions AS text[]))
      )
    """
).bindparams(bindparam("user_id", type_=Uuid()))
_TASK_ACTIONS = tuple(value for name, value in vars(Action).items() if name.startswith("TASK_"))
_FILE_DELETIONS = (Action.FILE_DELETED, Action.FILE_PERMANENTLY_DELETED)


async def forget_destroyed_titles(session: AsyncSession, user_id: UUID) -> None:
    """Nobody else could open these items, and a title can tell as much as its content. The events
    stay with their type, date and id. An item that went to a colleague keeps its title.
    """
    after = _SMALLEST_ID
    while True:
        await allow_long_statements(session)
        destroyed = (
            await session.execute(
                _DESTROYED,
                {
                    "after": after,
                    "user_id": user_id,
                    "destructions": list(_DESTRUCTIONS),
                    "erasure": ERASURE_AUDIT_REASON,
                    "batch": _BATCH_SIZE,
                },
            )
        ).all()
        if not destroyed:
            break
        await _open_audit_log(session)
        await session.execute(
            _FORGET,
            {
                "organization_ids": [row.organization_id for row in destroyed],
                "resource_types": [row.resource_type for row in destroyed],
                "resource_ids": [row.resource_id for row in destroyed],
                "title_keys": list(_TITLE_KEYS),
            },
        )
        projects = [row for row in destroyed if row.resource_type == AuditResourceType.PROJECT]
        if projects:
            await session.execute(
                _FORGET_TASKS,
                {
                    "organization_ids": list({row.organization_id for row in projects}),
                    "project_ids": [str(row.resource_id) for row in projects],
                    "task_actions": list(_TASK_ACTIONS),
                    "title_keys": list(_TITLE_KEYS),
                },
            )
        await session.commit()
        after = destroyed[-1].id
    await allow_long_statements(session)
    await _open_audit_log(session)
    await session.execute(
        _FORGET_ATTACHMENTS,
        {
            "user_id": user_id,
            "file": AuditResourceType.FILE.value,
            "file_deletions": list(_FILE_DELETIONS),
            "title_keys": list(_TITLE_KEYS),
        },
    )
    await session.commit()


async def _open_audit_log(session: AsyncSession) -> None:
    """The log is append-only by trigger; redaction is the one sanctioned edit, under its switch."""
    await session.execute(text("SET LOCAL uniffy.audit_maintenance = 'on'"))
