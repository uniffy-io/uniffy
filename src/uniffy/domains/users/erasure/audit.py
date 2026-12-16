"""Remove what identifies the erased person from the audit trail while keeping the events."""

from uuid import UUID

from sqlalchemy import Uuid, bindparam, text
from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.audit import email_hash
from uniffy.core.models.audit.event import AuditResourceType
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
# Free text that a mail server or an operator may have put the address into.
_FREE_TEXT_KEYS = ("error", "reason")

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

_REDACTION = text(
    """
    UPDATE audit_events AS event
    SET details = CASE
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
    WHERE event.actor_user_id = :user_id
       OR event.on_behalf_of_user_id = :user_id
       OR (event.resource_type = :user_resource AND event.resource_id = :user_id)
       OR EXISTS (
            SELECT 1
            FROM jsonb_each_text(
                CASE WHEN jsonb_typeof(event.details) = 'object' THEN event.details ELSE '{}' END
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
).bindparams(bindparam("user_id", type_=Uuid()))


async def stage_audit_redaction(session: AsyncSession, user_id: UUID, email: str) -> int:
    """The log is append-only by trigger; redaction is the one sanctioned edit, under its switch.

    Only what is about the erased person goes. Another person's address on an event the erased
    person performed stays, and so does the address a colleague acted from. An address the
    account used before is found by its hash; free text that quotes one is not.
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
    # Rows that only name the address can sit in any partition, so every one is read.
    await allow_long_statements(session)
    await session.execute(text("SET LOCAL uniffy.audit_maintenance = 'on'"))
    result = await session.execute(
        _REDACTION,
        {
            **scope,
            "email": address,
            "email_hashes": sorted(earlier | {current}),
            # Hashing every address in the log is only worth it for an account that changed its own.
            "has_earlier": bool(earlier - {current}),
            "address_keys": list(_ADDRESS_KEYS),
            "hash_keys": list(_ADDRESS_HASH_KEYS),
            "subject_name_keys": list(_SUBJECT_NAME_KEYS),
            "actor_name_key": _ACTOR_NAME_KEY,
            "free_text_keys": list(_FREE_TEXT_KEYS),
        },
    )
    return int(result.rowcount or 0)
