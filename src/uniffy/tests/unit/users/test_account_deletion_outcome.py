"""What deleting an account means for each organization the person belongs to."""

import pytest

from uniffy.core.models.login.organization_member import OrganizationRole
from uniffy.domains.users.deletion.preview import OrganizationOutcome, outcome_for


@pytest.mark.parametrize("role", [OrganizationRole.MEMBER, OrganizationRole.ADMIN])
def test_someone_who_does_not_own_the_organization_just_leaves(role: OrganizationRole) -> None:
    assert outcome_for(role, 0, 0) is OrganizationOutcome.LEFT
    assert outcome_for(role, 3, 3) is OrganizationOutcome.LEFT


def test_an_owner_with_colleagues_who_can_take_over_must_choose_one() -> None:
    assert outcome_for(OrganizationRole.OWNER, 1, 1) is OrganizationOutcome.TRANSFER_REQUIRED


def test_an_owner_whose_only_colleagues_are_locked_leaves_it_to_them() -> None:
    """Nobody can accept a transfer today, and the organization is not the owner's to delete."""
    assert outcome_for(OrganizationRole.OWNER, 0, 2) is OrganizationOutcome.LEFT


def test_an_owner_who_is_alone_takes_the_organization_along() -> None:
    assert outcome_for(OrganizationRole.OWNER, 0, 0) is OrganizationOutcome.DELETED
