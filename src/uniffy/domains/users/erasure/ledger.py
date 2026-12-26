"""A record of account deletions kept outside the database, so a restored backup undoes none.

It holds opaque ids, dates and the person's choice, and nothing that identifies anyone. Only the
worker reads and writes it: a request must never wait for object storage.
"""

from dataclasses import dataclass
from datetime import UTC, datetime
from enum import StrEnum
from typing import Any
from uuid import UUID

from loguru import logger

from uniffy.core.json_codec import JSONDecodeError, dumps_bytes, loads
from uniffy.core.models.login.account_deletion import AccountDeletion, AccountDeletionOrigin
from uniffy.core.storage import ObjectNotFoundError, ObjectStorage

logger = logger.bind(component="users.erasure.ledger")

_ENTRY_SUFFIX = ".json"
_AUTHORED_KEY = "delete_authored_content"


class LedgerShelf(StrEnum):
    """One object per entry, so recording one never rewrites the others."""

    # Keyed by account.
    ERASED = "system/account-erasures/"
    # Keyed by request; an entry leaves once the request is settled.
    OPEN = "system/account-deletions/open/"
    CANCELLED = "system/account-deletions/cancelled/"
    HELD = "system/account-deletions/held/"


@dataclass(frozen=True, slots=True)
class Ledger:
    """Which entries exist, read from the key names alone: one listing per thousand entries."""

    erased_accounts: frozenset[UUID]
    open_requests: frozenset[UUID]
    cancelled_requests: frozenset[UUID]
    held_requests: frozenset[UUID]


@dataclass(frozen=True, slots=True)
class LostRequest:
    deletion_id: UUID
    user_id: UUID
    requested_by_user_id: UUID
    origin: AccountDeletionOrigin
    requested_at: datetime
    scheduled_for: datetime
    delete_authored_content: bool


def _key(shelf: LedgerShelf, entry_id: UUID) -> str:
    return f"{shelf}{entry_id}{_ENTRY_SUFFIX}"


async def _entries(storage: ObjectStorage, shelf: LedgerShelf) -> frozenset[UUID]:
    found: set[UUID] = set()
    async for key in storage.iter_keys(shelf):
        try:
            found.add(UUID(key.removeprefix(shelf).removesuffix(_ENTRY_SUFFIX)))
        except ValueError:
            logger.warning("unexpected object in the account deletion ledger", key=key)
    return frozenset(found)


async def _read(storage: ObjectStorage, shelf: LedgerShelf, entry_id: UUID) -> dict[str, Any] | None:
    """None for an entry that is missing or makes no sense; an unreachable store raises."""
    try:
        entry = loads(await storage.download_bytes(_key(shelf, entry_id)))
    except ObjectNotFoundError:
        return None
    except JSONDecodeError:
        entry = None
    if not isinstance(entry, dict):
        logger.warning(
            "unreadable entry in the account deletion ledger", shelf=shelf.name, id=str(entry_id)
        )
        return None
    return entry


async def _exists(storage: ObjectStorage, shelf: LedgerShelf, entry_id: UUID) -> bool:
    """A damaged entry still says that something happened."""
    try:
        await storage.download_bytes(_key(shelf, entry_id))
    except ObjectNotFoundError:
        return False
    return True


async def _write(
    storage: ObjectStorage, shelf: LedgerShelf, entry_id: UUID, entry: dict[str, Any]
) -> None:
    """Writing the same entry again is harmless, so repeated runs need no lock."""
    await storage.upload_bytes(
        _key(shelf, entry_id), dumps_bytes(entry), content_type="application/json"
    )


async def read_ledger(storage: ObjectStorage) -> Ledger:
    return Ledger(
        erased_accounts=await _entries(storage, LedgerShelf.ERASED),
        open_requests=await _entries(storage, LedgerShelf.OPEN),
        cancelled_requests=await _entries(storage, LedgerShelf.CANCELLED),
        held_requests=await _entries(storage, LedgerShelf.HELD),
    )


async def record_erasure(
    storage: ObjectStorage,
    user_id: UUID,
    *,
    delete_authored_content: bool,
    erased_at: datetime | None = None,
) -> None:
    await _write(
        storage,
        LedgerShelf.ERASED,
        user_id,
        {
            "user_id": str(user_id),
            "erased_at": (erased_at or datetime.now(UTC)).isoformat(),
            _AUTHORED_KEY: delete_authored_content,
        },
    )


async def recorded_authored_choice(storage: ObjectStorage, user_id: UUID) -> bool:
    """The person's choice to have their own messages removed, for an account that came back."""
    entry = await _read(storage, LedgerShelf.ERASED, user_id)
    return bool(entry and entry.get(_AUTHORED_KEY, False))


async def record_request(storage: ObjectStorage, deletion: AccountDeletion) -> None:
    await _write(
        storage,
        LedgerShelf.OPEN,
        deletion.id,
        {
            "user_id": str(deletion.user_id),
            "requested_by_user_id": str(deletion.requested_by_user_id),
            "origin": deletion.origin.value,
            "requested_at": deletion.requested_at.isoformat(),
            "scheduled_for": deletion.scheduled_for.isoformat(),
            _AUTHORED_KEY: deletion.delete_authored_content,
        },
    )


async def read_request(storage: ObjectStorage, deletion_id: UUID) -> LostRequest | None:
    entry = await _read(storage, LedgerShelf.OPEN, deletion_id)
    if entry is None:
        return None
    try:
        return LostRequest(
            deletion_id=deletion_id,
            user_id=UUID(entry["user_id"]),
            requested_by_user_id=UUID(entry["requested_by_user_id"]),
            origin=AccountDeletionOrigin(entry["origin"]),
            requested_at=datetime.fromisoformat(entry["requested_at"]),
            scheduled_for=datetime.fromisoformat(entry["scheduled_for"]),
            delete_authored_content=bool(entry[_AUTHORED_KEY]),
        )
    except KeyError, TypeError, ValueError:
        logger.warning("incomplete request in the account deletion ledger", id=str(deletion_id))
        return None


async def forget_request(storage: ObjectStorage, deletion_id: UUID) -> None:
    await storage.delete_object(_key(LedgerShelf.OPEN, deletion_id))


async def record_hold(storage: ObjectStorage, deletion_id: UUID, *, held_at: datetime) -> None:
    """Without the reason an operator wrote, because that names people."""
    await _write(storage, LedgerShelf.HELD, deletion_id, {"held_at": held_at.isoformat()})


async def forget_hold(storage: ObjectStorage, deletion_id: UUID) -> None:
    await storage.delete_object(_key(LedgerShelf.HELD, deletion_id))


async def record_cancellation(
    storage: ObjectStorage, deletion_id: UUID, *, cancelled_at: datetime | None
) -> None:
    await _write(
        storage,
        LedgerShelf.CANCELLED,
        deletion_id,
        {"cancelled_at": (cancelled_at or datetime.now(UTC)).isoformat()},
    )


async def was_cancelled(storage: ObjectStorage, deletion_id: UUID, *, user_id: UUID) -> bool:
    """Whether the ledger knows this request was withdrawn, although the database does not.

    An account erased since then was deleted by a later request, which the cancellation of an
    earlier one must not undo. An unreachable store raises: without an answer nothing may start.
    """
    return await _exists(storage, LedgerShelf.CANCELLED, deletion_id) and not await _exists(
        storage, LedgerShelf.ERASED, user_id
    )
