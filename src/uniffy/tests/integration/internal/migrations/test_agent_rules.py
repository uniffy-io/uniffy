from dataclasses import replace

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from uniffy.core.data_files import DATA_DIR, load_documents
from uniffy.core.errors import ValidationError
from uniffy.core.models.agents.agent import Agent
from uniffy.core.models.agents.rule import AgentRule, RuleSource, RuleStatus
from uniffy.core.models.agents.rule_version import AgentRuleVersion
from uniffy.core.models.settings.org_setting import OrgSetting
from uniffy.core.types import generate_id
from uniffy.domains.agents.rules import bundled, resolution
from uniffy.domains.agents.rules.versions import stage_rule_version
from uniffy.infrastructure.database.schema import ALEMBIC_INI_PATH
from uniffy.infrastructure.database.session import get_database_url
from uniffy.tests.integration.internal.migrations.test_migration_run import (
    _insert_organization,
    _insert_user,
    _provision_to,
    _query,
    _run_alembic,
)


async def test_rules_are_selected_per_agent_and_ignore_global_settings(
    scratch_database,
    monkeypatch,
):
    await _provision_to(scratch_database, "098")
    monkeypatch.setattr(resolution, "cache_get_or_set_locked", _uncached)
    engine = create_async_engine(get_database_url())
    try:
        async with AsyncSession(engine, expire_on_commit=False) as session:
            org_id = await _insert_organization(session, name="Rules", slug="rules")
            user_id = await _insert_user(session, username="builder", email="builder@example.test")
            await session.flush()
            rule = AgentRule(
                organization_id=org_id,
                source=RuleSource.ORGANIZATION,
                name="selected",
                display_name="Selected",
                content="Only on the selected agent",
                latest_version_number=0,
            )
            session.add(rule)
            await session.flush()
            await stage_rule_version(session, rule, author_id=user_id)
            first = Agent(
                organization_id=org_id,
                owner_id=user_id,
                name="First",
                enabled_rules=[str(rule.id)],
            )
            second = Agent(organization_id=org_id, owner_id=user_id, name="Second")
            session.add_all([
                first,
                second,
                OrgSetting(
                    organization_id=org_id,
                    namespace="agents",
                    key="enabled_rules",
                    value=[str(rule.id)],
                ),
                OrgSetting(
                    organization_id=org_id, namespace="agents", key="runtime", value={"keep": True}
                ),
            ])
            await session.commit()
            assert (
                await resolution.resolve_enabled_rules(
                    session,
                    organization_id=org_id,
                    agent_id=second.id,
                    enabled_rule_ids=[],
                )
                == ()
            )
            selected = await resolution.resolve_enabled_rules(
                session,
                organization_id=org_id,
                agent_id=first.id,
                enabled_rule_ids=first.enabled_rules,
            )
            assert [entry.id for entry in selected] == [rule.id]
    finally:
        await engine.dispose()


async def _uncached(key, loader, **kwargs):
    return await loader()


async def test_rule_migration_and_bundled_snapshot_lifecycle(scratch_database, monkeypatch):
    await _provision_to(scratch_database, "098")
    assert (await _query("SELECT count(*) FROM agents_rules")) == [(0,)]
    engine = create_async_engine(get_database_url())
    docs = load_documents(DATA_DIR / "rules")
    try:
        async with AsyncSession(engine, expire_on_commit=False) as session:
            assert await bundled.sync_rule_documents(session)
            await session.commit()
            assert not await bundled.sync_rule_documents(session)
            rule = (await session.execute(select(AgentRule))).scalars().first()
            first_id = rule.active_version_id
            assert rule.latest_version_number == 1
            assert (
                await session.execute(select(func.count()).select_from(OrgSetting))
            ).scalar_one() == 0

            changed = [replace(doc, body=doc.body + "\nUse concrete examples.") for doc in docs]
            monkeypatch.setattr(bundled, "load_documents", lambda path: changed)
            assert await bundled.sync_rule_documents(session)
            await session.commit()
            assert rule.latest_version_number == 2
            assert rule.active_version_id != first_id
            original = await session.get(AgentRuleVersion, first_id)
            assert "Use concrete examples." not in original.content

            monkeypatch.setattr(bundled, "load_documents", lambda path: [])
            assert await bundled.sync_rule_documents(session)
            await session.commit()
            assert rule.status == RuleStatus.RETIRED
            assert await session.get(AgentRuleVersion, first_id) is not None
    finally:
        await engine.dispose()

    config = Config(str(ALEMBIC_INI_PATH))
    config.attributes["configure_logger"] = False
    await _run_alembic(config, command.downgrade, "097")
    assert (await _query("SELECT to_regclass('agents_rules')")) == [(None,)]
    await _run_alembic(config, command.upgrade, "098")
    assert (await _query("SELECT count(*) FROM agents_rules")) == [(0,)]


async def test_rule_resolution_isolates_tenants_and_uses_pinned_body(scratch_database, monkeypatch):
    await _provision_to(scratch_database, "098")
    monkeypatch.setattr(resolution, "cache_get_or_set_locked", _uncached)
    engine = create_async_engine(get_database_url())
    try:
        async with AsyncSession(engine, expire_on_commit=False) as session:
            first_id = await _insert_organization(session, name="First", slug="first")
            second_id = await _insert_organization(session, name="Second", slug="second")
            rule = AgentRule(
                organization_id=first_id,
                source=RuleSource.ORGANIZATION,
                name="same_name",
                display_name="Pinned",
                content="Original body",
                latest_version_number=0,
            )
            session.add(rule)
            await session.flush()
            original = await stage_rule_version(session, rule, author_id=None)
            rule.active_version_pinned = True
            rule.content = "Edited body"
            await stage_rule_version(session, rule, author_id=None)
            await session.commit()
            result = await resolution.resolve_enabled_rules(
                session,
                organization_id=first_id,
                agent_id=generate_id(),
                enabled_rule_ids=[str(rule.id)],
            )
            assert result[0].version_id == original.id
            assert result[0].content == "Original body"
            with pytest.raises(ValidationError, match="unavailable"):
                await resolution.resolve_enabled_rules(
                    session,
                    organization_id=second_id,
                    agent_id=generate_id(),
                    enabled_rule_ids=[str(rule.id)],
                )
    finally:
        await engine.dispose()
