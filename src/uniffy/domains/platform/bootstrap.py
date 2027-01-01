"""Deployment bootstrap for an empty installation."""

from __future__ import annotations

from typing import TYPE_CHECKING

from loguru import logger
from sqlalchemy import select

from uniffy.core import env

logger = logger.bind(component="platform.bootstrap")

BOOTSTRAP_LOCK_ID = 0x756E_6966_6679_5331  # "unifyS1"
DEFAULT_ADMIN_EMAIL = "admin@uniffy.io"

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession

    from uniffy.core.search import SearchIndexer


async def bootstrap_deployment(
    search_indexer: SearchIndexer,
) -> None:
    """Serialize empty-deployment bootstrap across workers with an advisory lock."""
    from uniffy.infrastructure.database.session import startup_advisory_lock

    async with startup_advisory_lock(BOOTSTRAP_LOCK_ID, "deployment bootstrap"):
        await _bootstrap_deployment_locked(search_indexer)


async def _bootstrap_deployment_locked(
    search_indexer: SearchIndexer,
) -> None:
    # Lazy imports avoid the auth-module circular dependency.
    from uniffy.core.models import Organization
    from uniffy.infrastructure.database.session import open_session

    logger.info("Checking deployment state...")

    admin_email = env.text("UNIFFY_INITIAL_ADMIN_EMAIL", DEFAULT_ADMIN_EMAIL)

    async with open_session() as session:
        try:
            result = await session.execute(select(Organization.id).limit(1))
            if result.scalar_one_or_none() is not None:
                logger.info("Deployment already initialized. Skipping bootstrap.")
                return
            admin_password = env.optional("UNIFFY_INITIAL_ADMIN_PASSWORD")
            if admin_password is None:
                # Setup seeds the push keys with the operator's address instead of this default.
                logger.info(
                    "UNIFFY_INITIAL_ADMIN_PASSWORD is not set, so no user is seeded. "
                    "The deployment waits for first-run setup."
                )
                return

            logger.info("No organizations found. Bootstrapping deployment...")
            await _seed_accounts(
                session,
                search_indexer,
                admin_email=admin_email,
                admin_password=admin_password,
            )
            await seed_vapid_keys(session, admin_email)
            await session.commit()
        except Exception as e:
            await session.rollback()
            logger.error(f"Failed to bootstrap deployment: {e}")
            raise


async def _seed_accounts(
    session: AsyncSession,
    search_indexer: SearchIndexer,
    *,
    admin_email: str,
    admin_password: str,
) -> None:
    from uniffy.core.auth.passwords.crypto import hash_password
    from uniffy.core.models import User
    from uniffy.core.models.login.organization_member import OrganizationMemberSource
    from uniffy.domains.organizations.operations import OrganizationOperations

    # When UNIFFY_INITIAL_ADMIN_EMAIL == UNIFFY_INITIAL_PLATFORM_ADMIN_EMAIL (case-insensitive)
    # one user holds both roles - the self-hosted single-tenant default. Otherwise
    # admin owns the org and a separate platform user is sysadmin-only with no
    # org membership.
    platform_email = env.optional("UNIFFY_INITIAL_PLATFORM_ADMIN_EMAIL") or admin_email
    platform_password = env.optional("UNIFFY_INITIAL_PLATFORM_ADMIN_PASSWORD") or admin_password

    collapsed = admin_email.strip().lower() == platform_email.strip().lower()

    admin_user = User(
        email=admin_email,
        username="admin",
        full_name="System Administrator",
        hashed_password=await hash_password(admin_password),
        is_active=True,
        is_system_admin=collapsed,
        email_verified=True,
    )
    session.add(admin_user)
    await session.flush()
    await session.refresh(admin_user)

    if collapsed:
        logger.info("Created combined admin + platform user", user_id=str(admin_user.id))
    else:
        logger.info("Created org-owner user", user_id=str(admin_user.id))
        platform_user = User(
            email=platform_email,
            username="platform",
            full_name="Platform Operator",
            hashed_password=await hash_password(platform_password),
            is_active=True,
            is_system_admin=True,
            email_verified=True,
        )
        session.add(platform_user)
        await session.flush()
        await session.refresh(platform_user)
        logger.info("Created platform-admin-only user", user_id=str(platform_user.id))

    org_name = env.text("UNIFFY_INITIAL_ORG_NAME", "Default")
    org_slug = env.optional("UNIFFY_INITIAL_ORG_SLUG")
    if org_slug is None:
        from uniffy.domains.organizations.naming import normalize_slug

        org_slug = normalize_slug("", fallback_name=org_name)

    org_ops = OrganizationOperations(session)
    default_org = await org_ops.create(
        name=org_name,
        slug=org_slug,
        owner_user_id=admin_user.id,
        plan="enterprise",
        search_indexer=search_indexer,
        owner_source=OrganizationMemberSource.BOOTSTRAP,
    )
    logger.info(f"Created default organization: {default_org.name} ({default_org.slug})")


async def seed_vapid_keys(session: AsyncSession, contact_email: str) -> None:
    """Generate a VAPID keypair into deployment_settings unless one exists; the caller commits."""
    import base64

    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

    from uniffy.core.config.push import (
        PUSH_SETTINGS_NAMESPACE,
        VAPID_CONTACT_EMAIL_KEY,
        VAPID_PRIVATE_KEY,
        VAPID_PUBLIC_KEY,
    )
    from uniffy.core.config.settings import DeploymentSettingsOperations

    settings = DeploymentSettingsOperations(session)

    # Regenerating the keypair would silently invalidate every existing push
    # subscription, so a present key means we leave it untouched.
    existing = await settings.get_namespace(PUSH_SETTINGS_NAMESPACE)
    if VAPID_PUBLIC_KEY in existing:
        return

    private_key = ec.generate_private_key(ec.SECP256R1())

    # VAPID requires base64url without padding (RFC 8292).
    priv_numbers = private_key.private_numbers()
    priv_bytes = priv_numbers.private_value.to_bytes(32, byteorder="big")
    priv_b64 = base64.urlsafe_b64encode(priv_bytes).rstrip(b"=").decode("ascii")

    pub_bytes = private_key.public_key().public_bytes(Encoding.X962, PublicFormat.UncompressedPoint)
    pub_b64 = base64.urlsafe_b64encode(pub_bytes).rstrip(b"=").decode("ascii")

    await settings.set(
        namespace=PUSH_SETTINGS_NAMESPACE,
        key=VAPID_PRIVATE_KEY,
        value=priv_b64,
        is_secret=True,
    )
    await settings.set(namespace=PUSH_SETTINGS_NAMESPACE, key=VAPID_PUBLIC_KEY, value=pub_b64)
    await settings.set(
        namespace=PUSH_SETTINGS_NAMESPACE,
        key=VAPID_CONTACT_EMAIL_KEY,
        value=f"mailto:{contact_email}",
    )
    await session.flush()
    logger.info("Generated and stored VAPID keypair in deployment_settings")
