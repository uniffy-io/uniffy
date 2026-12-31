"""Every setting is read in one way, carries our prefix and is documented in .env.example."""

import ast
import re
from collections.abc import Iterator
from pathlib import Path

import uniffy

PACKAGE = Path(uniffy.__file__).parent
ROOT = PACKAGE.parents[1]
COMPOSE = ROOT / ".docker" / "compose"
DEV_SERVER = ROOT / "src" / "ui" / "vite.config.ts"

# Migrations are frozen, `vendor` is third party code, and the metrics directory is a variable of
# prometheus_client that only the process itself can set. The demo seeder raises its own limits.
_OUTSIDE = {"migrations", "tests", "vendor"}
_DIRECT_READERS = {
    "core/env.py",
    "infrastructure/observability/bootstrap.py",
    "infrastructure/observability/prometheus.py",
    "scripts/demo_company/__main__.py",
}
_NAME = re.compile(r"UNIFFY_[A-Z0-9_]*[A-Z0-9]")
_ENTRY = re.compile(r"^#? ?(UNIFFY_[A-Z0-9_]+)=", re.M)


def modules() -> Iterator[tuple[str, ast.Module]]:
    for path in sorted(PACKAGE.rglob("*.py")):
        name = path.relative_to(PACKAGE)
        if name.parts[0] not in _OUTSIDE:
            yield name.as_posix(), ast.parse(path.read_text())


def touches_environment(tree: ast.Module) -> bool:
    for node in ast.walk(tree):
        if isinstance(node, ast.Attribute) and isinstance(node.value, ast.Name):
            if node.value.id == "os" and node.attr in {"environ", "environb", "getenv"}:
                return True
        if isinstance(node, ast.ImportFrom) and node.module == "os":
            if {alias.name for alias in node.names} & {"environ", "environb", "getenv"}:
                return True
    return False


def variables_in_code() -> dict[str, str]:
    """Each name that is a whole string literal, with one module that holds it."""
    return {
        node.value: name
        for name, tree in modules()
        for node in ast.walk(tree)
        if isinstance(node, ast.Constant)
        and isinstance(node.value, str)
        and _NAME.fullmatch(node.value)
    }


def documented() -> set[str]:
    return set(_ENTRY.findall((ROOT / ".env.example").read_text()))


def test_only_the_environment_module_reads_the_environment() -> None:
    readers = {name for name, tree in modules() if touches_environment(tree)}
    assert readers == _DIRECT_READERS


def test_every_variable_in_the_code_is_documented() -> None:
    missing = {
        name: module for name, module in variables_in_code().items() if name not in documented()
    }
    assert missing == {}


def test_every_documented_variable_is_used() -> None:
    used = set(variables_in_code())
    # The demo content names the provider key of each agent.
    for source in (*COMPOSE.glob("*.yaml"), *PACKAGE.glob("scripts/**/*.json"), DEV_SERVER):
        used.update(_NAME.findall(source.read_text()))
    assert documented() - used == set()
