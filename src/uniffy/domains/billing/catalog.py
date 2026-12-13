"""Plan identity and the terms each plan ships with, read once from `data/billing/plans.json`."""

from dataclasses import dataclass
from pathlib import Path
from typing import Any

from uniffy.core.data_files import DATA_DIR
from uniffy.core.json_codec import loads
from uniffy.core.models.billing import BillingPlan

GIB = 1024**3
# Stripe's ceiling for a price in minor units; it also keeps amounts inside the integer columns.
MAX_UNIT_AMOUNT = 99_999_999
# Raises stick to every organization on a plan, so a typo here would be permanent. The bounds
# also keep the largest pooled quota, seats times storage plus extras, inside a bigint.
MAX_STORAGE_GIB = 65_536
MAX_SEATS = 100_000
MAX_MEMBER_CAP = 100_000

_PLANS_PATH = DATA_DIR / "billing" / "plans.json"
_SCHEMA_VERSION = 1


class PlanTermsError(ValueError):
    """Terms that break a bound; `field` names the offending term."""

    def __init__(self, field: str, message: str) -> None:
        self.field = field
        super().__init__(message)


def format_amount(minor_units: int, currency: str) -> str:
    return f"{minor_units / 100:,.2f} {currency.upper()}"


def require_unit_amount(unit_amount: int | None, *, currency: str) -> None:
    if unit_amount is None or unit_amount <= 0:
        raise PlanTermsError("unit_amount", "Enter a price above zero.")
    if unit_amount > MAX_UNIT_AMOUNT:
        raise PlanTermsError(
            "unit_amount",
            f"A price can be at most {format_amount(MAX_UNIT_AMOUNT, currency)} per seat.",
        )


def require_seat_range(min_seats: int, max_seats: int) -> None:
    if min_seats < 1:
        raise PlanTermsError("min_seats", "The minimum must be at least 1 seat.")
    if min_seats > MAX_SEATS:
        raise PlanTermsError("min_seats", f"The minimum can be at most {MAX_SEATS:,} seats.")
    if max_seats > MAX_SEATS:
        raise PlanTermsError("max_seats", f"The maximum can be at most {MAX_SEATS:,} seats.")
    if min_seats > max_seats:
        raise PlanTermsError("min_seats", "The minimum cannot be above the maximum.")


@dataclass(frozen=True, slots=True)
class SeatRange:
    min_seats: int
    max_seats: int

    def __contains__(self, seats: object) -> bool:
        return isinstance(seats, int) and self.min_seats <= seats <= self.max_seats


@dataclass(frozen=True, slots=True)
class PlanTerms:
    """One version of a plan's editable terms. A per seat plan sets the price and seat range,
    a plan that is not sets the member cap.
    """

    unit_amount: int | None
    min_seats: int | None
    max_seats: int | None
    member_cap: int | None
    storage_gib: int
    storage_per_seat: bool

    @property
    def seat_range(self) -> SeatRange | None:
        if self.min_seats is None or self.max_seats is None:
            return None
        return SeatRange(self.min_seats, self.max_seats)

    def max_members(self, seats: int | None) -> int:
        if self.member_cap is not None:
            return self.member_cap
        return seats or 0

    def storage_quota_bytes(self, seats: int | None) -> int:
        multiplier = (seats or 0) if self.storage_per_seat else 1
        return self.storage_gib * GIB * multiplier

    def billed_seats(self, seats: int | None, floor: int | None = None) -> int | None:
        """A per seat plan bills at least its minimum, or `floor` when an operator set one;
        None on a plan not sold per seat.
        """
        if self.seat_range is None:
            return None
        return max(seats or 0, floor if floor is not None else self.seat_range.min_seats)

    def caps(self, seats: int | None, floor: int | None = None) -> tuple[int, int]:
        """Members and storage bytes at the seats this version bills for."""
        billed = self.billed_seats(seats, floor)
        return self.max_members(billed), self.storage_quota_bytes(billed)


