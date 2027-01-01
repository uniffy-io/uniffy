"""Typed reads of the environment. Every variable Uniffy owns starts with `UNIFFY_`."""

import os
from collections.abc import Callable
from typing import Final

_ON: Final = frozenset({"1", "true", "yes", "on"})
_OFF: Final = frozenset({"0", "false", "no", "off"})


class EnvironmentValueError(ValueError):
    """A variable holds a value of the wrong type. The message names it and never its value."""


def text(name: str, default: str = "") -> str:
    """An empty value stays empty, because an empty password differs from the default one."""
    return os.environ.get(name, default)


def optional(name: str) -> str | None:
    return text(name).strip() or None


def integer(name: str, default: int) -> int:
    return _parsed(name, default, int, "a whole number")


def number(name: str, default: float) -> float:
    return _parsed(name, default, float, "a number")


def flag(name: str, default: bool) -> bool:
    raw = text(name).strip().lower()
    if not raw:
        return default
    if raw in _ON:
        return True
    if raw in _OFF:
        return False
    raise EnvironmentValueError(f"{name} must be true or false")


def items(name: str) -> tuple[str, ...]:
    return tuple(item.strip() for item in text(name).split(",") if item.strip())


def _parsed[T](name: str, default: T, parse: Callable[[str], T], expected: str) -> T:
    raw = text(name).strip()
    if not raw:
        return default
    try:
        return parse(raw)
    except ValueError:
        raise EnvironmentValueError(f"{name} must be {expected}") from None
