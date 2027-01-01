"""List organizations whose caps do not match their billing plan or that miss the Free limit's
creation row, and stage both with --apply.
"""

import argparse
import asyncio
import sys

from dotenv import load_dotenv

from uniffy.domains.billing.backfill import (
    CapsDrift,
    MissingOrgCreation,
    backfill_org_creation,
    backfill_organization_caps,
    find_caps_drift,
    find_missing_org_creations,
)
from uniffy.domains.billing.catalog import GIB
from uniffy.domains.billing.config import BillingConfigError, load_billing_config
from uniffy.infrastructure.database import close_db, init_db, open_session

_UNITS = (("TiB", 1024 * GIB), ("GiB", GIB), ("MiB", 1024**2), ("KiB", 1024))


def parser() -> argparse.ArgumentParser:
    root = argparse.ArgumentParser(description=__doc__)
    root.add_argument(
        "--apply",
        action="store_true",
        help="stage caps and creation rows, one transaction per organization (default: dry run)",
    )
    root.add_argument("--operator", default="", help="who runs the backfill; required with --apply")
    root.add_argument("--reason", default="", help="why; required with --apply")
    return root


async def run(args: argparse.Namespace) -> int:
    await init_db()
    try:
        async with open_session() as session:
            drifts = await find_caps_drift(session)
            creations = await find_missing_org_creations(session)
        mode = "apply" if args.apply else "dry run"
        print(f"{len(drifts)} organizations need caps ({mode}).")
        for drift in drifts:
            print(_describe(drift))
        print(f"{len(creations)} organization creation rows to seed ({mode}).")
        for creation in creations:
            print(_describe_creation(creation))
        if not args.apply:
            if drifts or creations:
                print("Run again with --apply --operator NAME --reason TEXT to stage them.")
            return 0
        failed = await _apply_caps(drifts, args) + await _apply_creations(creations)
        return 1 if failed else 0
    finally:
        await close_db()


async def _apply_caps(drifts: list[CapsDrift], args: argparse.Namespace) -> int:
    failed = 0
    for drift in drifts:
        try:
            async with open_session() as session:
                applied = await backfill_organization_caps(
                    session,
                    drift.organization_id,
                    operator=args.operator,
                    reason=args.reason,
                )
        except Exception as exc:
            failed += 1
            print(f"failed {drift.organization_id}: {type(exc).__name__}: {exc}")
            continue
        outcome = "staged" if applied is not None else "skipped, deleted or already in line"
        print(f"{outcome} {drift.organization_id}")
    return failed


async def _apply_creations(creations: list[MissingOrgCreation]) -> int:
    failed = 0
    for creation in creations:
        try:
            async with open_session() as session:
                seeded = await backfill_org_creation(session, creation.organization_id)
        except Exception as exc:
            failed += 1
            print(f"failed {creation.organization_id}: {type(exc).__name__}: {exc}")
            continue
        outcome = "seeded" if seeded is not None else "skipped, deleted or already seeded"
        print(f"{outcome} {creation.organization_id}")
    return failed


def _describe(drift: CapsDrift) -> str:
    target = drift.entitlement
    # An enforced quota the admin set below the plan's cap is kept, so the cap is not the target.
    storage_target = _size(drift.target_storage_quota_bytes)
    line = (
        f"{drift.organization_id} slug={drift.slug} source={target.source.value}"
        f" plan={drift.plan}->{target.plan_id}"
        f" max_members={_count(drift.max_members)}->{target.max_members}"
        f" storage_quota={_size(drift.storage_quota_bytes)}->{storage_target}"
        f" active_members={drift.active_members} storage_used={_size(drift.storage_used_bytes)}"
    )
    return f"{line} over_limit" if drift.over_limit else line


def _describe_creation(creation: MissingOrgCreation) -> str:
    # A released row never counts toward its creator's Free limit.
    state = "released" if creation.upgraded else "counts"
    return f"{creation.organization_id} slug={creation.slug} creator={creation.user_id} {state}"


def _count(value: int | None) -> str:
    return "none" if value is None else str(value)


def _size(value: int | None) -> str:
    if value is None:
        return "unlimited"
    for unit, scale in _UNITS:
        if value >= scale:
            return f"{value / scale:.4g}{unit}"
    return f"{value}B"


def main() -> int:
    args = parser().parse_args()
    if args.apply and not (args.operator.strip() and args.reason.strip()):
        print("--apply needs --operator and --reason for the audit trail.", file=sys.stderr)
        return 2
    load_dotenv()
    try:
        config = load_billing_config()
    except BillingConfigError as exc:
        print(exc, file=sys.stderr)
        return 2
    if config is None:
        print(
            "Billing is off: set UNIFFY_STRIPE_API_KEY and UNIFFY_STRIPE_WEBHOOK_SECRET.",
            file=sys.stderr,
        )
        return 2
    return asyncio.run(run(args))


if __name__ == "__main__":
    sys.exit(main())
