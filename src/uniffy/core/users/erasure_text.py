"""What every text column can hold of a person's name, and what an erasure does about it.

``USER_COLUMNS`` covers columns that reference a person by id. A name can also sit inside text,
and a guard test fails when a text or JSON column is missing here, so a new one cannot ship
without somebody deciding.
"""

from collections.abc import Mapping
from enum import StrEnum
from types import MappingProxyType


class TextKind(StrEnum):
    # Written by people or agents. A mention in it freezes a name next to the person's URN, and
    # the relabel pass replaces that name.
    MENTIONS = "mentions"
    # Holds a name in a form only its own domain can find or rewrite, so that domain's eraser does.
    OWNED = "owned"
    # About the person the row belongs to, and gone with the row or the account.
    PERSONAL = "personal"
    # Leaves on its own within minutes.
    TRANSIENT = "transient"
    # Titles and names people type. A name in one proves nothing about whose it is, so it stays.
    TYPED = "typed"


MENTIONS, OWNED, PERSONAL, TRANSIENT, TYPED = (
    TextKind.MENTIONS,
    TextKind.OWNED,
    TextKind.PERSONAL,
    TextKind.TRANSIENT,
    TextKind.TYPED,
)

TEXT_COLUMNS: Mapping[str, Mapping[str, TextKind]] = MappingProxyType({
    "agents_agents": {"name": TYPED, "soul_prompt": MENTIONS, "image_style_prompt": MENTIONS},
    "agents_approval_audit": {"args_json": MENTIONS},
    "agents_channel_bindings": {"system_prompt_addendum": MENTIONS},
    "agents_cron_tasks": {
        "name": TYPED,
        "description": MENTIONS,
        "prompt": MENTIONS,
        "last_run_error": MENTIONS,
    },
    # Tools told agents who a person is, so their transcripts and memories hold more than labels.
    "agents_memories": {"key": TYPED, "description": OWNED, "content": OWNED},
    "agents_messages": {
        "content": OWNED,
        "tool_args": OWNED,
        "tool_result": OWNED,
        "thinking": OWNED,
        "previous_content": OWNED,
    },
    "agents_provider_keys": {"label": TYPED, "last_error": TYPED},
    "agents_rule_versions": {
        "name": TYPED,
        "display_name": TYPED,
        "description": MENTIONS,
        "content": MENTIONS,
        "change_summary": MENTIONS,
    },
    "agents_rules": {
        "name": TYPED,
        "display_name": TYPED,
        "description": MENTIONS,
        "content": MENTIONS,
    },
    "agents_run_logs": {"error": MENTIONS},
    "agents_sessions": {"display_name": MENTIONS},
    "agents_skill_drafts": {
        "name": TYPED,
        "display_name": TYPED,
        "rationale": MENTIONS,
        "description": MENTIONS,
        "content": MENTIONS,
    },
    "agents_skill_evaluation_cases": {"fields": MENTIONS},
    "agents_skill_evaluation_runs": {
        "snapshot": MENTIONS,
        "output": MENTIONS,
        "observations": MENTIONS,
        "judge_result": MENTIONS,
    },
    "agents_skill_versions": {
        "name": TYPED,
        "display_name": TYPED,
        "description": MENTIONS,
        "content": MENTIONS,
        "change_summary": MENTIONS,
    },
    "agents_skills": {
        "name": TYPED,
        "display_name": TYPED,
        "description": MENTIONS,
        "content": MENTIONS,
    },
    "audit_events": {"details": OWNED, "user_agent": OWNED},
    "billing_accounts": {"comp_reason": TYPED, "special_reason": TYPED},
    "billing_plan_terms": {"note": TYPED},
    "calendar_activities": {"previous_value": MENTIONS, "new_value": MENTIONS},
    "calendar_calendars": {"name": TYPED, "description": MENTIONS},
    "calendar_categories": {"name": TYPED},
    "calendar_connected_calendars": {"name": PERSONAL, "provider_calendar_id": PERSONAL},
    "calendar_connections": {"provider_account_id": PERSONAL, "account_email": PERSONAL},
    "calendar_event_participants": {"email": OWNED, "display_name": OWNED},
    "calendar_event_templates": {
        "title": TYPED,
        "description": MENTIONS,
        "location": TYPED,
        "tags": TYPED,
    },
    # Live documents: the rename of buffered edits owns the text people edit together.
    "calendar_events": {
        "title": TYPED,
        "description": OWNED,
        "location": TYPED,
        "linked_resources": TYPED,
    },
    "calls_calls": {"title": OWNED},
    "calls_participants": {"device_label": OWNED},
    "chat_agent_folders": {"name": PERSONAL},
    "chat_channel_categories": {"name": TYPED},
    "chat_channels": {
        "name": OWNED,
        "slug": OWNED,
        "custom_name": TYPED,
        "description": MENTIONS,
    },
    "chat_drafts": {"content": MENTIONS},
    "chat_message_revisions": {"content": OWNED},
    "chat_messages": {"content": OWNED, "metadata": OWNED},
    "comments_comments": {"body": OWNED, "anchor_data": MENTIONS},
    "deployment_settings": {"value": TYPED},
    "files_files": {
        "filename": TYPED,
        "original_filename": TYPED,
        "description": MENTIONS,
    },
    "files_folders": {"name": TYPED},
    # What an uploaded file says is the file's own content.
    "files_media_info": {"exif": TYPED, "extracted_text": TYPED},
    "files_multipart_uploads": {"filename": PERSONAL},
    "files_saved_filters": {"name": PERSONAL, "description": PERSONAL, "criteria": PERSONAL},
    "files_user_storage_quota_overrides": {"note": PERSONAL},
    "integrations_connections": {"name": TYPED, "account_login": TYPED, "last_error": TYPED},
    "login_account_deletions": {"reason": OWNED, "last_error": OWNED, "hold_reason": OWNED},
    "login_groups": {"name": TYPED, "slug": TYPED, "description": MENTIONS},
    "login_invitations": {"email": OWNED},
    "login_organizations": {
        "name": TYPED,
        "slug": TYPED,
        "domain": TYPED,
        "suspension_reason": TYPED,
        "deletion_reason": TYPED,
    },
    "login_sso_configurations": {"settings": TYPED},
    "login_user_sessions": {"user_agent": PERSONAL, "device_label": PERSONAL},
    "login_users": {
        "email": PERSONAL,
        "username": PERSONAL,
        "full_name": PERSONAL,
        "pronouns": PERSONAL,
    },
    # Kept so that an address known to bounce is not written to again.
    "mail_suppressions": {"email": TYPED},
    "notes_notes": {
        "title": TYPED,
        "slug": TYPED,
        "content": OWNED,
        "canvas_content": MENTIONS,
        "note_metadata": MENTIONS,
    },
    "notification_email_deliveries": {
        "title": MENTIONS,
        "body": MENTIONS,
        "notification_metadata": MENTIONS,
    },
    "notification_outbox": {"payload": TRANSIENT},
    "notifications": {
        "title": MENTIONS,
        "body": MENTIONS,
        "notification_metadata": MENTIONS,
    },
    "org_settings": {"value": TYPED},
    "people_identity_links": {
        "external_id": PERSONAL,
        "external_dn": PERSONAL,
        "raw": PERSONAL,
    },
    "people_identity_sources": {"name": TYPED, "config": TYPED, "last_sync_error": TYPED},
    # The person's own profile goes; a colleague's can mention them.
    "people_profiles": {
        "job_title": PERSONAL,
        "department": PERSONAL,
        "work_phone": PERSONAL,
        "mobile_phone": PERSONAL,
        "office_location": PERSONAL,
        "bio": MENTIONS,
        "links": MENTIONS,
    },
    "permissions_content_access_requests": {"message": MENTIONS, "decision_note": MENTIONS},
    "platform_mfa_reset_requests": {"reason": PERSONAL},
    "platform_support_sessions": {"reason": MENTIONS},
    "projects_activities": {"previous_value": MENTIONS, "new_value": MENTIONS},
    "projects_field_definitions": {"name": TYPED, "config": TYPED},
    "projects_projects": {"name": TYPED, "description": MENTIONS, "type_field_schemas": TYPED},
    "projects_sprints": {"name": TYPED, "goal": MENTIONS},
    "projects_tasks": {"title": TYPED, "description": OWNED, "field_values": MENTIONS},
    "projects_timers": {"description": MENTIONS},
    "projects_timesheets": {"submit_comment": MENTIONS, "review_comment": MENTIONS},
    "projects_views": {"name": TYPED, "definition": TYPED},
    "projects_worklogs": {"description": MENTIONS},
    "push_subscriptions": {"user_agent": PERSONAL},
    "rooms_bookings": {"title": TYPED, "notes": MENTIONS},
    "rooms_rooms": {
        "name": TYPED,
        "description": MENTIONS,
        "building": TYPED,
        "location": TYPED,
    },
    "settings_profiles": {
        "name": PERSONAL,
        "appearance": PERSONAL,
        "keyboard_shortcuts": PERSONAL,
        "notifications": PERSONAL,
        "scheduling": PERSONAL,
        "custom_status": PERSONAL,
        "dashboards": PERSONAL,
    },
    "tags": {"name": TYPED, "slug": TYPED, "description": MENTIONS},
    "tags_saved_filters": {"name": PERSONAL, "description": PERSONAL, "criteria": PERSONAL},
})

