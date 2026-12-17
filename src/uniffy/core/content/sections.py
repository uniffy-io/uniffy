"""Sidebar sections of content as the client's ``bucketForContent`` places them."""

from collections.abc import Iterable
from enum import StrEnum
from typing import Any, assert_never
from uuid import UUID

from sqlalchemy import Uuid, any_, func, or_
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.sql import Select

from uniffy.core.types import AccessMode

_UUID_ARRAY = ARRAY(Uuid())
_NOT_OPEN_TO_ORG = tuple(mode for mode in AccessMode if mode != AccessMode.OPEN_TO_ORG)


class ContentSection(StrEnum):
    PERSONAL = "personal"
    SHARED = "shared"
    ORGANIZATION = "organization"


def reported_mode_condition(
    access_mode_column: Any,
    modes: Iterable[AccessMode],
    default_mode: AccessMode,
) -> Any:
    """Rows whose reported access mode is in ``modes``, a NULL row mode reporting ``default_mode``.

    The default is resolved once per request, so the planner estimates plain column tests
    instead of a per-row ``coalesce`` over the defaults table.
    """
    wanted = sorted(set(modes), key=lambda mode: mode.value)
    stored = access_mode_column == wanted[0] if len(wanted) == 1 else access_mode_column.in_(wanted)
    if default_mode in wanted:
        return or_(stored, access_mode_column.is_(None))
    # A NULL row mode compares to NULL here and drops out, so this must never be negated.
    return stored


def section_condition(
    section: ContentSection,
    *,
    id_column: Any,
    owner_id_column: Any,
    access_mode_column: Any,
    user_id: UUID,
    default_mode: AccessMode,
    granted_ids: Select,
) -> Any:
    """Rows of ``section``; the caller still applies the access filter.

    Someone else's row that is not open to the organization is visible only through a grant,
    so naming ``granted_ids`` in the shared section keeps its rows and starts the read there.
    """
    match section:
        case ContentSection.ORGANIZATION:
            return reported_mode_condition(
                access_mode_column, (AccessMode.OPEN_TO_ORG,), default_mode
            )
        case ContentSection.PERSONAL:
            return (owner_id_column == user_id) & reported_mode_condition(
                access_mode_column, _NOT_OPEN_TO_ORG, default_mode
            )
        case ContentSection.SHARED:
            # An array rather than IN: the planner then probes the primary key once per grant
            # instead of scanning every private row in the organization for a hash semi-join.
            granted = func.array(granted_ids.scalar_subquery(), type_=_UUID_ARRAY)
            return (
                (owner_id_column != user_id)
                & reported_mode_condition(access_mode_column, _NOT_OPEN_TO_ORG, default_mode)
                & (id_column == any_(granted))
            )
        case _:
            assert_never(section)
