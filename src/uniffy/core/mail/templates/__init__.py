"""Allowlist registry of valid template names; blocks attacker-controlled
paths into the Jinja loader.
"""

from dataclasses import dataclass

from uniffy.core.mail.errors import TemplateNotFoundError


@dataclass(frozen=True)
class MailTemplate:
    name: str
    description: str


TEMPLATES: dict[str, MailTemplate] = {
    "admin/test": MailTemplate(
        name="admin/test",
        description="Sent by the Admin > Email > Send Test button.",
    ),
    "auth/invitation": MailTemplate(
        name="auth/invitation",
        description=(
            "Org invitation carrying the accept-link token; an existing account "
            "signs in to accept, a new address creates its account."
        ),
    ),
    "auth/password_reset": MailTemplate(
        name="auth/password_reset",
        description=(
            "Single-use password reset link dispatched from the user's primary-org SMTP config."
        ),
    ),
    "auth/mfa_reset": MailTemplate(
        name="auth/mfa_reset",
        description=(
            "Out-of-band notice sent to a user whose MFA was reset "
            "by an org admin, platform admin, or break-glass CLI."
        ),
    ),
    "auth/account_deletion_scheduled": MailTemplate(
        name="auth/account_deletion_scheduled",
        description=(
            "Confirms that an account was locked and scheduled for erasure, "
            "with the date and how to restore it."
        ),
    ),
    "auth/account_deletion_reminder": MailTemplate(
        name="auth/account_deletion_reminder",
        description="Reminder sent three days before a scheduled account erasure runs.",
    ),
    "auth/account_deletion_cancelled": MailTemplate(
        name="auth/account_deletion_cancelled",
        description="Sent when a scheduled account erasure is cancelled and the account restored.",
    ),
    "auth/account_deleted": MailTemplate(
        name="auth/account_deleted",
        description="Final confirmation sent to the address once the account has been erased.",
    ),
    "calendar/invitation": MailTemplate(
        name="calendar/invitation",
        description=(
            "Event invitation carrying the time, place, joining details and "
            "response links, with the event attached for the recipient's own calendar."
        ),
    ),
    "calendar/change": MailTemplate(
        name="calendar/change",
        description=(
            "Sent to everyone already invited when the time, place or joining "
            "details of an event move."
        ),
    ),
    "calendar/cancellation": MailTemplate(
        name="calendar/cancellation",
        description="Sent to every attendee when an event, or one occurrence of it, is called off.",
    ),
    "calendar/withdrawal": MailTemplate(
        name="calendar/withdrawal",
        description="Withdraws a meeting without reading deleted content.",
    ),
    "notifications/instant": MailTemplate(
        name="notifications/instant",
        description="Immediate delivery of one user notification.",
    ),
    "notifications/digest": MailTemplate(
        name="notifications/digest",
        description="Hourly or daily digest of user notifications.",
    ),
    "platform/org_deleted": MailTemplate(
        name="platform/org_deleted",
        description=(
            "Sent to org owners when a platform operator or the owner "
            "soft-deletes the workspace. Surfaces the grace window and purge date."
        ),
    ),
    "platform/org_purge_warning": MailTemplate(
        name="platform/org_purge_warning",
        description=(
            "Sent to org owners 24 hours before a soft-deleted "
            "workspace is permanently purged. Final restore opportunity."
        ),
    ),
    "platform/org_ownership_received": MailTemplate(
        name="platform/org_ownership_received",
        description=(
            "Sent to the member who became owner of a workspace because its "
            "owner's account was erased without naming one, or because a platform "
            "operator handed the workspace over."
        ),
    ),
    "support/session_requested": MailTemplate(
        name="support/session_requested",
        description=(
            "Sent to org owners when a platform operator opens a "
            "PENDING support session. Carries the Approve/Reject link."
        ),
    ),
    "support/session_started": MailTemplate(
        name="support/session_started",
        description=(
            "Sent to org owners when a support session goes ACTIVE "
            "(approval or operator-justified mode)."
        ),
    ),
    "support/session_revoked": MailTemplate(
        name="support/session_revoked",
        description=(
            "Sent to org owners when an ACTIVE support session is "
            "revoked early (by operator or by org admin)."
        ),
    ),
}


def get_template(name: str) -> MailTemplate:
    try:
        return TEMPLATES[name]
    except KeyError as exc:
        raise TemplateNotFoundError(
            f"Template {name!r} is not registered",
            details={"available": sorted(TEMPLATES)},
        ) from exc