@dataclass(frozen=True, slots=True)
class PlanSpec:
    """What a plan is; never edited at runtime. `defaults` seed its first stored terms version."""

    plan: BillingPlan
    # Lower case plan id, also the `Organization.plan` label.
    id: str
    name: str
    self_serve: bool
    lookup_key: str | None
    sold_per_seat: bool
    defaults: PlanTerms


@dataclass(frozen=True, slots=True)
class BillingCatalog:
    currency: str
    interval: str
    tax_code: str
    # Lowest tier first; the order ranks the plans.
    plans: tuple[PlanSpec, ...]

    def plan(self, plan: BillingPlan) -> PlanSpec:
        return next(spec for spec in self.plans if spec.plan == plan)

    def by_lookup_key(self, lookup_key: str) -> PlanSpec | None:
        return next((spec for spec in self.plans if spec.lookup_key == lookup_key), None)

    def rank(self, plan: BillingPlan) -> int:
        return next(rank for rank, spec in enumerate(self.plans) if spec.plan == plan)

    @property
    def self_serve(self) -> tuple[PlanSpec, ...]:
        return tuple(spec for spec in self.plans if spec.self_serve)

    @property
    def paid(self) -> tuple[PlanSpec, ...]:
        return tuple(spec for spec in self.plans if spec.sold_per_seat)

    @property
    def lookup_keys(self) -> tuple[str, ...]:
        return tuple(spec.lookup_key for spec in self.plans if spec.lookup_key is not None)


def validate_plan_terms(spec: PlanSpec, terms: PlanTerms, *, currency: str) -> None:
    """The bounds every terms version of the plan must meet, shipped or published."""
    storage = "Storage per seat" if terms.storage_per_seat else "Storage"
    if terms.storage_gib < 0:
        raise PlanTermsError("storage_gib", f"{storage} cannot be negative.")
    if terms.storage_gib > MAX_STORAGE_GIB:
        raise PlanTermsError("storage_gib", f"{storage} can be at most {MAX_STORAGE_GIB:,} GiB.")
    if spec.sold_per_seat:
        require_unit_amount(terms.unit_amount, currency=currency)
        if terms.min_seats is None or terms.max_seats is None:
            raise PlanTermsError(
                "min_seats", f"{spec.name} needs a minimum and a maximum number of seats."
            )
        require_seat_range(terms.min_seats, terms.max_seats)
        if terms.member_cap is not None:
            raise PlanTermsError(
                "member_cap", f"{spec.name} is sold per seat and has no member cap."
            )
        return
    if terms.unit_amount is not None:
        raise PlanTermsError("unit_amount", f"{spec.name} has no price.")
    if terms.min_seats is not None or terms.max_seats is not None:
        raise PlanTermsError("min_seats", f"{spec.name} has no seat range.")
    if terms.member_cap is None or terms.member_cap < 1:
        raise PlanTermsError("member_cap", f"{spec.name} needs a member cap of at least 1.")
    if terms.member_cap > MAX_MEMBER_CAP:
        raise PlanTermsError(
            "member_cap", f"The member cap can be at most {MAX_MEMBER_CAP:,} members."
        )
    if terms.storage_per_seat:
        raise PlanTermsError("storage_per_seat", f"{spec.name} is not sold per seat.")


def raises_a_cap(before: PlanTerms, after: PlanTerms) -> bool:
    """True when some organization gets more members or storage under `after` than under
    `before` at the same seats, each version billing at least its own minimum, or both an
    operator's minimum. A lower minimum or a higher maximum alone raises nothing.
    """
    minimums = {terms.seat_range.min_seats for terms in (before, after) if terms.seat_range}
    # Caps are linear in the seats between minimums, so these seat counts cover every case.
    for seats in {1, MAX_SEATS, *minimums}:
        for floor in (None, seats):
            members, storage = after.caps(seats, floor)
            held_members, held_storage = before.caps(seats, floor)
            if members > held_members or storage > held_storage:
                return True
    return False


