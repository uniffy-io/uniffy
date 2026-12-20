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


def test_a_co_owner_who_stays_keeps_the_organization_without_a_transfer() -> None:
    assert outcome_for(OrganizationRole.OWNER, 3, 3, other_active_owner_count=1) is (
        OrganizationOutcome.LEFT
    )


@pytest.mark.parametrize(
    "role", [OrganizationRole.MEMBER, OrganizationRole.ADMIN, OrganizationRole.OWNER]
)
def test_a_directory_that_manages_the_membership_outranks_every_other_outcome(
    role: OrganizationRole,
) -> None:
    """Whatever the person's role, the account in that organization is the directory's to end."""
    assert outcome_for(role, 0, 0, directory_managed=True) is (
        OrganizationOutcome.DIRECTORY_MANAGED
    )
    assert outcome_for(role, 5, 5, other_active_owner_count=1, directory_managed=True) is (
        OrganizationOutcome.DIRECTORY_MANAGED
    )
