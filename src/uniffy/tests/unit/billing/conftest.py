"""Billing unit cases read the shipped plan terms unless a case stores versions of its own."""

from collections.abc import Iterator
from unittest.mock import patch

import pytest

from uniffy.domains.billing.terms import TermsVersion


@pytest.fixture(autouse=True)
def stored_terms() -> Iterator[list[TermsVersion]]:
    """Append to the list to store a version; the newest of a plan is its current terms."""
    versions: list[TermsVersion] = []

    async def read(session: object, pins: set[object]) -> list[TermsVersion]:
        return list(versions)

    with patch("uniffy.domains.billing.terms.stored_terms_versions", side_effect=read):
        yield versions
