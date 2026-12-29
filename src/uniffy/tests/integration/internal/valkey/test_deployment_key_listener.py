"""A process forgets the deployment key on every rotation, also on one it could not hear."""

import asyncio
from collections.abc import AsyncIterator

import pytest
from cryptography.fernet import Fernet

from uniffy.core.crypto import cache as cache_module
from uniffy.core.crypto import pubsub as crypto_pubsub
from uniffy.core.crypto.cache import DeploymentDekCache
from uniffy.infrastructure.valkey.subscribers import SubscriberPool
from uniffy.tests.integration.internal.valkey.conftest import Lab, becomes


@pytest.fixture
async def key_cache(
    lab: Lab, process_pool: SubscriberPool, monkeypatch: pytest.MonkeyPatch
) -> AsyncIterator[DeploymentDekCache]:
    monkeypatch.setattr(cache_module, "_deployment_cache", DeploymentDekCache())
    monkeypatch.setattr(crypto_pubsub, "_DEPLOYMENT_INVALIDATE_CHANNEL", lab.name("rotated"))
    monkeypatch.setattr(crypto_pubsub, "_deployment_subscriber_task", None)
    # A listener that ends and starts over would sleep past the end of the test.
    monkeypatch.setattr(crypto_pubsub, "_RECONNECT_BACKOFF_SECONDS", 60.0)
    cache = cache_module.get_deployment_dek_cache()
    await hold_key(cache)
    await crypto_pubsub.subscribe_deployment_dek_invalidations()
    # The listener starts from an empty cache.
    await becomes(0, cache.size)
    await hold_key(cache)
    yield cache
    await crypto_pubsub.close_deployment_dek_invalidation_subscriber()


async def hold_key(cache: DeploymentDekCache) -> None:
    await cache.set(1, Fernet(Fernet.generate_key()))


async def test_a_rotation_drops_the_key(key_cache: DeploymentDekCache) -> None:
    await crypto_pubsub.publish_deployment_dek_invalidation()
    await becomes(0, key_cache.size)


async def test_a_dropped_connection_drops_the_key_and_the_listener_stays(
    lab: Lab, process_pool: SubscriberPool, key_cache: DeploymentDekCache
) -> None:
    async with asyncio.timeout(10):
        await lab.drop(process_pool)
        await becomes(0, key_cache.size)

        await hold_key(key_cache)
        await crypto_pubsub.publish_deployment_dek_invalidation()
        await becomes(0, key_cache.size)
