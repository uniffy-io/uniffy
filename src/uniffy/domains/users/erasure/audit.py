"""Remove what identifies the erased person from the audit trail while keeping the events."""

from typing import Any
from uuid import UUID

from sqlalchemy import Uuid, bindparam, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.audit import email_hash
from uniffy.core.audit.actions import Action
from uniffy.core.models.audit.event import AuditResourceType
from uniffy.core.models.login.organization_member import OrganizationMember
from uniffy.infrastructure.database.session import allow_long_statements

# Keys that audit writers fill with an address.
_ADDRESS_KEYS = (
    "email",
    "email_attempted",
    "target_email",
    "previous_email",
    "new_email",
    "operator_email",
    "recipient",
    "recipient_email",
)
# An unsalted hash of an address confirms that address to anyone who already knows it.
_ADDRESS_HASH_KEYS = ("email_hash", "previous_email_hash", "new_email_hash")
# On an event about the account these two only ever hold one of its own addresses.
_CHANGED_ADDRESS_HASH_KEYS = ("previous_email_hash", "new_email_hash")
# Names of the account an event is about.
_SUBJECT_NAME_KEYS = ("full_name", "username", "user_name")
_ACTOR_NAME_KEY = "actor_name"
# A refused registration names no account; only the address next to it says whose name it is.
_ATTEMPTED_NAME_KEY = "username_attempted"
_ATTEMPTED_ADDRESS_KEY = "email_attempted"
# Free text that a mail server or an operator may have put the address into.
_FREE_TEXT_KEYS = ("error", "reason")
# What an operator wrote about deleting this account names its owner more often than not.
_REASON_KEY = "reason"
_DELETION_ACTIONS = (
    Action.USER_DELETION_REQUESTED,
    Action.USER_DELETION_CANCELLED,
    Action.USER_DELETION_HELD,
    Action.USER_DELETION_RELEASED,
)

# An address the account gave up survives only as its hash, on the event that changed it.
_EARLIER_ADDRESS_HASHES = text(
    """
    SELECT DISTINCT detail.value
    FROM audit_events AS event
    CROSS JOIN LATERAL jsonb_each_text(
        CASE WHEN jsonb_typeof(event.details) = 'object' THEN event.details ELSE '{}' END
    ) AS detail(key, value)
    WHERE event.resource_type = :user_resource
      AND event.resource_id = :user_id
      AND detail.key = ANY(CAST(:changed_hash_keys AS text[]))
    """
).bindparams(bindparam("user_id", type_=Uuid()))

_REDACTED_DETAILS = """
    details = CASE
        WHEN jsonb_typeof(event.details) = 'object' THEN (
            SELECT coalesce(jsonb_object_agg(detail.key, detail.value), '{}'::jsonb)
            FROM jsonb_each(event.details) AS detail(key, value)
            WHERE NOT (
                (
                    detail.key = ANY(CAST(:address_keys AS text[]))
                    AND (
                        (event.resource_type = :user_resource AND event.resource_id = :user_id)
                        OR lower(detail.value #>> '{}') = :email
                        OR (
                            :has_earlier
                            AND encode(
                                sha256(convert_to(lower(btrim(detail.value #>> '{}')), 'UTF8')),
                                'hex'
                            ) = ANY(CAST(:email_hashes AS text[]))
                        )
                    )
                )
                OR (
                    detail.key = ANY(CAST(:hash_keys AS text[]))
                    AND (
                        (event.resource_type = :user_resource AND event.resource_id = :user_id)
                        OR detail.value #>> '{}' = ANY(CAST(:email_hashes AS text[]))
                    )
                )
                OR (
                    detail.key = ANY(CAST(:subject_name_keys AS text[]))
                    AND event.resource_type = :user_resource
                    AND event.resource_id = :user_id
                )
                OR (detail.key = :actor_name_key AND event.actor_user_id = :user_id)
                OR (
                    detail.key = :reason_key
                    AND event.action = ANY(CAST(:deletion_actions AS text[]))
                    AND event.resource_type = :user_resource
                    AND event.resource_id = :user_id
                )
                OR (
                    detail.key = :attempted_name_key
                    AND lower(event.details ->> CAST(:attempted_address_key AS text)) = :email
                )
                OR (
                    detail.key = ANY(CAST(:free_text_keys AS text[]))
                    AND position(:email IN lower(detail.value #>> '{}')) > 0
                )
            )
        )
        ELSE event.details
    END,
    ip_address = CASE
        WHEN event.actor_user_id = :user_id OR event.on_behalf_of_user_id = :user_id THEN NULL
        ELSE event.ip_address
    END,
    user_agent = CASE
        WHEN event.actor_user_id = :user_id OR event.on_behalf_of_user_id = :user_id THEN NULL
        ELSE event.user_agent
    END
"""

# Events by, for or about the account, each found through an index.
_SUBJECT_BATCH = text(
    f"""
    WITH batch AS (
        SELECT id, created_at
        FROM audit_events
        WHERE id > :after
          AND (
              actor_user_id = :user_id
              OR on_behalf_of_user_id = :user_id
              OR (resource_type = :user_resource AND resource_id = :user_id)
          )
        ORDER BY id
        LIMIT :batch
    )
    UPDATE audit_events AS event
    SET {_REDACTED_DETAILS}
    FROM batch
    WHERE event.id = batch.id AND event.created_at = batch.created_at
    RETURNING event.id
    """
).bindparams(bindparam("user_id", type_=Uuid()), bindparam("after", type_=Uuid()))

# PostgreSQL has no max() over uuid, so the window's last id is read by ordering.
_WINDOW_END = text(
    """
    SELECT id FROM (
        SELECT id FROM audit_events WHERE id > :after ORDER BY id LIMIT :window
    ) AS window_rows
    ORDER BY id DESC
    LIMIT 1
    """
).bindparams(bindparam("after", type_=Uuid()))

