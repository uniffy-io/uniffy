"""Access lines written without a loguru record match the loguru output and yield to it."""

from __future__ import annotations

import logging
import re
import sys
from collections.abc import Callable, Iterator
from datetime import datetime
from functools import partial
from types import SimpleNamespace

import pytest
from loguru import logger

from uniffy.core.json_codec import loads
from uniffy.infrastructure.observability import logger as observability_logger
from uniffy.infrastructure.observability.config import LoggingConfig, LogLevel
from uniffy.infrastructure.observability.logger import AccessLog, configure_logging

MESSAGE = 'access /api/files/{id}/[a]<b> "q" \\ ü'
FIELDS = {"user_id": "user 1", "agent": "<x> {y} [z]", "duration_ms": 3, "http": "1.1"}


def _stdlib_state() -> list[tuple[logging.Logger, list[logging.Handler], bool, int]]:
    loggers = [logging.getLogger()] + [
        each
        for each in logging.Logger.manager.loggerDict.values()
        if isinstance(each, logging.Logger)
    ]
    return [(each, each.handlers[:], each.propagate, each.level) for each in loggers]


@pytest.fixture
def configure() -> Iterator[Callable[..., None]]:
    saved = _stdlib_state()

    def apply(kind: str, level: LogLevel = LogLevel.INFO) -> None:
        configure_logging(
            LoggingConfig(
                app_name="uniffy",
                app_version="test",
                console_log_type=kind,
                console_log_level=level,
            )
        )

    yield apply
    for each, handlers, propagate, level in saved:
        each.handlers, each.propagate = handlers, propagate
        each.setLevel(level)
    logger.remove()
    logger.add(sys.stderr)
    logger.configure(patcher=None)
    observability_logger._install_fast_info(None)


def _emit(write: Callable[..., None]) -> None:
    write(MESSAGE, **FIELDS)


def _fast_only(component: str) -> Callable[..., None]:
    def refuse(*_args: object, **_fields: object) -> None:
        raise AssertionError("took the loguru path")

    access = AccessLog(component)
    access._fallback = SimpleNamespace(info=refuse)
    return access.info


def _through_loguru(component: str) -> Callable[..., None]:
    return partial(logger.bind(component=component).info, "{}")


def test_json_line_matches_loguru(configure, capsys) -> None:
    configure("json")
    capsys.readouterr()

    _emit(_fast_only("transport.http"))
    _emit(_through_loguru("transport.http"))

    fast, slow = (loads(line) for line in capsys.readouterr().err.splitlines())
    fast_time, slow_time = (
        datetime.fromisoformat(fast.pop("time")),
        datetime.fromisoformat(slow.pop("time")),
    )
    assert fast_time.utcoffset() == slow_time.utcoffset()
    assert abs((slow_time - fast_time).total_seconds()) < 1
    assert list(fast.items()) == list(slow.items())
    assert fast["msg"] == MESSAGE
    assert fast["func"] == "_emit"


def test_console_line_matches_loguru_and_prints_the_text_as_is(configure, capsys) -> None:
    configure("console")
    capsys.readouterr()

    _emit(_fast_only("transport.http"))
    _emit(_through_loguru("transport.http"))

    fast, slow = (
        re.sub(r"INFO\[[^\]]*\]", "INFO[]", line) for line in capsys.readouterr().out.splitlines()
    )
    assert fast == slow
    assert MESSAGE in fast
    assert 'agent\x1b[0m="<x> {y} [z]"' in fast


def test_a_sink_added_after_configuration_still_sees_every_line(configure, capsys) -> None:
    configure("json")
    capsys.readouterr()
    seen: list[str] = []
    sink = logger.add(lambda message: seen.append(message.record["message"]), level="INFO")
    try:
        AccessLog("transport.rpc").info(MESSAGE, **FIELDS)
    finally:
        logger.remove(sink)

    assert seen == [MESSAGE]
    assert loads(capsys.readouterr().err)["msg"] == MESSAGE


def test_contextualized_fields_are_kept(configure, capsys) -> None:
    configure("json")
    capsys.readouterr()

    with logger.contextualize(request_id="r-1"):
        AccessLog("transport.rpc").info("access a.v1.A/B", user_id="u")

    assert loads(capsys.readouterr().err)["request_id"] == "r-1"


def test_json_info_lines_follow_the_configured_level(configure, capsys) -> None:
    configure("json", LogLevel.WARNING)
    capsys.readouterr()

    AccessLog("transport.rpc").info("access a.v1.A/B", user_id="u")

    assert capsys.readouterr().err == ""


@pytest.mark.parametrize("nanos", [123_456_789, 0, 999_999_999])
def test_timestamp_text_matches_str_of_a_local_datetime(monkeypatch, nanos: int) -> None:
    second = 1_765_000_000
    monkeypatch.setattr(observability_logger, "_clock_second", (-1, "", ""))
    monkeypatch.setattr(
        observability_logger, "time", SimpleNamespace(time_ns=lambda: second * 10**9 + nanos)
    )
    expected = datetime.fromtimestamp(second).astimezone().replace(microsecond=nanos // 1000)

    assert observability_logger._local_time_text() == str(expected)
