"""Typed refusals of an account deletion request."""

from uniffy.core.errors import FailedPreconditionError


class OrganizationOwnershipBlocksDeletionError(FailedPreconditionError):
    """The account owns an organization other people still work in."""

    error_reason = "organization_ownership_blocks_deletion"

    def __init__(self, organization_names: list[str]) -> None:
        self.organization_names = organization_names
        listed = ", ".join(organization_names)
        super().__init__(f"Choose a new owner before deleting the account: {listed}")


class DirectoryManagedAccountError(FailedPreconditionError):
    """An organization hands this account to its external directory, so only it may end it."""

    error_reason = "directory_managed_account"

    def __init__(self, organization_names: list[str]) -> None:
        self.organization_names = organization_names
        listed = ", ".join(organization_names)
        super().__init__(
            f"An administrator must remove the account from the organization's directory first: "
            f"{listed}"
        )


class LastSystemAdminError(FailedPreconditionError):
    """Erasing the only active platform operator would leave the deployment unmanageable."""

    error_reason = "last_system_admin"

    def __init__(self) -> None:
        super().__init__("Make another account a platform operator before deleting this one")


class AccountErasureStartedError(FailedPreconditionError):
    """A hold only keeps an erasure from starting; it cannot stop one halfway."""

    error_reason = "account_erasure_started"

    def __init__(self) -> None:
        super().__init__("The erasure of this account has already started")


class AccountDeletionNotCancellableError(FailedPreconditionError):
    """The erasure has started or finished, or only an operator may undo it."""

    error_reason = "account_deletion_not_cancellable"

    def __init__(self, message: str = "This account deletion can no longer be cancelled") -> None:
        super().__init__(message)
