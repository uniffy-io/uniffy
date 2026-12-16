"""Custom error types for auth domain."""

from uniffy.core.errors import FailedPreconditionError, PermissionDeniedError, UNIFFYError


class AuthenticationError(UNIFFYError):
    """Exception raised for authentication failures."""

    pass


class RegistrationError(UNIFFYError):
    """Exception raised for registration failures."""

    pass


class TokenError(UNIFFYError):
    """Exception raised for token-related errors."""

    pass


class OrganizationAccessError(UNIFFYError):
    """Exception raised when user cannot access organization."""

    pass


class MfaRateLimitedError(UNIFFYError):
    """Raised when MFA verify attempts exceed the per-user / per-IP cap."""

    pass


class ReauthenticationFailedError(PermissionDeniedError):
    """The caller is signed in but did not prove it again; the session stays valid.

    Deliberately not an authentication error: clients read UNAUTHENTICATED as a dead session.
    """

    error_reason = "reauth_failed"

    def __init__(self) -> None:
        self.action = "reauthenticate"
        self.resource = None
        UNIFFYError.__init__(self, "The password or verification code is incorrect")


class PasswordRequiredError(FailedPreconditionError):
    """The account has no password to confirm with and must set one first."""

    error_reason = "password_required"

    def __init__(self) -> None:
        super().__init__("Set a password for this account before continuing")


class SecondFactorRequiredError(FailedPreconditionError):
    """The account has two-factor authentication on and no code was supplied."""

    error_reason = "second_factor_required"

    def __init__(self) -> None:
        super().__init__("A verification code is required")