def plan_below_free(terms_by_plan: dict[BillingPlan, PlanTerms]) -> BillingPlan | None:
    """A paid plan that at its smallest size gives less than Free, so moving off Free would
    shrink an organization; None when every paid plan clears Free.
    """
    free = terms_by_plan[BillingPlan.FREE]
    floor_members = free.max_members(None)
    floor_storage = free.storage_quota_bytes(None)
    for plan, terms in terms_by_plan.items():
        if terms.member_cap is not None:
            continue
        if (
            terms.max_members(terms.min_seats) < floor_members
            or terms.storage_quota_bytes(terms.min_seats) < floor_storage
        ):
            return plan
    return None


def load_billing_catalog(path: Path = _PLANS_PATH) -> BillingCatalog:
    """Raises on any malformed entry so a bad edit fails at import, never at checkout."""
    raw = loads(path.read_bytes())
    if raw.get("schema_version") != _SCHEMA_VERSION:
        raise ValueError(f"{path.name}: unsupported schema_version")
    currency = _text(raw, "currency")
    plans = tuple(_parse_plan(entry, currency) for entry in raw["plans"])
    declared = [spec.plan for spec in plans]
    if sorted(declared) != sorted(BillingPlan):
        raise ValueError(f"{path.name}: every billing plan must appear exactly once")
    below = plan_below_free({spec.plan: spec.defaults for spec in plans})
    if below is not None:
        raise ValueError(
            f"{path.name}: plan {below.value.lower()!r} at its minimum gives less than the free plan"
        )
    return BillingCatalog(
        currency=currency,
        interval=_text(raw, "interval"),
        tax_code=_text(raw, "tax_code"),
        plans=plans,
    )


def _parse_plan(entry: dict[str, Any], currency: str) -> PlanSpec:
    plan_id = _text(entry, "id")
    if plan_id != plan_id.lower():
        raise ValueError(f"plan id {plan_id!r} must be lower case")
    member_cap = None if entry["member_cap"] is None else _count(entry, "member_cap")
    sold_per_seat = member_cap is None
    spec = PlanSpec(
        plan=BillingPlan[plan_id.upper()],
        id=plan_id,
        name=_text(entry, "name"),
        self_serve=_flag(entry, "self_serve"),
        lookup_key=None if entry["lookup_key"] is None else _text(entry, "lookup_key"),
        sold_per_seat=sold_per_seat,
        defaults=PlanTerms(
            unit_amount=_count(entry, "unit_amount") if sold_per_seat else None,
            min_seats=_count(entry, "min_seats") if sold_per_seat else None,
            max_seats=_count(entry, "max_seats") if sold_per_seat else None,
            member_cap=member_cap,
            storage_gib=_count(entry, "storage_gib"),
            storage_per_seat=_flag(entry, "storage_per_seat"),
        ),
    )
    if spec.sold_per_seat == (spec.lookup_key is None):
        raise ValueError(f"plan {plan_id!r}: a price lookup key goes with per seat sale")
    if spec.self_serve and not spec.sold_per_seat:
        raise ValueError(f"plan {plan_id!r}: only a per seat plan can be self serve")
    try:
        validate_plan_terms(spec, spec.defaults, currency=currency)
    except PlanTermsError as exc:
        raise ValueError(f"plan {plan_id!r}: {exc}") from None
    return spec


def _text(entry: dict[str, Any], key: str) -> str:
    value = entry[key]
    if not isinstance(value, str) or not value:
        raise ValueError(f"{key!r} must be a non-empty string")
    return value


def _count(entry: dict[str, Any], key: str) -> int:
    value = entry[key]
    if not isinstance(value, int) or isinstance(value, bool) or value < 0:
        raise ValueError(f"{key!r} must be a non-negative integer")
    return value


def _flag(entry: dict[str, Any], key: str) -> bool:
    value = entry[key]
    if not isinstance(value, bool):
        raise ValueError(f"{key!r} must be a boolean")
    return value


BILLING_CATALOG = load_billing_catalog()
# The `Organization.plan` label every organization starts on.
FREE_PLAN_ID = BILLING_CATALOG.plan(BillingPlan.FREE).id
