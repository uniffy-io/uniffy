"""Everything that must exist in the stores before a process serves."""

from contextlib import AsyncExitStack
from typing import Final

from loguru import logger

from uniffy.core.crypto import DeploymentCipher
from uniffy.core.crypto.master import get_master_cipher
from uniffy.core.search import SearchIndexer, WorkspaceSearch
from uniffy.domains.agents.rules.bundled import sync_bundled_rules
from uniffy.domains.agents.skills.bundled import sync_bundled_skills
from uniffy.domains.billing.config import load_billing_config
from uniffy.domains.billing.terms import ensure_plan_terms
from uniffy.domains.platform.bootstrap import bootstrap_deployment
from uniffy.infrastructure.database import close_db, init_db, open_session
from uniffy.infrastructure.database.schema import run_migrations
from uniffy.infrastructure.database.session import migration_login, startup_advisory_lock
from uniffy.infrastructure.search import MeiliSearchEngine
from uniffy.infrastructure.storage import S3Storage

logger = logger.bind(component="oneshot.deployment")

STORES_LOCK_ID: Final = 0x756E_6966_6679_5031  # "unifyP1"


async def prepare_deployment() -> None:
    """Safe to repeat, and several processes may run it at once.

    It reaches no Valkey, so every effect here has to be in PostgreSQL, the index or the bucket.
    """
    # Both would fail a later step, after the first ones have already changed the stores.
    get_master_cipher()
    load_billing_config()

    with migration_login():
        await run_migrations()
        async with AsyncExitStack() as resources:
            await init_db(application_name="uniffy-migrate")
            resources.push_async_callback(close_db)
            search = WorkspaceSearch(MeiliSearchEngine())
            storage = S3Storage()
            resources.push_async_callback(storage.shutdown)
            async with startup_advisory_lock(STORES_LOCK_ID, "search and storage setup"):
                await search.prepare()
                await storage.prepare()
            await search.startup()
            resources.push_async_callback(search.shutdown)
            await _seed(SearchIndexer(search))


async def _seed(search_indexer: SearchIndexer) -> None:
    # The first default agent resolves bundled skills by id.
    await sync_bundled_skills()
    await sync_bundled_rules()
    # The first organization pins its Free terms.
    await ensure_plan_terms()
    await bootstrap_deployment(search_indexer)
    # Other processes take the key as the sign of a complete first run, so it comes last.
    async with open_session() as session:
        version = await DeploymentCipher(session).provision_if_missing()
    logger.info("Deployment is ready, encryption key v{} is active", version)