# Events that only quote the address can sit anywhere in the log, so it is read window by window.
_ADDRESS_WINDOW = text(
    f"""
    UPDATE audit_events AS event
    SET {_REDACTED_DETAILS}
    WHERE event.id > :after
      AND event.id <= :until
      AND (
          :everywhere
          OR event.organization_id IN (
              SELECT organization_id FROM login_organization_members WHERE user_id = :user_id
          )
          OR (:deployment_wide AND event.organization_id IS NULL)
      )
      AND EXISTS (
          SELECT 1
          FROM jsonb_each_text(
              CASE WHEN jsonb_typeof(event.details) = 'object' THEN event.details ELSE '{{}}' END
          ) AS detail(key, value)
          WHERE (
                  detail.key = ANY(CAST(:address_keys AS text[]))
                  AND (
                      lower(detail.value) = :email
                      OR (
                          :has_earlier
                          AND encode(
                              sha256(convert_to(lower(btrim(detail.value)), 'UTF8')), 'hex'
                          ) = ANY(CAST(:email_hashes AS text[]))
                      )
                  )
              )
             OR (
                  detail.key = ANY(CAST(:hash_keys AS text[]))
                  AND detail.value = ANY(CAST(:email_hashes AS text[]))
              )
      )
    """
).bindparams(
    bindparam("user_id", type_=Uuid()),
    bindparam("after", type_=Uuid()),
    bindparam("until", type_=Uuid()),
)

_SMALLEST_ID = UUID(int=0)
_SUBJECT_BATCH_SIZE = 1000
_ADDRESS_WINDOW_SIZE = 20000


async def _maintenance_transaction(session: AsyncSession) -> None:
    await allow_long_statements(session)
    await session.execute(text("SET LOCAL uniffy.audit_maintenance = 'on'"))


async def _belonged_anywhere(session: AsyncSession, user_id: UUID) -> bool:
    membership = select(OrganizationMember.id).where(OrganizationMember.user_id == user_id)
    return (await session.execute(membership.limit(1))).first() is not None


async def redact_audit_trail(
    session: AsyncSession, user_id: UUID, email: str, *, address_verified: bool
) -> int:
    """The log is append-only by trigger; redaction is the one sanctioned edit, under its switch.

    Only what is about the erased person goes. Another person's address on an event the erased
    person performed stays, and so does the address a colleague acted from. An address the
    account used before is found by its hash; free text that quotes one is not. An address nobody
    verified may be someone else's, so it is looked for only in the organizations the account
    belonged to. That goes for every earlier address too, because nothing says whether one was
    verified; beside a verified one it is also looked for in events of no organization. Each
    batch commits on its own and a repeated run changes nothing new, so an interrupted run
    restarts.
    """
    address = email.strip().lower()
    scope = {"user_id": user_id, "user_resource": AuditResourceType.USER.value}
    earlier = set(
        (
            await session.execute(
                _EARLIER_ADDRESS_HASHES,
                {**scope, "changed_hash_keys": list(_CHANGED_ADDRESS_HASH_KEYS)},
            )
        ).scalars()
    )
    current = email_hash(address)
    values = {
        **scope,
        "email": address,
        "email_hashes": sorted(earlier | {current}),
        # Hashing every address in the log is only worth it for an account that changed its own.
        "has_earlier": bool(earlier - {current}),
        "address_keys": list(_ADDRESS_KEYS),
        "hash_keys": list(_ADDRESS_HASH_KEYS),
        "subject_name_keys": list(_SUBJECT_NAME_KEYS),
        "actor_name_key": _ACTOR_NAME_KEY,
        "reason_key": _REASON_KEY,
        "deletion_actions": list(_DELETION_ACTIONS),
        "attempted_name_key": _ATTEMPTED_NAME_KEY,
        "attempted_address_key": _ATTEMPTED_ADDRESS_KEY,
        "free_text_keys": list(_FREE_TEXT_KEYS),
        "deployment_wide": address_verified,
    }
    redacted = await _redact_subject(session, values)
    if address_verified:
        everywhere = {"everywhere": True, "email_hashes": [current], "has_earlier": False}
        redacted += await _redact_address(session, {**values, **everywhere})
    search_nearby = (
        bool(earlier - {current}) if address_verified else await _belonged_anywhere(session, user_id)
    )
    if search_nearby:
        redacted += await _redact_address(session, {**values, "everywhere": False})
    await session.commit()
    return redacted


async def _redact_subject(session: AsyncSession, values: dict[str, Any]) -> int:
    redacted = 0
    after = _SMALLEST_ID
    while True:
        await _maintenance_transaction(session)
        ids = (
            (
                await session.execute(
                    _SUBJECT_BATCH, {**values, "after": after, "batch": _SUBJECT_BATCH_SIZE}
                )
            )
            .scalars()
            .all()
        )
        await session.commit()
        redacted += len(ids)
        if len(ids) < _SUBJECT_BATCH_SIZE:
            return redacted
        after = max(ids)


async def _redact_address(session: AsyncSession, values: dict[str, Any]) -> int:
    redacted = 0
    after = _SMALLEST_ID
    while True:
        until = (
            await session.execute(_WINDOW_END, {"after": after, "window": _ADDRESS_WINDOW_SIZE})
        ).scalar_one_or_none()
        if until is None:
            return redacted
        await _maintenance_transaction(session)
        result = await session.execute(_ADDRESS_WINDOW, {**values, "after": after, "until": until})
        await session.commit()
        redacted += int(result.rowcount or 0)
        after = until
