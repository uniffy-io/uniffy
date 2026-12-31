"""Seed the files scale lab, or print plans of the files queries in it.

python -m uniffy.scripts.files_scale seed --owner-email admin@uniffy.io
python -m uniffy.scripts.files_scale explain --as-email admin@uniffy.io --plans
"""

import argparse
import asyncio
from collections.abc import Coroutine
from typing import Any

from uniffy.core import env
from uniffy.scripts.files_scale.explain import explain
from uniffy.scripts.files_scale.seed import seed


def _seed(args: argparse.Namespace) -> Coroutine[Any, Any, None]:
    return seed(
        owner_email=args.owner_email,
        file_count=args.files,
        seed_value=args.seed,
        reset=args.reset,
    )


def _explain(args: argparse.Namespace) -> Coroutine[Any, Any, None]:
    return explain(
        actor_email=args.as_email,
        deep_rows=args.deep_rows,
        runs=args.runs,
        print_plans=args.plans,
        only=args.only,
    )


def _require_development() -> None:
    # The lab adds passwordless members and file rows without stored bytes, so it never
    # runs where people work.
    environment = env.text("UNIFFY_ENVIRONMENT", "production").strip().lower()
    if environment != "development":  # noqa: PLR2004
        raise SystemExit(
            f"files_scale refuses UNIFFY_ENVIRONMENT={environment!r}; it runs on development only"
        )


def main() -> None:
    parser = argparse.ArgumentParser(prog="python -m uniffy.scripts.files_scale")
    commands = parser.add_subparsers(required=True)

    seeding = commands.add_parser("seed", help="create and fill the lab organization")
    seeding.add_argument("--owner-email", required=True, help="existing user to own the lab")
    seeding.add_argument("--files", type=int, default=50_000)
    seeding.add_argument("--seed", type=int, default=20_261_213, help="random seed")
    seeding.add_argument("--reset", action="store_true", help="replace earlier seeded content")
    seeding.set_defaults(run=_seed)

    explaining = commands.add_parser("explain", help="EXPLAIN ANALYZE the files queries")
    explaining.add_argument("--as-email", required=True, help="lab member to run them as")
    explaining.add_argument("--deep-rows", type=int, default=20_000)
    explaining.add_argument("--runs", type=int, default=3)
    explaining.add_argument("--plans", action="store_true", help="print every SQL and plan")
    explaining.add_argument("--only", help="run only cases whose name contains this")
    explaining.set_defaults(run=_explain)

    args = parser.parse_args()
    _require_development()
    if getattr(args, "files", 1) < 1:
        parser.error("--files must be at least 1")
    asyncio.run(args.run(args))


if __name__ == "__main__":
    main()
