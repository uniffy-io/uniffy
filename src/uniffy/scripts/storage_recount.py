"""Rebuilds every organization's storage counters from what is stored, correcting any drift.
An upload completing during its organization's recount can be missed until the next run.

    python -m uniffy.scripts.storage_recount
"""

import asyncio
import sys
from uuid import UUID

from dotenv import load_dotenv
from sqlalchemy import func, select, union

from uniffy.core.models.files.file import File
from uniffy.core.models.files.storage_usage import StorageUsage
from uniffy.domains.files.quota.usage import stage_usage_recount
from uniffy.infrastructure.database import close_db, init_db, open_session


async def _org_bytes(organization_id: UUID) -> int:
    async with open_session() as session:
        total = await session.scalar(
            select(func.coalesce(func.sum(StorageUsage.used_bytes), 0)).where(
                StorageUsage.organization_id == organization_id
            )
        )
        return int(total or 0)


async def recount() -> int:
    await init_db(skip_migrations=True)
    try:
        async with open_session() as session:
            organization_ids = (
                (
                    await session.execute(
                        union(
                            select(File.organization_id),
                            select(StorageUsage.organization_id),
                        )
                    )
                )
                .scalars()
                .all()
            )
        changed = 0
        for organization_id in organization_ids:
            before = await _org_bytes(organization_id)
            # One transaction per organization, so a failure leaves the others recounted.
            async with open_session() as session:
                await stage_usage_recount(session, organization_id)
                await session.commit()
            after = await _org_bytes(organization_id)
            if after != before:
                changed += 1
                print(f"{organization_id}: {before} -> {after} bytes")
        print(f"Recounted {len(organization_ids)} organizations, {changed} changed.")
        return 0
    finally:
        await close_db()


def main() -> int:
    load_dotenv()
    return asyncio.run(recount())


if __name__ == "__main__":
    sys.exit(main())
