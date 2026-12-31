"""Seed the organization scale lab, or drive simulated members against it.

python -m uniffy.scripts.org_scale seed --owner-email admin@uniffy.io --size large
python -m uniffy.scripts.org_scale profile --member 1
python -m uniffy.scripts.org_scale load --members 200 --duration 300 --report /tmp/load.json
"""

import argparse
import asyncio
from collections.abc import Coroutine
from pathlib import Path
from typing import Any

from uniffy.core import env
from uniffy.scripts.org_scale.load import LoadPlan, run_load
from uniffy.scripts.org_scale.profile import run_profile
from uniffy.scripts.org_scale.seed import lab_slug, seed
from uniffy.scripts.org_scale.sizes import Size


def _seed(args: argparse.Namespace) -> Coroutine[Any, Any, None]:
    return seed(owner_email=args.owner_email, size=Size(args.size), seed_value=args.seed)


def _load(args: argparse.Namespace) -> Coroutine[Any, Any, None]:
    return run_load(
        LoadPlan(
            slug=lab_slug(Size(args.size)),
            members=args.members,
            duration_seconds=args.duration,
            ramp_seconds=args.ramp,
            think_seconds=args.think,
            base_url=args.base_url,
            streams=not args.no_streams,
            report=Path(args.report) if args.report else None,
        )
    )


def _profile(args: argparse.Namespace) -> Coroutine[Any, Any, None]:
    return run_profile(lab_slug(Size(args.size)), args.member)


def _require_development() -> None:
    # The lab adds thousands of passwordless members and simulator sessions.
    environment = env.text("UNIFFY_ENVIRONMENT", "production").strip().lower()
    if environment != "development":  # noqa: PLR2004
        raise SystemExit(
            f"org_scale refuses UNIFFY_ENVIRONMENT={environment!r}; it runs on development only"
        )


def main() -> None:
    parser = argparse.ArgumentParser(prog="python -m uniffy.scripts.org_scale")
    commands = parser.add_subparsers(required=True)

    seeding = commands.add_parser("seed", help="create and fill the lab organization")
    seeding.add_argument("--owner-email", required=True, help="existing user to own the lab")
    seeding.add_argument("--size", choices=[size.value for size in Size], default=Size.LARGE)
    seeding.add_argument("--seed", type=int, default=20_261_216, help="random seed")
    seeding.set_defaults(run=_seed)

    loading = commands.add_parser("load", help="drive simulated members against the backend")
    loading.add_argument("--size", choices=[size.value for size in Size], default=Size.LARGE)
    loading.add_argument("--members", type=int, default=100, help="simulated members online")
    loading.add_argument("--duration", type=float, default=300, help="seconds, ramp included")
    loading.add_argument("--ramp", type=float, default=60, help="seconds to bring members online")
    loading.add_argument("--think", type=float, default=30, help="mean seconds between clicks")
    loading.add_argument("--base-url", default="http://localhost:8000")
    loading.add_argument("--no-streams", action="store_true", help="skip the two held streams")
    loading.add_argument("--report", help="write the JSON report here")
    loading.set_defaults(run=_load)

    profiling = commands.add_parser("profile", help="count statements per RPC in process")
    profiling.add_argument("--size", choices=[size.value for size in Size], default=Size.LARGE)
    profiling.add_argument("--member", type=int, help="lab member number; default the owner")
    profiling.set_defaults(run=_profile)

    args = parser.parse_args()
    _require_development()
    asyncio.run(args.run(args))


if __name__ == "__main__":
    main()