# Ids, keys, digests, states and other values no code path can put a person's name into.
MACHINE_COLUMNS: Mapping[str, frozenset[str]] = MappingProxyType({
    table: frozenset(columns.split())
    for table, columns in {
        "agents_agents": (
            "primary_model fallback_models model_params image_model image_params enabled_tools "
            "enabled_skills enabled_rules integration_connections avatar_emoji avatar_key "
            "theme_color"
        ),
        "agents_approval_audit": "tool_name status",
        "agents_budget_alerts": "scope kind",
        "agents_budgets": "currency alert_thresholds",
        "agents_channel_bindings": (
            "model_override model_params_override image_params_override tool_allowlist "
            "loaded_tool_groups"
        ),
        "agents_chat_triggers": "rule status last_error",
        "agents_cron_tasks": "cron_expression timezone last_run_status",
        "agents_currency_rates": "from_currency to_currency",
        "agents_memories": "scope source category",
        "agents_messages": "role model tool_name tool_call_id invoked_skill_name file_ids",
        "agents_provider_keys": "provider encrypted_credential key_hint",
        "agents_rate_limits": "limit_kind",
        "agents_rules": "source status",
        "agents_run_logs": (
            "model kind cost_currency tool_calls model_calls status failover_provider_key_ids"
        ),
        "agents_sessions": "kind model_override last_model_used loaded_tool_groups",
        "agents_skill_drafts": (
            "kind evidence_message_ids generation_error requires_tools supported_surfaces status"
        ),
        "agents_skill_evaluation_runs": (
            "request_digest target_digest status error model cost_currency"
        ),
        "agents_skill_invocations": "source surface status error_code",
        "agents_skill_versions": "requires_tools supported_surfaces author_kind",
        "agents_skills": "source requires_tools supported_surfaces status origin",
        "agents_user_quotas": "currency",
        "audit_events": "actor_org_role action",
        "billing_accounts": (
            "stripe_customer_id stripe_subscription_id pending_checkout_session_id "
            "stripe_price_id pending_change_invoice_id"
        ),
        "billing_custom_prices": "stripe_price_id",
        "billing_events": "stripe_event_id type stripe_object_id last_error_code",
        "billing_plan_terms": "stripe_price_id",
        "bookmarks": "urn",
        "calendar_activities": "action field_id",
        "calendar_calendars": "color",
        "calendar_categories": "color icon",
        "calendar_connected_calendars": (
            "provider_color cursor push_channel_id push_resource_id push_secret_digest"
        ),
        "calendar_connection_attempts": "state_digest code_verifier_encrypted return_path",
        "calendar_connections": (
            "scopes refresh_token_encrypted access_token_encrypted client_fingerprint"
        ),
        "calendar_event_links": (
            "provider_event_id provider_series_id occurrence_key ical_uid etag content_fingerprint"
        ),
        "calendar_event_templates": "meeting_url",
        "calendar_events": (
            "timezone meeting_url outgoing_references reminders ical_uid ical_fingerprint "
            "recurrence_config"
        ),
        "calendar_feed_tokens": "token_hash token_encrypted",
        "calendar_provider_pushes": "provider_event_id last_error_code",
        "calendar_subscriptions": (
            "url_encrypted url_digest url_host etag last_modified content_digest last_error_code"
        ),
        "calls_calls": "livekit_room_name speaker_user_ids",
        "calls_participants": "device_id identity token_jti session_jti",
        "chat_channel_resources": "urn",
        "chat_channels": "icon",
        "chat_deliveries": "effect status last_error",
        "chat_messages": "request_fingerprint mentioned_urns",
        "chat_reactions": "emoji",
        "comments_reactions": "emoji",
        "deployment_encryption_keys": "wrapped_dek",
        "deployment_settings": "namespace key value_encrypted",
        "files_file_versions": "storage_key storage_bucket checksum_sha256",
        "files_files": "mime_type storage_key storage_bucket playback_key playback_error",
        "files_inline_reconciliations": "content_type",
        "files_media_info": "thumbnail_key format color_mode extraction_error thumbnail_error",
        "files_multipart_parts": "etag",
        "files_multipart_uploads": (
            "s3_upload_id storage_key storage_bucket mime_type parts_completed"
        ),
        "files_renditions": "storage_key upload_id",
        "files_saved_filters": "icon sort_by sort_order",
        "integrations_connections": "provider base_url encrypted_credential credential_hint",
        "login_account_deletions": (
            "deleted_organization_ids progress completion_address_encrypted"
        ),
        "login_groups": "managed_fields",
        "login_invitations": "token_hash",
        "login_organizations": "plan",
        "login_password_reset_tokens": "token_hash requested_ip",
        "login_sso_configurations": (
            "domain metadata_url entity_id sso_url certificate client_secret"
        ),
        "login_user_mfa": "totp_secret_encrypted",
        "login_user_recovery_codes": "code_hash",
        "login_user_sessions": "ip_address refresh_token_hash previous_refresh_token_hash",
        "login_users": "hashed_password accent_color font_family avatar_key",
        "mail_suppressions": "source provider_event_id",
        "notes_notes": "outgoing_references",
        "notification_email_deliveries": (
            "notification_type source_urn content_type frequency composer coalesce_key status "
            "provider_message_id terminal_reason"
        ),
        "notifications": "notification_type source_urn",
        "org_encryption_keys": "wrapped_dek",
        "org_settings": "namespace key value_encrypted",
        "people_identity_sources": "last_sync_status",
        "people_profiles": "timezone birthday managed_fields",
        "permissions_content_access_requests": "requested_urn",
        "projects_activities": "action field_id",
        "projects_field_definitions": "id type",
        "projects_projects": "icon color slug default_view_id",
        "projects_sprints": "status start_date end_date",
        "projects_tasks": (
            "status priority assignee_ids start_date due_date blocked_by_task_ids recurrence_rule "
            "task_type outgoing_references"
        ),
        "projects_time_periods": "status",
        "projects_timers": "pause_reason",
        "projects_timesheets": "status",
        "projects_views": "id type",
        "projects_worklogs": "source",
        "push_subscriptions": "endpoint p256dh_key auth_key",
        "realtime_yjs_snapshots": "generation buffer_epoch valkey_run_id seed_owner",
        "rooms_rooms": "floor amenities",
        "search_removal_queue": "urn filter_spec",
        "tag_assignments": "content_urn content_type sources",
        "tags": "color",
        "tags_saved_filters": "icon sort_by sort_order",
    }.items()
})

