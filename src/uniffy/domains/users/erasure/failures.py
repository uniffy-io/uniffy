"""Describe an error for the log without its text, which can quote the person's data."""

import traceback

_MAX_CAUSES = 5


def failure_fields(error: BaseException) -> dict[str, str]:
    """The kinds of error down to the first cause, and where the last one was raised."""
    kinds: list[str] = []
    cause: BaseException | None = error
    while cause is not None and len(kinds) < _MAX_CAUSES:
        kinds.append(type(cause).__name__)
        cause = cause.__cause__ or cause.__context__
    return {
        "error_type": " from ".join(kinds),
        "trace": "".join(traceback.format_tb(error.__traceback__)),
    }
