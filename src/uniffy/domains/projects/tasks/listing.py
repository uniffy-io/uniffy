"""Shape of a task listing (scope, filter, sort) and the position its cursor carries."""

import base64
import hashlib
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from decimal import Decimal, InvalidOperation
from typing import Any
from uuid import UUID

from sqlalchemy import (
    ColumnElement,
    DateTime,
    Integer,
    Numeric,
    Row,
    Select,
    String,
    and_,
    literal,
    or_,
    tuple_,
)
from uniffy_proto.projects.v1.projects_pb import TaskFilterGroup, TaskSort

from uniffy.core.errors import StaleCursorError, ValidationError
from uniffy.core.json_codec import OPTION_SORT_KEYS, dumps_bytes, loads
from uniffy.core.models.projects.task import Task
from uniffy.core.types import ContentRole
from uniffy.domains.projects.tasks.sorting import MANUAL_ORDER, SortKey

DEFAULT_PAGE_SIZE = 200
MAX_PAGE_SIZE = 500
# Counts stop one row past this, so a huge project costs a bounded scan.
COUNT_CAP = 10_000

_INT32 = 2**31
_NUL = "\x00"


@dataclass(frozen=True, slots=True)
class TaskListing:
    """``task_filter`` and ``sort`` follow a saved view's rules; ``view`` names a saved view, by id
    or name, whose filter and sort apply where those are None. ``time_zone`` is the caller's
    clock, used when their profile names no usable zone.
    """

    project_id: UUID
    include_deleted: bool = False
    parent_id: UUID | None = None
    task_filter: TaskFilterGroup | None = None
    sort: Sequence[TaskSort] | None = None
    view: str | None = None
    time_zone: str | None = None

    def fingerprint(self, user_id: UUID, organization_id: UUID) -> str:
        """Names the caller too, since a filter can say "me"."""
        shape = {
            "organization": str(organization_id),
            "user": str(user_id),
            "project": str(self.project_id),
            "deleted": self.include_deleted,
            "parent": str(self.parent_id) if self.parent_id else None,
            "filter": self.task_filter.to_binary().hex() if self.task_filter else "",
            "sort": [key.to_binary().hex() for key in self.sort or ()],
            "view": self.view,
            "zone": self.time_zone,
        }
        return hashlib.sha256(dumps_bytes(shape, option=OPTION_SORT_KEYS)).hexdigest()[:24]


@dataclass(frozen=True, slots=True)
class TaskQuery:
    """An access checked task query, not yet ordered or paged."""

    query: Select[tuple[Task]]
    # Before the manual order, which always breaks ties.
    keys: tuple[SortKey, ...]
    user_role: ContentRole | None

    def ordered(self) -> Select[tuple[Task]]:
        return self.query.order_by(*(key.order() for key in (*self.keys, *MANUAL_ORDER)))


@dataclass(frozen=True, slots=True)
class TaskPage:
    tasks: list[Task]
    user_role: ContentRole | None = None
    next_cursor: str | None = None
    total_count: int | None = None
    total_count_capped: bool = False


def encode_position(row: Row, keys: Sequence[SortKey], fingerprint: str) -> str:
    """The row a page ended on; its key values follow the task in ``row``."""
    task = row[0]
    payload = {
        "f": fingerprint,
        "k": [_to_json(value) for value in row[1 : len(keys) + 1]],
        "o": [task.sort_order, task.number, str(task.id)],
    }
    return base64.urlsafe_b64encode(dumps_bytes(payload)).decode("ascii").rstrip("=")


def rows_after(token: str, keys: Sequence[SortKey], fingerprint: str) -> ColumnElement[bool]:
    """Rows strictly past the position, in an order that puts empty values last."""
    try:
        padding = "=" * (-len(token) % 4)
        data = loads(base64.urlsafe_b64decode((token + padding).encode("ascii")))
        issued_for, raw_values = data["f"], list(data["k"])
        sort_order, number, row_id = data["o"]
        manual = (_integer(sort_order), _integer(number), UUID(row_id))
    except (ValueError, KeyError, TypeError, AttributeError) as exc:
        raise ValidationError("cursor", "Malformed pagination cursor") from exc
    # A sort field deleted between two pages drops its key, so the position no longer fits.
    if issued_for != fingerprint or len(raw_values) != len(keys):
        raise StaleCursorError("cursor")

    later: list[ColumnElement[bool]] = []
    tied: list[ColumnElement[bool]] = []
    for key, raw in zip(keys, raw_values, strict=True):
        empty = key.value.is_(None)
        if raw is None:
            tied.append(empty)
            continue
        bound = _bound(key, raw)
        beyond = key.value < bound if key.descending else key.value > bound
        later.append(and_(*tied, or_(beyond, empty)))
        tied.append(key.value == bound)
    later.append(
        and_(
            *tied,
            tuple_(*(key.value for key in MANUAL_ORDER)) > tuple_(*(literal(v) for v in manual)),
        )
    )
    return or_(*later)


def _to_json(value: object) -> str | int | None:
    if value is None or isinstance(value, (str, int)):
        return value
    if isinstance(value, datetime):
        return value.isoformat()
    if isinstance(value, Decimal):
        return str(value)
    raise TypeError(f"Unsupported sort value: {type(value).__name__}")


def _bound(key: SortKey, raw: object) -> ColumnElement:
    """A client can edit a cursor, so a value must fit its key before it reaches PostgreSQL."""
    try:
        if isinstance(key.value.type, Integer):
            return literal(_integer(raw), Integer)
        if not isinstance(raw, str) or _NUL in raw:
            raise TypeError("not text")
        if isinstance(key.value.type, DateTime):
            return literal(datetime.fromisoformat(raw).astimezone(UTC), DateTime(timezone=True))
        if isinstance(key.value.type, Numeric):
            number = Decimal(raw)
            if not number.is_finite():
                raise ValueError("not a finite number")
            return literal(number, Numeric)
        return literal(raw, String)
    except (ValueError, TypeError, OverflowError, InvalidOperation) as exc:
        raise ValidationError("cursor", "Malformed pagination cursor") from exc


def _integer(raw: Any) -> int:
    if isinstance(raw, bool) or not isinstance(raw, int) or not -_INT32 <= raw < _INT32:
        raise ValueError("not a 32-bit number")
    return raw
