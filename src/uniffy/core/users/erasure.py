"""What erasing an account does to every column that names a person.

``USER_COLUMNS`` is the single statement of that, and a guard test fails when a model column that
references a user is missing from it, so a new table cannot ship outside the erasure.
"""

from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass
from enum import StrEnum
from types import MappingProxyType
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from uniffy.core.search import SearchIndexer
from uniffy.core.storage import ObjectStorage

# Stored as the erased account's name, so every author surface renders it unchanged.
ERASED_DISPLAY_NAME = "Deleted user"
# What every audit row written by an erasure gives as its reason.
ERASURE_AUDIT_REASON = "account_erasure"


class Disposition(StrEnum):
    # Rows keyed by the person are deleted.
    ERASE = "erase"
    # The row stays and now points at the anonymous placeholder account.
    KEEP = "keep"
    # The reference is cleared; the row stays.
    NULLIFY = "nullify"
    # The id is removed from a JSON array of ids.
    STRIP = "strip"
    # A registered domain eraser decides: destroy what was private, hand over what is shared.
    OWNED = "owned"


ERASE, KEEP, NULLIFY, STRIP, OWNED = (
    Disposition.ERASE,
    Disposition.KEEP,
    Disposition.NULLIFY,
    Disposition.STRIP,
    Disposition.OWNED,
)

USER_COLUMNS: Mapping[str, Mapping[str, Disposition]] = MappingProxyType({
    "agents_agents": {"owner_id": OWNED},
    "agents_approval_audit": {"decided_by": KEEP},
    "agents_budget_alerts": {"user_id": ERASE},
    "agents_channel_bindings": {"created_by_user_id": KEEP},
    "agents_cron_tasks": {"owner_id": OWNED, "execution_user_id": OWNED},
    "agents_memories": {"user_id": ERASE, "created_by_user_id": KEEP},
    "agents_memory_bridge_optins": {"user_id": ERASE},
    "agents_messages": {"invalidated_by": KEEP},
    "agents_provider_keys": {"created_by": KEEP},
    "agents_rule_versions": {"author_id": KEEP},
    "agents_run_logs": {"user_id": OWNED},
    "agents_sessions": {"user_id": OWNED},
    "agents_skill_drafts": {"owner_id": OWNED},
    "agents_skill_evaluation_cases": {"owner_id": OWNED},
    "agents_skill_evaluation_runs": {"owner_id": OWNED},
    "agents_skill_invocations": {"user_id": KEEP},
    "agents_skill_versions": {"author_id": KEEP},
    "agents_user_quotas": {"user_id": ERASE},
    "attachments_attachments": {"attached_by_user_id": KEEP},
    "audit_events": {"actor_user_id": KEEP, "on_behalf_of_user_id": KEEP},
    "billing_accounts": {"comp_set_by_user_id": KEEP, "special_set_by_user_id": KEEP},
    "billing_custom_prices": {"created_by_user_id": KEEP},
    "billing_org_creations": {"user_id": ERASE},
    "billing_plan_terms": {"created_by_user_id": KEEP},
    "bookmarks": {"user_id": ERASE},
    "calendar_activities": {"actor_id": KEEP},
    "calendar_calendars": {"owner_id": OWNED},
    "calendar_connection_attempts": {"user_id": OWNED},
    "calendar_connections": {"owner_id": OWNED},
    "calendar_event_attendees": {"user_id": ERASE},
    "calendar_event_participants": {"user_id": ERASE},
    "calendar_event_reminders": {"user_id": ERASE},
    "calendar_event_templates": {"created_by": KEEP},
    "calendar_events": {"organizer_id": OWNED},
    "calendar_feed_tokens": {"user_id": ERASE},
    "calendar_member_settings": {"user_id": ERASE},
    "calendar_provider_pushes": {"actor_id": KEEP},
    "calendar_subscriptions": {"owner_id": OWNED},
    "calls_calls": {"host_user_id": KEEP, "initiator_user_id": KEEP, "speaker_user_ids": KEEP},
    "calls_invitations": {"user_id": ERASE},
    "calls_participants": {"user_id": KEEP},
    "chat_agent_folders": {"user_id": ERASE},
    "chat_channel_categories": {"created_by": KEEP},
    # Channel and thread membership leaves through member removal, which keeps the counters right.
    "chat_channel_members": {"user_id": OWNED, "subject_id": OWNED},
    "chat_channel_resources": {"first_mentioned_by": KEEP},
    "chat_channels": {"owner_id": OWNED},
    "chat_drafts": {"user_id": ERASE},
    "chat_message_revisions": {"edited_by": OWNED},
    "chat_messages": {"sender_id": OWNED},
    "chat_reactions": {"user_id": OWNED},
    "chat_read_cursors": {"user_id": ERASE},
    "chat_thread_follows": {"user_id": OWNED, "subject_id": OWNED},
    "chat_thread_participants": {"user_id": OWNED, "subject_id": OWNED},
    "chat_thread_read_cursors": {"user_id": ERASE},
    "chat_threads": {"root_sender_id": KEEP},
    "comments_comments": {"author_id": OWNED, "resolved_by": KEEP},
    "comments_reactions": {"user_id": OWNED},
    "deployment_settings": {"updated_by_user_id": KEEP},
    "files_file_versions": {"uploaded_by": KEEP},
    "files_files": {"owner_id": OWNED},
    "files_folders": {"owner_id": OWNED},
    "files_multipart_uploads": {"user_id": OWNED},
    "files_saved_filters": {"user_id": ERASE},
    "files_storage_usage": {"user_id": OWNED},
    "files_user_storage_quota_overrides": {"user_id": ERASE, "created_by": KEEP},
    "integrations_connections": {"created_by": KEEP},
    "login_account_deletions": {
        "user_id": KEEP,
        "requested_by_user_id": KEEP,
        "cancelled_by_user_id": KEEP,
        "held_by_user_id": KEEP,
    },
    "login_group_members": {"user_id": ERASE},
    "login_groups": {"created_by_user_id": KEEP, "lead_user_id": NULLIFY},
    "login_invitations": {
        "invited_by_user_id": KEEP,
        "accepted_by_user_id": KEEP,
        "revoked_by_user_id": KEEP,
    },
    # The membership row stays as history; member removal deactivates it.
    "login_organization_members": {
        "user_id": KEEP,
        "invited_by_user_id": KEEP,
        "removed_by_user_id": KEEP,
    },
    "login_organizations": {
        "created_by_user_id": KEEP,
        "suspended_by_user_id": KEEP,
        "deleted_by_user_id": KEEP,
    },
    "login_password_reset_tokens": {"user_id": ERASE},
    "login_user_mfa": {"user_id": ERASE},
    "login_user_recovery_codes": {"user_id": ERASE},
    "login_user_sessions": {"user_id": ERASE},
    "notes_notes": {"owner_id": OWNED},
    # A notification about the person carries their name in its text, so it goes too.
    "notification_email_deliveries": {"user_id": ERASE, "actor_id": ERASE},
    "notifications": {"user_id": ERASE, "actor_id": ERASE},
    "org_encryption_keys": {"created_by_user_id": KEEP},
    "org_settings": {"updated_by_user_id": KEEP},
    "people_collaborator_scores": {"user_id": ERASE, "peer_id": ERASE},
    "people_identity_links": {"subject_id": ERASE},
    "people_profiles": {"user_id": ERASE, "manager_user_id": NULLIFY},
    "permissions_content_access_requests": {"requester_id": ERASE, "responded_by_user_id": KEEP},
    # A grant confers nothing without an active membership, so the rows need no cleanup.
    "permissions_content_members": {"added_by_user_id": KEEP, "subject_id": KEEP},
    "permissions_domain_admins": {"user_id": ERASE, "granted_by": KEEP},
    "permissions_org_defaults": {"updated_by_user_id": KEEP},
    "platform_mfa_reset_requests": {
        "target_user_id": ERASE,
        "requester_user_id": KEEP,
        "approver_user_id": KEEP,
    },
    "platform_support_sessions": {
        "support_user_id": KEEP,
        "requested_by_user_id": KEEP,
        "granted_by_user_id": KEEP,
        "revoked_by_user_id": KEEP,
    },
    "projects_activities": {"actor_id": KEEP},
    "projects_projects": {"owner_id": OWNED},
    "projects_task_watchers": {"user_id": ERASE},
    "projects_tasks": {"owner_id": OWNED, "assignee_ids": STRIP},
    "projects_time_periods": {"closed_by_user_id": KEEP},
    "projects_timers": {"user_id": ERASE},
    # Time logged on shared work is the organization's record, like a comment.
    "projects_timesheets": {
        "user_id": KEEP,
        "reviewer_user_id": KEEP,
        "submitted_by_user_id": KEEP,
        "submitted_to_user_id": KEEP,
    },
    "projects_views": {"owner_id": OWNED},
    "projects_worklogs": {"user_id": KEEP, "created_by_user_id": KEEP},
    "push_subscriptions": {"user_id": ERASE},
    "realtime_yjs_snapshots": {"actor_id": KEEP},
    "rooms_bookings": {"user_id": OWNED},
    "rooms_rooms": {"owner_id": OWNED},
    "settings_profiles": {"user_id": ERASE},
    "tag_assignments": {"assigned_by": KEEP},
    "tags": {"created_by": KEEP},
    "tags_saved_filters": {"user_id": ERASE},
})


