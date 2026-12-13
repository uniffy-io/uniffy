"""Terms an operator sets for one organization on top of its plan: extras and a seat range."""

from dataclasses import dataclass
from datetime import datetime
from typing import Any
from uuid import UUID

from uniffy.core.errors import ValidationError
from uniffy.core.models.billing import BillingAccount
from uniffy.domains.billing.catalog import PlanTermsError, SeatRange, require_seat_range

MAX_EXTRA_MEMBERS = 100_000
MAX_EXTRA_STORAGE_GIB = 1_048_576


@dataclass(frozen=True, slots=True)
class SpecialTerms:
    extra_members: int | None
    extra_storage_gib: int | None
    seat_range: SeatRange | None
    # None means no end date.
    until: datetime | None


@dataclass(frozen=True, slots=True)
class SpecialTermsRecord:
    """The terms in force with the operator fields that never reach the tenant."""

    terms: SpecialTerms
    reason: str
    set_at: datetime | None


def special_terms(account: BillingAccount | None, now: datetime) -> SpecialTerms | None:
    """None when no term is set or they ended."""
    record = special_terms_record(account, now)
    return record.terms if record is not None else None


def special_terms_record(account: BillingAccount | None, now: datetime) -> SpecialTermsRecord | None:
    terms = stored_special_terms(account) if account is not None else None
    if account is None or terms is None or (terms.until is not None and terms.until <= now):
        return None
    return SpecialTermsRecord(
        terms=terms, reason=account.special_reason or "", set_at=account.special_set_at
    )


def special_terms_input(
    *,
    extra_members: int | None,
    extra_storage_gib: int | None,
    min_seats: int | None,
    max_seats: int | None,
    until: datetime | None,
) -> SpecialTerms:
    if (min_seats is None) != (max_seats is None):
        raise ValidationError(
            "min_seats", "Set both the minimum and the maximum number of seats, or neither."
        )
    seat_range = None
    if min_seats is not None and max_seats is not None:
        seat_range = SeatRange(min_seats, max_seats)
    return SpecialTerms(
        extra_members=extra_members,
        extra_storage_gib=extra_storage_gib,
        seat_range=seat_range,
        until=until,
    )


def validate_special_terms(terms: SpecialTerms, now: datetime) -> None:
    if terms.extra_members is None and terms.extra_storage_gib is None and terms.seat_range is None:
        raise ValidationError("special_terms", "Set extra members, extra storage or a seat range.")
    if terms.extra_members is not None:
        if terms.extra_members < 0:
            raise ValidationError("extra_members", "Extra members cannot be negative.")
        if terms.extra_members > MAX_EXTRA_MEMBERS:
            raise ValidationError(
                "extra_members", f"Extra members can be at most {MAX_EXTRA_MEMBERS:,}."
            )
    if terms.extra_storage_gib is not None:
        if terms.extra_storage_gib < 0:
            raise ValidationError("extra_storage_gib", "Extra storage cannot be negative.")
        if terms.extra_storage_gib > MAX_EXTRA_STORAGE_GIB:
            raise ValidationError(
                "extra_storage_gib",
                f"Extra storage can be at most {MAX_EXTRA_STORAGE_GIB:,} GiB.",
            )
    if terms.seat_range is not None:
        try:
            require_seat_range(terms.seat_range.min_seats, terms.seat_range.max_seats)
        except PlanTermsError as exc:
            raise ValidationError(exc.field, str(exc)) from None
    if terms.until is not None and terms.until <= now:
        raise ValidationError("until", "Special terms must end in the future.")


def set_special_terms(
    account: BillingAccount,
    terms: SpecialTerms,
    *,
    reason: str,
    actor_user_id: UUID,
    now: datetime,
) -> None:
    """Replaces whatever special terms the account held."""
    account.special_extra_members = terms.extra_members
    account.special_extra_storage_gib = terms.extra_storage_gib
    account.special_min_seats = terms.seat_range.min_seats if terms.seat_range else None
    account.special_max_seats = terms.seat_range.max_seats if terms.seat_range else None
    account.special_until = terms.until
    account.special_reason = reason
    account.special_set_by_user_id = actor_user_id
    account.special_set_at = now
    account.updated_at = now


def clear_special_terms(account: BillingAccount, now: datetime) -> None:
    account.special_extra_members = None
    account.special_extra_storage_gib = None
    account.special_min_seats = None
    account.special_max_seats = None
    account.special_until = None
    account.special_reason = None
    account.special_set_by_user_id = None
    account.special_set_at = None
    account.updated_at = now


def special_details(terms: SpecialTerms) -> dict[str, Any]:
    """The audit details every special terms row carries; the reason goes on separately."""
    return {
        "extra_members": terms.extra_members,
        "extra_storage_gib": terms.extra_storage_gib,
        "min_seats": terms.seat_range.min_seats if terms.seat_range else None,
        "max_seats": terms.seat_range.max_seats if terms.seat_range else None,
        "until": terms.until.isoformat() if terms.until is not None else None,
    }


def stored_special_terms(account: BillingAccount) -> SpecialTerms | None:
    """What the row holds, ended or not; None when nothing is set."""
    if not _any_set(account):
        return None
    seat_range = None
    if account.special_min_seats is not None and account.special_max_seats is not None:
        seat_range = SeatRange(account.special_min_seats, account.special_max_seats)
    return SpecialTerms(
        extra_members=account.special_extra_members,
        extra_storage_gib=account.special_extra_storage_gib,
        seat_range=seat_range,
        until=account.special_until,
    )


def _any_set(account: BillingAccount) -> bool:
    return any(
        value is not None
        for value in (
            account.special_extra_members,
            account.special_extra_storage_gib,
            account.special_min_seats,
            account.special_max_seats,
        )
    )
