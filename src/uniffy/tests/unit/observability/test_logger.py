from collections.abc import Callable
from datetime import datetime

import pytest
from loguru import logger

from uniffy.core.json_codec import loads
from uniffy.infrastructure.observability.logger import (
    format_debug_log,
    format_error_log,
    format_info_log,
    format_warning_log,
    serialize,
)


def _raise_with_a_local_secret() -> None:
    credential = "-".join(["local", "secret"])
    raise ValueError(f"rejected {{braces}} <tag> after {len(credential)} characters")


def _log_failure(level: str, **sink_options: object) -> list:
    messages: list = []
    handler_id = logger.add(messages.append, level="DEBUG", **sink_options)
    try:
        try:
            _raise_with_a_local_secret()
        except ValueError:
            logger.opt(exception=True).log(level, "job failed")
    finally:
        logger.remove(handler_id)
    return messages


def test_json_log_serializer_handles_loguru_record_types() -> None:
    messages = []
    handler_id = logger.add(messages.append)
    try:
        logger.bind(user_id="user-1", label="København").info("serialized")
    finally:
        logger.remove(handler_id)

    payload = loads(serialize(messages[0].record))

    assert payload["msg"] == "serialized"
    assert payload["user_id"] == "user-1"
    assert payload["label"] == "København"
    assert datetime.fromisoformat(payload["time"]).tzinfo is not None
    assert payload["time"][10] == " "


def test_json_log_carries_the_traceback_text() -> None:
    payload = loads(serialize(_log_failure("WARNING")[0].record))

    assert payload["exc"]["t"] == "ValueError"
    assert "_raise_with_a_local_secret" in payload["exc"]["traceback"]
    assert "ValueError: rejected {braces} <tag>" in payload["exc"]["traceback"]
    assert "local-secret" not in payload["exc"]["traceback"]


@pytest.mark.parametrize(
    ("level", "formatter"),
    [
        ("DEBUG", format_debug_log),
        ("INFO", format_info_log),
        ("WARNING", format_warning_log),
        ("ERROR", format_error_log),
    ],
)
def test_console_log_shows_the_exception_at_every_level(
    level: str, formatter: Callable[[dict], str]
) -> None:
    text = str(_log_failure(level, format=formatter, colorize=False, diagnose=True)[0])

    assert "job failed" in text
    assert "Exception: ValueError: rejected {braces} <tag>" in text
    assert "_raise_with_a_local_secret" in text
    assert "local-secret" not in text
