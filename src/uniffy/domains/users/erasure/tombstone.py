"""Turn an account row into an anonymous placeholder that shared content can keep pointing at."""

import os
from datetime import UTC, datetime
from uuid import uuid4

from uniffy.core.models.login.user import User
from uniffy.core.users.erasure import ERASED_DISPLAY_NAME

ERASED_EMAIL_DOMAIN = "erased.invalid"


def scrub_account(user: User) -> None:
    """The replacement identifiers are random, so nothing left derives from the person or the id.

    The placeholder name lives in the row itself, so every surface that shows an author renders it
    without knowing about erasure.
    """
    marker = uuid4().hex
    user.email = f"erased-{marker}@{ERASED_EMAIL_DOMAIN}"
    user.username = f"erased-{marker}"
    user.full_name = ERASED_DISPLAY_NAME
    user.pronouns = None
    user.accent_color = None
    user.font_family = None
    user.avatar_key = None
    user.hashed_password = None
    user.cache_key_seed = os.urandom(32)
    user.is_active = False
    user.is_system_admin = False
    user.email_verified = False
    user.token_version = (user.token_version or 0) + 1
    user.erased_at = datetime.now(UTC)
