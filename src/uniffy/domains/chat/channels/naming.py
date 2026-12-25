"""How a conversation's title spells its participants."""

from typing import Any

from sqlalchemy import ColumnElement, false, func

# A direct or group conversation is titled with its participants' names, joined by this.
NAME_SEPARATOR = ", "


def without_name(title: ColumnElement[Any], name: str, stand_in: str) -> ColumnElement[str]:
    """``title`` with ``name`` replaced where it is a whole entry of the list."""
    entries = func.replace(
        func.concat(NAME_SEPARATOR, title, NAME_SEPARATOR),
        f"{NAME_SEPARATOR}{name}{NAME_SEPARATOR}",
        f"{NAME_SEPARATOR}{stand_in}{NAME_SEPARATOR}",
    )
    width = len(NAME_SEPARATOR)
    return func.substr(entries, width + 1, func.length(entries) - 2 * width)


def lists_name(title: ColumnElement[Any], name: str) -> ColumnElement[bool]:
    """``name`` as a whole entry of the list. A name may itself contain the separator."""
    if not name:
        return false()
    return (
        func.strpos(
            func.concat(NAME_SEPARATOR, title, NAME_SEPARATOR),
            f"{NAME_SEPARATOR}{name}{NAME_SEPARATOR}",
        )
        > 0
    )
