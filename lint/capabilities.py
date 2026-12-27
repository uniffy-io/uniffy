from __future__ import annotations

import argparse
import ast
import re
import sys
import tokenize
from dataclasses import dataclass
from pathlib import Path

TY_IGNORE = re.compile(r"(?<!\w)ty\s*:\s*ignore(?:\b|\[)")
LOG_METHODS = frozenset({
    "trace",
    "debug",
    "info",
    "success",
    "warning",
    "error",
    "critical",
    "exception",
    "log",
})
# Exact names, so `access_log` (an AccessLog that never formats its message) stays out.
LOGGER_NAMES = frozenset({"logger", "log", "_logger"})
LOGGER_CHAIN_METHODS = frozenset({"bind", "opt", "patch"})
VENDORED_PACKAGE = ("uniffy", "vendor")
JOB_PACKAGES = frozenset({"jobs", "workers"})
BROAD_EXCEPTIONS = frozenset({"Exception", "BaseException"})


@dataclass(frozen=True, order=True)
class Violation:
    path: Path
    line: int
    column: int
    message: str


def python_files(paths: list[Path]) -> list[Path]:
    files: set[Path] = set()
    for path in paths:
        if path.is_file() and path.suffix == ".py":
            files.add(path)
        elif path.is_dir():
            files.update(candidate for candidate in path.rglob("*.py") if candidate.is_file())
    return sorted(files)


def is_vendored(path: Path) -> bool:
    parts = path.parts
    return any(
        parts[index : index + len(VENDORED_PACKAGE)] == VENDORED_PACKAGE
        for index in range(len(parts))
    )


def is_job_code(path: Path) -> bool:
    if "tests" in path.parts or is_vendored(path):
        return False
    return path.stem == "jobs" or not JOB_PACKAGES.isdisjoint(path.parts[:-1])


def is_logger(node: ast.expr) -> bool:
    while (
        isinstance(node, ast.Call)
        and isinstance(node.func, ast.Attribute)
        and node.func.attr in LOGGER_CHAIN_METHODS
    ):
        node = node.func.value
    if isinstance(node, ast.Name):
        return node.id in LOGGER_NAMES
    return isinstance(node, ast.Attribute) and node.attr in LOGGER_NAMES


def formatted_log_message(node: ast.Call) -> ast.expr | None:
    """Loguru runs `str.format` on a message once the call has arguments, so a `{` raises."""
    if not (
        isinstance(node.func, ast.Attribute)
        and node.func.attr in LOG_METHODS
        and is_logger(node.func.value)
    ):
        return None
    message_index = 1 if node.func.attr == "log" else 0
    if len(node.args) <= message_index:
        return None
    if len(node.args) == message_index + 1 and not node.keywords:
        return None
    message = node.args[message_index]
    if isinstance(message, ast.Constant) and isinstance(message.value, str):
        return None
    return message


def logs_traceback(node: ast.Call) -> bool:
    if not (isinstance(node.func, ast.Attribute) and is_logger(node.func.value)):
        return False
    if node.func.attr == "exception":
        return True
    return node.func.attr == "opt" and any(keyword.arg == "exception" for keyword in node.keywords)


def drops_failure_cause(node: ast.ExceptHandler) -> bool:
    """A job has no caller to tell, so a cause its broad handler drops is gone for good."""
    caught = node.type.elts if isinstance(node.type, ast.Tuple) else [node.type]
    if not any(
        kind is None or (isinstance(kind, ast.Name) and kind.id in BROAD_EXCEPTIONS)
        for kind in caught
    ):
        return False
    for child in (inner for statement in node.body for inner in ast.walk(statement)):
        if isinstance(child, ast.Raise):
            return False
        if node.name and isinstance(child, ast.Name) and child.id == node.name:
            return False
        if isinstance(child, ast.Call) and logs_traceback(child):
            return False
    return True


def inspect_file(path: Path) -> list[Violation]:
    with tokenize.open(path) as source_file:
        source = source_file.read()

    violations: list[Violation] = []
    for token in tokenize.generate_tokens(iter(source.splitlines(keepends=True)).__next__):
        if token.type == tokenize.COMMENT and TY_IGNORE.search(token.string):
            violations.append(
                Violation(
                    path=path,
                    line=token.start[0],
                    column=token.start[1] + 1,
                    message="ty ignore comments are forbidden",
                )
            )

    try:
        tree = ast.parse(source, filename=str(path))
    except SyntaxError:
        return violations

    check_log_messages = not is_vendored(path)
    check_job_failures = is_job_code(path)
    for node in ast.walk(tree):
        if isinstance(node, ast.ImportFrom) and node.module in {"typing", "typing_extensions"}:
            if any(alias.name == "no_type_check" for alias in node.names):
                violations.append(
                    Violation(
                        path=path,
                        line=node.lineno,
                        column=node.col_offset + 1,
                        message="no_type_check is forbidden",
                    )
                )
        elif isinstance(node, ast.Attribute) and node.attr == "no_type_check":
            violations.append(
                Violation(
                    path=path,
                    line=node.lineno,
                    column=node.col_offset + 1,
                    message="no_type_check is forbidden",
                )
            )
        elif check_job_failures and isinstance(node, ast.ExceptHandler):
            if drops_failure_cause(node):
                violations.append(
                    Violation(
                        path=path,
                        line=node.lineno,
                        column=node.col_offset + 1,
                        message="a broad except in job code must log, use or re-raise the exception",
                    )
                )
        elif check_log_messages and isinstance(node, ast.Call):
            message = formatted_log_message(node)
            if message is not None:
                violations.append(
                    Violation(
                        path=path,
                        line=message.lineno,
                        column=message.col_offset + 1,
                        message="log message must be a string literal when arguments are passed",
                    )
                )

    return violations


def inspect_paths(paths: list[Path]) -> list[Violation]:
    return sorted(
        violation for path in python_files(paths) for violation in inspect_file(path)
    )


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("paths", nargs="+", type=Path)
    args = parser.parse_args()

    violations = inspect_paths(args.paths)
    for violation in violations:
        print(
            f"{violation.path}:{violation.line}:{violation.column}: "
            f"{violation.message}",
            file=sys.stderr,
        )
    return 1 if violations else 0


if __name__ == "__main__":
    raise SystemExit(main())
