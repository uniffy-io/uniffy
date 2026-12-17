"""Drive simulated members of the scale lab against a running backend and report the cost.

Latency is measured at the client; PostgreSQL cost comes from ``pg_stat_statements``, reset at
the start of the run, and from sampling ``pg_stat_activity``. Workers keep running, so the
statement totals include their jobs, which is what the database pays in production too.
"""

import asyncio
import random
import statistics
import time
from collections import Counter
from dataclasses import dataclass
from datetime import timedelta
from pathlib import Path
from typing import Any
from uuid import UUID

import aiohttp
import asyncpg
from loguru import logger

from uniffy.core.auth.tokens import create_access_token
from uniffy.core.json_codec import OPTION_INDENT_2, dumps_bytes
from uniffy.infrastructure.database.session import get_database_url
from uniffy.scripts.org_scale.client import ConnectClient, Recorder
from uniffy.scripts.org_scale.members import Member
from uniffy.scripts.org_scale.people import SIMULATOR_AGENT

logger = logger.bind(component="scripts.org_scale.load")

_ACTIVE = "active"
_WAITS = ("Lock", "LWLock", "IO")


@dataclass(frozen=True, slots=True)
class LoadPlan:
    slug: str
    members: int
    duration_seconds: float
    ramp_seconds: float
    think_seconds: float
    base_url: str
    streams: bool
    report: Path | None


async def _connect() -> asyncpg.Connection:
    return await asyncpg.connect(
        get_database_url().replace("postgresql+asyncpg://", "postgresql://", 1)
    )


async def _identities(conn: asyncpg.Connection, slug: str, count: int) -> tuple[UUID, list[dict]]:
    organization_id = await conn.fetchval("SELECT id FROM login_organizations WHERE slug = $1", slug)
    if organization_id is None:
        raise SystemExit(f"No organization {slug!r}; seed it first")
    rows = await conn.fetch(
        """
        SELECT DISTINCT ON (u.id) u.id AS user_id, u.token_version, u.full_name, s.id AS session_id
        FROM login_user_sessions s JOIN login_users u ON u.id = s.user_id
        WHERE s.organization_id = $1 AND s.user_agent = $2 AND NOT s.is_revoked
        ORDER BY u.id, s.created_at DESC
        """,
        organization_id,
        SIMULATOR_AGENT,
    )
    if len(rows) < count:
        raise SystemExit(f"{slug} has {len(rows)} simulator sessions; ask for at most that many")
    return organization_id, [dict(row) for row in rows[:count]]


def _token(identity: dict, organization_id: UUID, hours: float) -> str:
    return create_access_token(
        identity["user_id"],
        organization_id=organization_id,
        token_version=identity["token_version"],
        session_id=identity["session_id"],
        full_name=identity["full_name"],
        expires_delta=timedelta(hours=hours),
    )


async def _sample_activity(conn: asyncpg.Connection, samples: list[dict[str, int]]) -> None:
    while True:
        rows = await conn.fetch(
            """
            SELECT state, wait_event_type, count(*) AS n FROM pg_stat_activity
            WHERE datname = current_database() AND pid <> pg_backend_pid()
              AND backend_type = 'client backend'
            GROUP BY 1, 2
            """
        )
        sample: Counter[str] = Counter()
        for row in rows:
            sample[row["state"] or "none"] += row["n"]
            if row["state"] == _ACTIVE and row["wait_event_type"] in _WAITS:
                sample[f"waiting_{row['wait_event_type']}"] += row["n"]
        samples.append(dict(sample))
        await asyncio.sleep(2)


async def _top_statements(conn: asyncpg.Connection, limit: int = 25) -> list[dict[str, Any]]:
    rows = await conn.fetch(
        """
        SELECT calls, round(total_exec_time::numeric, 1) AS total_ms,
               round(mean_exec_time::numeric, 2) AS mean_ms, rows,
               shared_blks_hit + shared_blks_read AS blocks,
               left(regexp_replace(query, '\\s+', ' ', 'g'), 220) AS query
        FROM pg_stat_statements
        WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
        ORDER BY total_exec_time DESC LIMIT $1
        """,
        limit,
    )
    return [
        {key: (float(value) if key.endswith("_ms") else value) for key, value in row.items()}
        for row in rows
    ]


def _percentile(values: list[float], fraction: float) -> float:
    ordered = sorted(values)
    return ordered[min(len(ordered) - 1, int(fraction * len(ordered)))] * 1000 if ordered else 0.0


