/** Mirrors `src/uniffy/core/audit/actions.py` so action filters group by domain client-side. */

export interface ActionGroup {
  domain: string;
  label: string;
  badgeClass: string;
  actions: readonly { value: string; label: string }[];
}

export const ACTION_GROUPS: readonly ActionGroup[] = [
  {
    domain: "auth",
    label: "Auth",
    badgeClass: "bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-400",
    actions: [
      { value: "auth.login_success", label: "Login success" },
      { value: "auth.login_failure", label: "Login failure" },
      { value: "auth.token_refreshed", label: "Token refreshed" },
      { value: "auth.token_revoked", label: "Token revoked" },
      { value: "auth.storage_key_rotated", label: "Device caches invalidated" },
      { value: "auth.password_changed", label: "Password changed" },
      { value: "auth.session_terminated", label: "Session terminated" },
      { value: "auth.register_rejected", label: "Registration rejected" },
      { value: "auth.invitation_accepted", label: "Invitation accepted" },
      { value: "auth.password_reset_requested", label: "Password reset requested" },
      { value: "auth.password_reset_completed", label: "Password reset completed" },
      { value: "auth.password_reset_blocked", label: "Password reset blocked" },
      { value: "auth.login_rate_limited", label: "Login rate limited" },
      { value: "auth.mfa_enrollment_started", label: "MFA enrollment started" },
      { value: "auth.mfa_enrolled", label: "MFA enrolled" },
      { value: "auth.mfa_verified", label: "MFA verified" },
      { value: "auth.mfa_failed", label: "MFA verify failed" },
      { value: "auth.mfa_recovery_code_used", label: "MFA recovery code used" },
      {
        value: "auth.mfa_recovery_codes_regenerated",
        label: "MFA recovery codes regenerated",
      },
      { value: "auth.mfa_disabled", label: "MFA disabled" },
      { value: "auth.mfa_admin_reset", label: "MFA reset by org admin" },
      { value: "auth.mfa_platform_reset", label: "MFA reset by platform admin" },
      { value: "auth.mfa_platform_reset_requested", label: "MFA platform reset requested" },
      { value: "auth.mfa_platform_reset_approved", label: "MFA platform reset approved" },
      { value: "auth.mfa_break_glass_reset", label: "MFA break-glass reset" },
      { value: "auth.mfa_policy_changed", label: "MFA policy changed" },
    ],
  },
  {
    domain: "user",
    label: "Users",
    badgeClass: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-400",
    actions: [
      { value: "user.invited", label: "Invited" },
      { value: "user.activated", label: "Activated" },
      { value: "user.deactivated", label: "Deactivated" },
      { value: "user.email_changed", label: "Email changed" },
      { value: "user.avatar_changed", label: "Avatar changed" },
      { value: "user.deletion_requested", label: "Deletion scheduled" },
      { value: "user.deletion_cancelled", label: "Deletion cancelled" },
      { value: "user.deletion_held", label: "Deletion put on hold" },
      { value: "user.deletion_released", label: "Deletion hold released" },
      { value: "user.deleted", label: "Deleted" },
      { value: "user.force_logout", label: "Force logout" },
      { value: "user.system_admin_granted", label: "System admin granted" },
      { value: "user.system_admin_revoked", label: "System admin revoked" },
    ],
  },
  {
    domain: "organization",
    label: "Organizations",
    badgeClass: "bg-sky-100 text-sky-800 dark:bg-sky-900/30 dark:text-sky-400",
    actions: [
      { value: "organization.created", label: "Created" },
      { value: "organization.settings_changed", label: "Settings changed" },
      { value: "organization.member_added", label: "Member added" },
      { value: "organization.member_removed", label: "Member removed" },
      { value: "organization.member_role_changed", label: "Member role changed" },
      { value: "organization.deleted", label: "Deleted" },
      { value: "organization.member_invited", label: "Member invited" },
      { value: "organization.invitation_revoked", label: "Invitation revoked" },
      { value: "organization.invitation_resent", label: "Invitation resent" },
      { value: "organization.invitation_declined", label: "Invitation declined" },
      { value: "organization.member_left", label: "Member left" },
      { value: "organization.ownership_transferred", label: "Ownership transferred" },
      { value: "organization.security_settings_changed", label: "Security settings changed" },
      { value: "organization.encryption_key_rotated", label: "Encryption key rotated" },
      {
        value: "organization.permission_defaults_changed",
        label: "Permission defaults changed",
      },
      { value: "organization.suspended", label: "Suspended by platform" },
      { value: "organization.unsuspended", label: "Unsuspended by platform" },
      { value: "organization.deleted_by_platform", label: "Deleted by platform" },
      { value: "organization.restored", label: "Restored by platform" },
      { value: "organization.purged", label: "Purged" },
      { value: "organization.purge_warning_sent", label: "Purge warning sent" },
    ],
  },
  {
    domain: "permissions",
    label: "Permissions",
    badgeClass: "bg-indigo-100 text-indigo-800 dark:bg-indigo-900/30 dark:text-indigo-400",
    actions: [
      { value: "permissions.member_added", label: "Member added" },
      { value: "permissions.member_removed", label: "Member removed" },
      { value: "permissions.member_role_changed", label: "Member role changed" },
      { value: "permissions.access_mode_changed", label: "Access mode changed" },
      { value: "permissions.baseline_role_changed", label: "Baseline role changed" },
      { value: "permissions.ownership_transferred", label: "Ownership transferred" },
    ],
  },
  {
    domain: "group",
    label: "Groups",
    badgeClass: "bg-teal-100 text-teal-800 dark:bg-teal-900/30 dark:text-teal-400",
    actions: [
      { value: "group.created", label: "Created" },
      { value: "group.updated", label: "Updated" },
      { value: "group.deleted", label: "Deleted" },
      { value: "group.member_added", label: "Member added" },
      { value: "group.member_removed", label: "Member removed" },
    ],
  },
  {
    domain: "domain_admin",
    label: "Domain admins",
    badgeClass: "bg-yellow-100 text-yellow-800 dark:bg-yellow-900/30 dark:text-yellow-400",
    actions: [
      { value: "domain_admin.granted", label: "Granted" },
      { value: "domain_admin.revoked", label: "Revoked" },
    ],
  },
  {
    domain: "agent",
    label: "Agents",
    badgeClass: "bg-fuchsia-100 text-fuchsia-800 dark:bg-fuchsia-900/30 dark:text-fuchsia-400",
    actions: [
      { value: "agent.created", label: "Created" },
      { value: "agent.updated", label: "Updated" },
      { value: "agent.deleted", label: "Deleted" },
      { value: "agent.cloned", label: "Cloned" },
      { value: "agent.provider_key_added", label: "Provider key added" },
      { value: "agent.provider_key_rotated", label: "Provider key rotated" },
      { value: "agent.provider_key_deleted", label: "Provider key deleted" },
      { value: "agent.provider_key_toggled", label: "Provider key toggled" },
      { value: "agent.skill_enabled", label: "Skill enabled" },
      { value: "agent.skill_disabled", label: "Skill disabled" },
      { value: "agent.skill_created", label: "Skill created" },
      { value: "agent.skill_updated", label: "Skill updated" },
      { value: "agent.skill_deleted", label: "Skill deleted" },
      { value: "agent.budget_created", label: "Budget created" },
      { value: "agent.budget_updated", label: "Budget updated" },
      { value: "agent.budget_deleted", label: "Budget deleted" },
      { value: "agent.user_quota_created", label: "User quota created" },
      { value: "agent.user_quota_updated", label: "User quota updated" },
      { value: "agent.user_quota_deleted", label: "User quota deleted" },
      { value: "agent.rate_limit_created", label: "Rate limit created" },
      { value: "agent.rate_limit_updated", label: "Rate limit updated" },
      { value: "agent.rate_limit_deleted", label: "Rate limit deleted" },
      { value: "agent.currency_rate_upserted", label: "Currency rate upserted" },
      { value: "agent.currency_rate_deleted", label: "Currency rate deleted" },
      { value: "agent.display_currency_set", label: "Display currency set" },
      { value: "agent.image_generation", label: "Image generation" },
    ],
  },
  {
    domain: "note",
    label: "Notes",
    badgeClass: "bg-primary/15 text-primary",
    actions: [
      { value: "note.deleted", label: "Deleted" },
      { value: "note.restored", label: "Restored" },
      { value: "note.permanently_deleted", label: "Permanently deleted" },
      { value: "note.moved", label: "Moved" },
    ],
  },
  {
    domain: "file",
    label: "Files",
    badgeClass: "bg-blue-100 text-blue-800 dark:bg-blue-900/30 dark:text-blue-400",
    actions: [
      { value: "file.deleted", label: "Deleted" },
      { value: "file.restored", label: "Restored" },
      { value: "file.permanently_deleted", label: "Permanently deleted" },
      { value: "file.moved", label: "Moved" },
      { value: "file.uploaded", label: "Uploaded" },
    ],
  },
  {
    domain: "calendar",
    label: "Calendars",
    badgeClass: "bg-rose-100 text-rose-800 dark:bg-rose-900/30 dark:text-rose-400",
    actions: [
      { value: "calendar.created", label: "Created" },
      { value: "calendar.updated", label: "Updated" },
      { value: "calendar.deleted", label: "Deleted" },
      { value: "calendar.policy_updated", label: "Policy updated" },
      { value: "calendar.subscription_created", label: "Feed subscribed" },
      { value: "calendar.subscription_updated", label: "Feed subscription updated" },
      { value: "calendar.connection_created", label: "Account connected" },
      { value: "calendar.connection_updated", label: "Connected account updated" },
      { value: "calendar.connection_disconnected", label: "Account disconnected" },
      { value: "calendar.provider_settings_updated", label: "Provider app updated" },
    ],
  },
  {
    domain: "calendar_event",
    label: "Calendar",
    badgeClass: "bg-rose-100 text-rose-800 dark:bg-rose-900/30 dark:text-rose-400",
    actions: [
      { value: "calendar_event.deleted", label: "Deleted" },
      { value: "calendar_event.restored", label: "Restored" },
      { value: "calendar_event.permanently_deleted", label: "Permanently deleted" },
      { value: "calendar_event.moved", label: "Moved" },
    ],
  },
  {
    domain: "project",
    label: "Projects",
    badgeClass: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-400",
    actions: [
      { value: "project.deleted", label: "Deleted" },
      { value: "project.permanently_deleted", label: "Permanently deleted" },
      { value: "project.restored", label: "Restored" },
      { value: "project.archived", label: "Archived" },
      { value: "project.unarchived", label: "Unarchived" },
      { value: "project.exported", label: "Exported" },
    ],
  },
  {
    domain: "task",
    label: "Tasks",
    badgeClass: "bg-cyan-100 text-cyan-800 dark:bg-cyan-900/30 dark:text-cyan-400",
    actions: [
      { value: "task.deleted", label: "Deleted" },
      { value: "task.restored", label: "Restored" },
      { value: "task.permanently_deleted", label: "Permanently deleted" },
      { value: "task.moved", label: "Moved" },
    ],
  },
  {
    domain: "worklog",
    label: "Time tracking",
    badgeClass: "bg-teal-100 text-teal-800 dark:bg-teal-900/30 dark:text-teal-400",
    actions: [
      { value: "worklog.created", label: "Logged on behalf" },
      { value: "worklog.updated", label: "Entry changed by admin" },
      { value: "worklog.deleted", label: "Entry removed by admin" },
      { value: "worklog.override", label: "Lock overridden" },
    ],
  },
  {
    domain: "time_policy",
    label: "Time policy",
    badgeClass: "bg-teal-100 text-teal-800 dark:bg-teal-900/30 dark:text-teal-400",
    actions: [{ value: "time_policy.updated", label: "Updated" }],
  },
  {
    domain: "timesheet",
    label: "Timesheets",
    badgeClass: "bg-teal-100 text-teal-800 dark:bg-teal-900/30 dark:text-teal-400",
    actions: [
      { value: "timesheet.submitted", label: "Submitted" },
      { value: "timesheet.recalled", label: "Recalled" },
      { value: "timesheet.approved", label: "Approved" },
      { value: "timesheet.rejected", label: "Rejected" },
      { value: "timesheet.grace_granted", label: "Grace granted" },
    ],
  },
  {
    domain: "time_period",
    label: "Time periods",
    badgeClass: "bg-teal-100 text-teal-800 dark:bg-teal-900/30 dark:text-teal-400",
    actions: [
      { value: "time_period.closed", label: "Closed" },
      { value: "time_period.reopened", label: "Reopened" },
    ],
  },
  {
    domain: "chat_channel",
    label: "Chat",
    badgeClass: "bg-violet-100 text-violet-800 dark:bg-violet-900/30 dark:text-violet-400",
    actions: [
      { value: "chat_channel.created", label: "Channel created" },
      { value: "chat_channel.updated", label: "Channel updated" },
      { value: "chat_channel.visibility_changed", label: "Channel visibility changed" },
      { value: "chat_channel.archived", label: "Channel archived" },
      { value: "chat_channel.unarchived", label: "Channel unarchived" },
      { value: "chat_channel.deleted", label: "Channel deleted" },
      { value: "chat_channel.member_added", label: "Channel member added" },
      { value: "chat_channel.member_removed", label: "Channel member removed" },
      { value: "chat_channel.member_kicked", label: "Channel member kicked" },
      { value: "chat_channel.member_role_changed", label: "Channel member role changed" },
      { value: "chat_message.deleted_by_admin", label: "Message deleted by admin" },
      { value: "chat.policy_updated", label: "Chat policy updated" },
    ],
  },
  {
    domain: "call",
    label: "Calls",
    badgeClass: "bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-400",
    actions: [
      { value: "call.started", label: "Started" },
      { value: "call.ended", label: "Ended" },
      { value: "call.participant_kicked", label: "Participant kicked" },
      { value: "call.participant_evicted", label: "Participant evicted" },
      { value: "call.participant_muted", label: "Participant muted" },
    ],
  },
  {
    domain: "mail",
    label: "Email",
    badgeClass: "bg-pink-100 text-pink-800 dark:bg-pink-900/30 dark:text-pink-400",
    actions: [
      { value: "mail.sent", label: "Sent" },
      { value: "mail.send_failed", label: "Send failed" },
      { value: "mail.suppressed", label: "Suppressed" },
      { value: "mail.config_updated", label: "Config updated" },
      { value: "mail.config_cleared", label: "Config cleared" },
      { value: "mail.config_force_cleared", label: "Config force-cleared by platform" },
      { value: "mail.suppression_removed", label: "Suppression removed" },
      { value: "mail.system_config_updated", label: "System config updated" },
      { value: "mail.system_config_cleared", label: "System config cleared" },
    ],
  },
  {
    domain: "deployment",
    label: "Deployment",
    badgeClass: "bg-purple-100 text-purple-800 dark:bg-purple-900/30 dark:text-purple-400",
    actions: [
      { value: "deployment.encryption_rotated", label: "Encryption rotated" },
      { value: "deployment.setup_completed", label: "Setup completed" },
    ],
  },
  {
    domain: "system",
    label: "System",
    badgeClass: "bg-slate-200 text-slate-800 dark:bg-slate-800/50 dark:text-slate-300",
    actions: [
      { value: "system.public_registration_changed", label: "Public registration changed" },
      { value: "system.org_creation_changed", label: "Organization creation changed" },
      {
        value: "system.account_deletion_grace_changed",
        label: "Account deletion grace period changed",
      },
      { value: "system.billing_subscription_changed", label: "Billing subscription changed" },
      {
        value: "system.billing_pending_change_discarded",
        label: "Billing unpaid change dropped",
      },
      { value: "system.billing_comp_set", label: "Billing complimentary plan granted" },
      { value: "system.billing_comp_cleared", label: "Billing complimentary plan ended" },
      { value: "system.billing_comp_expired", label: "Billing complimentary plan expired" },
      { value: "system.billing_caps_backfilled", label: "Billing plan limits applied" },
      { value: "system.billing_special_terms_set", label: "Billing special terms set" },
      { value: "system.billing_special_terms_cleared", label: "Billing special terms ended" },
      { value: "system.billing_special_terms_expired", label: "Billing special terms expired" },
      { value: "system.billing_plan_terms_published", label: "Billing plan terms published" },
      { value: "system.billing_custom_price_set", label: "Billing custom price set" },
      { value: "system.billing_custom_price_cleared", label: "Billing custom price removed" },
      { value: "system.billing_price_moved", label: "Billing moved to current price" },
      { value: "system.billing_price_moves_queued", label: "Billing price moves queued" },
    ],
  },
  {
    domain: "billing",
    label: "Billing",
    badgeClass: "bg-lime-100 text-lime-800 dark:bg-lime-900/30 dark:text-lime-400",
    actions: [
      { value: "billing.subscription_changed", label: "Subscription changed" },
      { value: "billing.pending_change_discarded", label: "Unpaid change dropped" },
      { value: "billing.comp_set", label: "Complimentary plan granted" },
      { value: "billing.comp_cleared", label: "Complimentary plan ended" },
      { value: "billing.comp_expired", label: "Complimentary plan expired" },
      { value: "billing.caps_backfilled", label: "Plan limits applied" },
      { value: "billing.special_terms_set", label: "Special terms set" },
      { value: "billing.special_terms_cleared", label: "Special terms ended" },
      { value: "billing.special_terms_expired", label: "Special terms expired" },
      { value: "billing.custom_price_set", label: "Custom price set" },
      { value: "billing.custom_price_cleared", label: "Custom price removed" },
      { value: "billing.price_moved", label: "Moved to current price" },
    ],
  },
  {
    domain: "support_session",
    label: "Support sessions",
    badgeClass: "bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-300",
    actions: [
      { value: "support_session.requested", label: "Requested by operator" },
      { value: "support_session.approved", label: "Approved by owner" },
      { value: "support_session.rejected", label: "Rejected by owner" },
      { value: "support_session.started", label: "Started" },
      { value: "support_session.revoked", label: "Revoked" },
      { value: "support_session.expired", label: "Expired" },
      { value: "support_session.cipher_bridge_attempt", label: "Decrypt bridge attempt" },
      { value: "support_session.consent_mode_changed", label: "Consent mode changed" },
    ],
  },
  {
    domain: "room",
    label: "Rooms",
    badgeClass: "bg-orange-100 text-orange-800 dark:bg-orange-900/30 dark:text-orange-400",
    actions: [
      { value: "room.created", label: "Created" },
      { value: "room.updated", label: "Updated" },
      { value: "room.archived", label: "Archived" },
      { value: "room.deleted", label: "Deleted" },
    ],
  },
];

