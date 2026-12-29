"""The id filter of a list endpoint, for clients that hold ids and need the rows behind them."""

from collections.abc import Sequence
from uuid import UUID

from uniffy.core.errors import ValidationError

MAX_LOOKUP_IDS = 200


def parse_lookup_ids(values: Sequence[str], field: str) -> list[UUID]:
    if len(values) > MAX_LOOKUP_IDS:
        raise ValidationError(field, f"At most {MAX_LOOKUP_IDS} ids per request")
    try:
        return [UUID(value) for value in values]
    except ValueError as exc:
        raise ValidationError(field, "Malformed id") from exc