def _summary(recorder: Recorder, seconds: float) -> dict[str, Any]:
    methods = {}
    for method, samples in recorder.seconds.items():
        outcomes = dict(recorder.outcomes[method])
        total = sum(outcomes.values())
        methods[method] = {
            "calls": total,
            "rps": round(total / seconds, 2),
            "errors": total - outcomes.get("ok", 0),
            "outcomes": outcomes,
            "p50_ms": round(_percentile(samples, 0.50), 1),
            "p95_ms": round(_percentile(samples, 0.95), 1),
            "p99_ms": round(_percentile(samples, 0.99), 1),
            "max_ms": round(max(samples) * 1000, 1) if samples else 0.0,
            "total_s": round(sum(samples), 1),
        }
    actions = {
        name: {
            "count": len(samples),
            "p50_ms": round(_percentile(samples, 0.5), 1),
            "p95_ms": round(_percentile(samples, 0.95), 1),
            "mean_ms": round(statistics.fmean(samples) * 1000, 1),
        }
        for name, samples in recorder.actions.items()
    }
    return {
        "methods": dict(sorted(methods.items(), key=lambda item: -item[1]["total_s"])),
        "actions": actions,
    }


def _print(summary: dict[str, Any]) -> None:
    print(
        f"{'method':<62} {'calls':>7} {'rps':>7} {'err':>5} "
        f"{'p50':>8} {'p95':>8} {'p99':>8} {'max':>8}"
    )
    for method, row in summary["methods"].items():
        print(
            f"{method[-62:]:<62} {row['calls']:>7} {row['rps']:>7} {row['errors']:>5} "
            f"{row['p50_ms']:>8} {row['p95_ms']:>8} {row['p99_ms']:>8} {row['max_ms']:>8}"
        )
    print()
    for name, row in sorted(summary["actions"].items(), key=lambda item: -item[1]["p95_ms"]):
        print(f"action {name:<20} n={row['count']:<6} p50={row['p50_ms']}ms p95={row['p95_ms']}ms")
    print()
    for row in summary["statements"][:15]:
        print(
            f"{row['total_ms']:>10}ms {row['calls']:>7}x {row['mean_ms']:>8}ms  {row['query'][:150]}"
        )
    print()
    print(f"activity: {summary['activity']}")


def _activity(samples: list[dict[str, int]]) -> dict[str, Any]:
    keys = {key for sample in samples for key in sample}
    return {
        key: {
            "mean": round(statistics.fmean(s.get(key, 0) for s in samples), 1),
            "max": max(s.get(key, 0) for s in samples),
        }
        for key in sorted(keys)
    }


async def run_load(plan: LoadPlan) -> None:
    conn = await _connect()
    sampler_conn = await _connect()
    recorder = Recorder()
    activity: list[dict[str, int]] = []
    try:
        organization_id, identities = await _identities(conn, plan.slug, plan.members)
        hours = (plan.duration_seconds + plan.ramp_seconds) / 3600 + 1
        await conn.execute("SELECT pg_stat_statements_reset()")
        connector = aiohttp.TCPConnector(limit=0)
        async with aiohttp.ClientSession(
            connector=connector, timeout=aiohttp.ClientTimeout(total=120)
        ) as http:
            members = [
                Member(
                    ConnectClient(
                        http, plan.base_url, _token(identity, organization_id, hours), recorder
                    ),
                    recorder,
                    user_id=identity["user_id"],
                    organization_id=organization_id,
                    think_seconds=plan.think_seconds,
                    rng=random.Random(index),
                )
                for index, identity in enumerate(identities)
            ]
            sampler = asyncio.create_task(_sample_activity(sampler_conn, activity))
            started = time.monotonic()
            tasks = []
            for index, member in enumerate(members):
                tasks.append(asyncio.create_task(member.run(plan.streams)))
                await asyncio.sleep(plan.ramp_seconds / max(len(members), 1))
                if index and index % 50 == 0:
                    logger.info(f"{index} members online")
            remaining = plan.duration_seconds - (time.monotonic() - started)
            await asyncio.sleep(max(0.0, remaining))
            elapsed = time.monotonic() - started
            for task in (*tasks, sampler):
                task.cancel()
            await asyncio.gather(*tasks, sampler, return_exceptions=True)
        summary = _summary(recorder, elapsed)
        summary["statements"] = await _top_statements(conn)
        summary["activity"] = _activity(activity)
        summary["plan"] = {
            "slug": plan.slug,
            "members": plan.members,
            "duration_s": round(elapsed),
            "think_s": plan.think_seconds,
            "streams": plan.streams,
        }
        _print(summary)
        if plan.report is not None:
            plan.report.write_bytes(dumps_bytes(summary, option=OPTION_INDENT_2))
            logger.info(f"Report written to {plan.report}")
    finally:
        await conn.close()
        await sampler_conn.close()