const ACTION_BADGE_DEFAULT = "bg-muted text-muted-foreground";

/** Tool-call actions (`agent.tool_call.<tool>`) collapse onto the "agent" group. */
export function actionDomain(action: string): string {
  if (action.startsWith("agent.tool_call.")) return "agent";
  return action.split(".")[0] ?? "";
}

export function actionDomainColor(action: string): string {
  const key = actionDomain(action);
  const group = ACTION_GROUPS.find((g) => g.domain === key);
  return group?.badgeClass ?? ACTION_BADGE_DEFAULT;
}

export function actionLabel(action: string): string {
  const key = actionDomain(action);
  const group = ACTION_GROUPS.find((g) => g.domain === key);
  if (!group) return action;
  const exact = group.actions.find((a) => a.value === action);
  if (exact) return `${group.label}: ${exact.label}`;
  if (action.startsWith("agent.tool_call.")) {
    const tool = action.slice("agent.tool_call.".length);
    return `Agents: Tool call · ${tool}`;
  }
  return `${group.label}: ${action}`;
}

export const RESOURCE_TYPES: readonly { value: string; label: string }[] = [
  { value: "NOTE", label: "Note" },
  { value: "FILE", label: "File" },
  { value: "CALENDAR_EVENT", label: "Calendar event" },
  { value: "PROJECT", label: "Project" },
  { value: "TASK", label: "Task" },
  { value: "AGENT", label: "Agent" },
  { value: "USER", label: "User" },
  { value: "GROUP", label: "Group" },
  { value: "CHAT_CHANNEL", label: "Chat channel" },
  { value: "CHAT_MESSAGE", label: "Chat message" },
  { value: "ROOM", label: "Room" },
  { value: "CALL", label: "Call" },
];
