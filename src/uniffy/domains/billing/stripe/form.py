"""Stripe's form encoding, where nesting is spelled with brackets."""

import hashlib
from collections.abc import Mapping
from typing import Any
from urllib.parse import urlencode

_DIGEST_LENGTH = 16


def flatten_form(values: Mapping[str, Any]) -> dict[str, str]:
    """`{"items": [{"price": "p"}]}` becomes `{"items[0][price]": "p"}`; None is dropped."""
    flat: dict[str, str] = {}
    for key, value in values.items():
        _flatten(flat, key, value)
    return flat


def form_digest(values: Mapping[str, Any]) -> str:
    """Part of an idempotency key whose body can change: Stripe refuses a replayed key that
    arrives with a different body.
    """
    encoded = urlencode(sorted(flatten_form(values).items())).encode()
    return hashlib.sha256(encoded).hexdigest()[:_DIGEST_LENGTH]


def _flatten(flat: dict[str, str], key: str, value: Any) -> None:
    if value is None:
        return
    if isinstance(value, Mapping):
        for name, item in value.items():
            _flatten(flat, f"{key}[{name}]", item)
    elif isinstance(value, list | tuple):
        for index, item in enumerate(value):
            _flatten(flat, f"{key}[{index}]", item)
    elif isinstance(value, bool):
        flat[key] = "true" if value else "false"
    elif isinstance(value, int | str):
        flat[key] = str(value)
    else:
        raise TypeError(f"{key}: unsupported form value {type(value).__name__}")
