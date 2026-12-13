"""Shared exception classes used across all UNIFFY modules."""

from typing import ClassVar
from uuid import UUID


class UNIFFYError(Exception):
    """Base exception for all UNIFFY errors."""

    # Stable reason clients act on, sent as google.rpc.ErrorInfo. A domain-owned error sets it
    # here because transport cannot import domains to register it.
    error_reason: ClassVar[str | None] = None


class NotFoundError(UNIFFYError):
    """Requested resource does not exist."""

    def __init__(self, resource: str, resource_id: UUID | str) -> None:
        self.resource = resource
        self.resource_id = resource_id
        super().__init__(f"{resource} not found: {resource_id}")


class PermissionDeniedError(UNIFFYError):
    """User lacks permission for the requested action."""

    def __init__(self, action: str, resource: str | None = None) -> None:
        self.action = action
        self.resource = resource
        msg = f"Permission denied: {action}"
        if resource:
            msg += f" on {resource}"
        super().__init__(msg)


class MembershipRequiredError(PermissionDeniedError):
    """The caller holds no active membership in the organization the request targets.

    Clients read this as a lost organization grant and refresh their token.
    """


class ValidationError(UNIFFYError):
    """Input validation failed."""

    def __init__(self, field: str, message: str) -> None:
        self.field = field
        self.message = message
        super().__init__(f"Validation error on '{field}': {message}")


class MemberLimitReachedError(ValidationError):
    """The organization's member cap leaves no room for another member or invitation."""

    def __init__(self, cap: int) -> None:
        self.cap = cap
        super().__init__("max_members", f"Organization has reached its member cap of {cap}")


class StaleCursorError(ValidationError):
    """A pagination cursor issued for another listing; resending it fails again, page 1 does not."""

    def __init__(self, field: str) -> None:
        super().__init__(field, "Pagination cursor belongs to a different query")


class FailedPreconditionError(UNIFFYError):
    """The request is well formed but the current state refuses it; an unchanged retry fails too."""


class ConflictError(UNIFFYError):
    """Operation conflicts with existing state (e.g. duplicate slug, concurrent edit)."""

    def __init__(self, resource: str, conflict: str) -> None:
        self.resource = resource
        self.conflict = conflict
        super().__init__(f"{resource} conflict: {conflict}")


class StaleContentVersionError(ConflictError):
    """Content changed after the caller observed its version."""


class UnavailableError(UNIFFYError):
    """A dependency cannot answer right now; nothing was written and the same request may retry."""


class AuthenticationError(UNIFFYError):
    """Authentication failed (invalid credentials, expired token, etc.)."""

    def __init__(self, reason: str) -> None:
        self.reason = reason
        super().__init__(f"Authentication failed: {reason}")


class InvitationSignInRequiredError(UNIFFYError):
    """An account already holds the invited email, so the holder accepts while signed in."""


class SetupAlreadyCompletedError(UNIFFYError):
    """The deployment already has a user, so first-run setup is closed."""


class BudgetExceededError(UNIFFYError):
    """Raised only when a governing budget row has ``hard_limit=True`` and usage exceeds the cap.

    Soft overages log a warning and let the request proceed; this is the hard-enforcement path.
    """

    def __init__(
        self,
        scope: str,
        limit_kind: str,
        current: str,
        limit: str,
    ) -> None:
        self.scope = scope
        self.limit_kind = limit_kind
        self.current = current
        self.limit = limit
        super().__init__(f"Budget exceeded ({scope}/{limit_kind}): {current} >= {limit}")


class RuntimeDeadlineExceededError(UNIFFYError):
    """Agent message call ran longer than the per-org deadline.

    Maps to ConnectRPC ``Code.DEADLINE_EXCEEDED``.
    """

    def __init__(self, deadline_seconds: int, elapsed_seconds: float) -> None:
        self.deadline_seconds = deadline_seconds
        self.elapsed_seconds = elapsed_seconds
        super().__init__(f"Runtime deadline exceeded: {elapsed_seconds:.1f}s >= {deadline_seconds}s")


class RateLimitExceededError(UNIFFYError):
    """User exceeded the allowed request rate for a resource."""

    def __init__(
        self,
        resource: str,
        limit: int,
        window_seconds: int,
        retry_after: int = 0,
    ) -> None:
        self.resource = resource
        self.limit = limit
        self.window_seconds = window_seconds
        self.retry_after = retry_after
        super().__init__(
            f"Rate limit exceeded for {resource}: max {limit} requests per {window_seconds}s"
        )