_ORGANIZATION_COLUMN = "organization_id"
# Tables without an organization of their own, and the reference that leads to one.
ORGANIZATION_THROUGH: Mapping[str, tuple[str, str]] = MappingProxyType({
    "agents_approval_audit": ("channel_id", "chat_channels"),
    "agents_channel_bindings": ("channel_id", "chat_channels"),
    "agents_rule_versions": ("rule_id", "agents_rules"),
    "agents_skill_versions": ("skill_id", "agents_skills"),
    "calendar_activities": ("event_id", "calendar_events"),
    "projects_activities": ("task_id", "projects_tasks"),
})
_ROW_KEYS: Mapping[str, str] = MappingProxyType({"agents_approval_audit": "request_id"})


def columns_with_mentions(table: str) -> tuple[str, ...]:
    return tuple(column for column, kind in TEXT_COLUMNS[table].items() if kind is MENTIONS)


def tables_with_mentions() -> tuple[str, ...]:
    return tuple(table for table, columns in TEXT_COLUMNS.items() if MENTIONS in columns.values())


def row_key(table: str) -> str:
    return _ROW_KEYS.get(table, "id")


def organization_scope(table: str) -> str:
    """The SQL condition that keeps a statement inside ``:organization_id``."""
    through = ORGANIZATION_THROUGH.get(table)
    if through is None:
        return f'"{_ORGANIZATION_COLUMN}" = :{_ORGANIZATION_COLUMN}'
    column, parent = through
    return (
        f'"{column}" IN (SELECT id FROM "{parent}" '
        f'WHERE "{_ORGANIZATION_COLUMN}" = :{_ORGANIZATION_COLUMN})'
    )