@dataclass(frozen=True, slots=True)
class ErasureScope:
    """One organization the erased person belonged to."""

    user_id: UUID
    organization_id: UUID
    # False when nobody else is left: everything the person owned or wrote there is destroyed.
    organization_continues: bool
    # The person asked for their own messages and comments in shared spaces to go, still belongs
    # to the organization, and the organization allows it.
    delete_authored_content: bool
    # The person had left before the erasure. What they made there is the organization's to keep:
    # it loses their name and is never destroyed, reachable by a colleague or not.
    membership_ended: bool = False


@dataclass(frozen=True, slots=True)
class ErasureServices:
    """What an eraser needs to remove the copies that live outside PostgreSQL."""

    search_indexer: SearchIndexer
    storage: ObjectStorage


# An eraser owns its transactions and must be safe to run again after a partial run.
OrganizationEraser = Callable[[AsyncSession, ErasureScope, ErasureServices], Awaitable[None]]

_ORGANIZATION_ERASERS: dict[str, OrganizationEraser] = {}


def register_organization_eraser(name: str, eraser: OrganizationEraser) -> None:
    """Called from composition roots; the name is the step key an interrupted run resumes by."""
    _ORGANIZATION_ERASERS[name] = eraser


def organization_erasers() -> Mapping[str, OrganizationEraser]:
    return MappingProxyType(dict(_ORGANIZATION_ERASERS))


def columns_with(*dispositions: Disposition) -> list[tuple[str, str]]:
    wanted = set(dispositions)
    return [
        (table, column)
        for table, columns in USER_COLUMNS.items()
        for column, disposition in columns.items()
        if disposition in wanted
    ]
