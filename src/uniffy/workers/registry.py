"""Validate domain handlers and build definitions for each worker fleet."""

from typing import Any

from uniffy.core.events.job_contracts import (
    EVENT_JOB_REFS,
    EVENT_SCHEDULED_JOB_REFS,
    PROCESS_NOTIFICATION_EVENT,
)
from uniffy.core.jobs import JobRef, QueueName
from uniffy.core.realtime.job_contracts import (
    CHECKPOINT_REALTIME_DOCUMENT,
    DISPATCH_REALTIME_CHECKPOINTS_SCHEDULE,
    MAINTAIN_REALTIME_BUFFER_SCHEDULE,
    PROJECT_REALTIME_DOCUMENT,
    REALTIME_JOB_REFS,
    REALTIME_SCHEDULED_JOB_REFS,
    RECOVER_REALTIME_PROJECTIONS_SCHEDULE,
)
from uniffy.core.realtime.jobs import (
    CHECKPOINT_JOB_TIMEOUT_SECONDS,
    DISPATCH_JOB_TIMEOUT_SECONDS,
    MAINTENANCE_JOB_TIMEOUT_SECONDS,
    checkpoint_realtime_document,
    dispatch_realtime_checkpoints,
    maintain_realtime_buffer,
    project_realtime_document,
    recover_realtime_projections,
)
from uniffy.domains.agents.bridge.jobs.contracts import (
    CHAT_INTEGRATION_JOB_REFS,
    CHAT_INTEGRATION_SCHEDULED_JOB_REFS,
    DELIVER_CHAT_TRIGGER,
    RECOVER_CHAT_TRIGGERS_SCHEDULE,
    RESPOND_TO_CHAT_MESSAGE,
)
from uniffy.domains.agents.bridge.jobs.jobs import respond_to_chat_message
from uniffy.domains.agents.bridge.jobs.triggers import (
    CHAT_TRIGGER_TIMEOUT_SECONDS,
    deliver_chat_trigger,
    recover_chat_triggers,
)
from uniffy.domains.agents.cron.jobs.contracts import (
    CRON_JOB_REFS,
    CRON_SCHEDULED_JOB_REFS,
    EXECUTE_AGENT_CRON_TASKS_SCHEDULE,
    EXECUTE_SINGLE_AGENT_CRON_TASK,
)
from uniffy.domains.agents.cron.jobs.jobs import (
    execute_agent_cron_tasks,
    execute_single_agent_cron_task,
)
from uniffy.domains.agents.runtime.jobs.contracts import (
    DELETE_RUN_STREAM,
    RUN_AGENT_SESSION,
    RUNTIME_JOB_REFS,
    RUNTIME_SCHEDULED_JOB_REFS,
)
from uniffy.domains.agents.runtime.jobs.jobs import (
    RUN_AGENT_SESSION_JOB_TIMEOUT_SECONDS,
    delete_run_stream,
    run_agent_session,
)
from uniffy.domains.agents.sessions.jobs.contracts import (
    COMPACT_SESSION,
    SESSION_JOB_REFS,
    SESSION_SCHEDULED_JOB_REFS,
)
from uniffy.domains.agents.sessions.jobs.jobs import (
    COMPACT_SESSION_JOB_TIMEOUT_SECONDS,
    compact_session,
)
from uniffy.domains.agents.skills.evaluations.jobs.contracts import (
    EVALUATION_JOB_REFS,
    EVALUATION_SCHEDULED_JOB_REFS,
    EXPIRE_SKILL_EVALUATIONS_SCHEDULE,
    RUN_SKILL_EVALUATION,
)
from uniffy.domains.agents.skills.evaluations.jobs.jobs import (
    expire_skill_evaluations,
    run_skill_evaluation,
)
from uniffy.domains.agents.skills.evaluations.schemas import EVALUATION_TIMEOUT_SECONDS
from uniffy.domains.agents.skills.generation import GENERATION_TIMEOUT_SECONDS
from uniffy.domains.agents.skills.jobs.contracts import (
    EXPIRE_SKILL_DRAFT_GENERATIONS_SCHEDULE,
    GENERATE_SKILL_DRAFT,
    SKILL_JOB_REFS,
    SKILL_SCHEDULED_JOB_REFS,
)
from uniffy.domains.agents.skills.jobs.jobs import (
    expire_skill_draft_generations,
    generate_skill_draft,
)
from uniffy.domains.audit.jobs.contracts import (
    AUDIT_JOB_REFS,
    AUDIT_SCHEDULED_JOB_REFS,
    PROVISION_AUDIT_PARTITIONS_SCHEDULE,
)
from uniffy.domains.audit.jobs.jobs import (
    PROVISION_AUDIT_PARTITIONS_JOB_TIMEOUT_SECONDS,
    provision_audit_partitions,
)
from uniffy.domains.billing.jobs.contracts import (
    APPLY_EVENT,
    BILLING_APPLY_EVENT_TIMEOUT_SECONDS,
    BILLING_CALL_RESULT_SECONDS,
    BILLING_CALL_WAIT_SECONDS,
    BILLING_CUSTOMER_TIMEOUT_SECONDS,
    BILLING_JOB_REFS,
    BILLING_REAPPLY_CAPS_TIMEOUT_SECONDS,
    BILLING_RECONCILE_TIMEOUT_SECONDS,
    BILLING_SCHEDULED_JOB_REFS,
    BILLING_SYNC_PRICES_TIMEOUT_SECONDS,
    CANCEL_FOR_DELETED_ORG,
    CLOSE_STALE_CHECKOUT,
    CONFIRM_CHECKOUT,
    CREATE_CHECKOUT,
    CREATE_CUSTOM_PRICE,
    CREATE_PORTAL_SESSION,
    CREATE_TERMS_PRICE,
    LIST_INVOICES,
    MOVE_PRICE,
    PREVIEW_CHANGE,
    REAPPLY_CAPS,
    RECONCILE_SCHEDULE,
    SETTLE_CUSTOMER,
    SYNC_CONTACT,
    SYNC_PRICES_SCHEDULE,
    UPDATE_SUBSCRIPTION,
)
from uniffy.domains.billing.jobs.customer import (
    CUSTOMER_JOB_MAX_TRIES,
    settle_customer,
    sync_contact,
)
from uniffy.domains.billing.jobs.events import (
    EVENT_JOB_MAX_TRIES,
    apply_event,
    cancel_for_deleted_org,
)
from uniffy.domains.billing.jobs.jobs import (
    close_stale_checkout,
    confirm_checkout,
    create_checkout,
    create_custom_price,
    create_portal_session,
    create_terms_price,
    list_invoices,
    move_price,
    preview_change,
    update_subscription,
)
from uniffy.domains.billing.jobs.maintenance import reconcile_billing, sync_billing_prices
from uniffy.domains.billing.jobs.reapply import reapply_caps
from uniffy.domains.calls.jobs.contracts import (
    CALLS_JOB_REFS,
    CALLS_SCHEDULED_JOB_REFS,
    CLEANUP_ORPHAN_CALL_ROOMS_SCHEDULE,
    FLUSH_CALL_HISTORY_SCHEDULE,
    MONITOR_CALLS_SCHEDULE,
    RECONCILE_CALLS_SCHEDULE,
)
from uniffy.domains.calls.jobs.jobs import (
    CALL_MAINTENANCE_JOB_TIMEOUT_SECONDS,
    cleanup_orphan_call_rooms,
    flush_call_history,
    reconcile_calls,
)
from uniffy.domains.calls.jobs.monitoring import CALLS_MONITORING_TIMEOUT_SECONDS, monitor_calls
from uniffy.domains.chat.jobs.contracts import (
    AUTO_UNMUTE_CHANNELS_SCHEDULE,
    CHAT_JOB_REFS,
    CHAT_SCHEDULED_JOB_REFS,
    DELIVER_CHAT_MESSAGE,
    FLUSH_CHAT_READ_CURSORS_SCHEDULE,
    FLUSH_CHAT_SEARCH_ACL_REFRESHES_SCHEDULE,
    POST_SEND_CHAT_MESSAGE,
    RECOVER_CHAT_DELIVERIES_SCHEDULE,
    REFRESH_CHAT_SEARCH_ACL,
)
from uniffy.domains.chat.jobs.delivery import deliver_chat_message, recover_chat_deliveries
from uniffy.domains.chat.jobs.jobs import (
    auto_unmute_channels,
    flush_chat_search_acl_refreshes,
    post_send_chat_message,
    refresh_chat_search_acl,
)
from uniffy.domains.chat.reads.flush import flush_chat_read_cursors
from uniffy.domains.directory.collaborators.jobs.contracts import (
    COLLABORATOR_JOB_REFS,
    COLLABORATOR_SCHEDULED_JOB_REFS,
    DERIVE_COLLABORATOR_ACTIVITY_SCHEDULE,
)
from uniffy.domains.directory.collaborators.jobs.jobs import derive_collaborator_activity
from uniffy.domains.directory.sync.jobs.contracts import (
    DIRECTORY_JOB_REFS,
    DIRECTORY_SCHEDULED_JOB_REFS,
    SYNC_IDENTITY_SOURCE,
)
from uniffy.domains.directory.sync.jobs.jobs import (
    SYNC_IDENTITY_SOURCE_JOB_TIMEOUT_SECONDS,
    sync_identity_source,
)
from uniffy.domains.files.jobs.attachments import reconcile_pending_inline_attachments
from uniffy.domains.files.jobs.content import extract_document_content
from uniffy.domains.files.jobs.contracts import (
    DELETE_S3_OBJECT,
    EXTRACT_AUDIO_METADATA,
    EXTRACT_DOCUMENT_CONTENT,
    EXTRACT_IMAGE_METADATA,
    FILE_JOB_REFS,
    FILE_SCHEDULED_JOB_REFS,
    GENERATE_IMAGE_THUMBNAIL,
    GENERATE_PDF_THUMBNAIL,
    GENERATE_PLAYBACK_RENDITION,
    GENERATE_VIDEO_THUMBNAIL,
    REAP_EXPIRED_MULTIPART_UPLOADS,
    REAP_EXPIRED_MULTIPART_UPLOADS_SCHEDULE,
    RECALCULATE_ALL_STORAGE_USAGE_SCHEDULE,
    RECONCILE_INLINE_ATTACHMENTS_SCHEDULE,
    RECOVER_PENDING_FILE_PROCESSING_SCHEDULE,
    TRANSCODE_VIDEO_TO_MP4,
)
from uniffy.domains.files.jobs.jobs import recover_pending_file_processing
from uniffy.domains.files.jobs.metadata import extract_audio_metadata, extract_image_metadata
from uniffy.domains.files.jobs.multipart import (
    REAP_MULTIPART_UPLOADS_JOB_TIMEOUT_SECONDS,
    reap_expired_multipart_uploads,
)
from uniffy.domains.files.jobs.quota import recalculate_all_storage_usage
from uniffy.domains.files.jobs.renditions import generate_playback_rendition
from uniffy.domains.files.jobs.settings import MEDIA_SETTINGS
from uniffy.domains.files.jobs.thumbnails import (
    generate_image_thumbnail,
    generate_pdf_thumbnail,
    generate_video_thumbnail,
)
from uniffy.domains.files.jobs.transcode import (
    TRANSCODE_JOB_TIMEOUT_SECONDS,
    delete_s3_object,
    transcode_video_to_mp4,
)
from uniffy.domains.mail.jobs.contracts import MAIL_JOB_REFS, MAIL_SCHEDULED_JOB_REFS, SEND_EMAIL
from uniffy.domains.mail.jobs.jobs import send_email
from uniffy.domains.notifications.jobs.contracts import (
    DELIVER_NOTIFICATION_OUTBOX,
    DELIVER_PUSH_NOTIFICATION,
    DISPATCH_NOTIFICATION_EMAILS,
    DISPATCH_NOTIFICATION_EMAILS_SCHEDULE,
    NOTIFICATION_JOB_REFS,
    NOTIFICATION_SCHEDULED_JOB_REFS,
    RECOVER_NOTIFICATION_EVENTS_SCHEDULE,
    SEND_NOTIFICATION_DIGEST,
    SEND_NOTIFICATION_EMAIL,
)
from uniffy.domains.notifications.jobs.email import (
    dispatch_notification_emails,
    send_notification_digest,
    send_notification_email,
)
from uniffy.domains.notifications.jobs.events import (
    deliver_notification_outbox,
    recover_notification_events,
)
from uniffy.domains.notifications.jobs.jobs import (
    deliver_push_notification,
    process_notification_event,
)
from uniffy.domains.permissions.jobs.contracts import (
    PERMISSION_JOB_REFS,
    PERMISSION_SCHEDULED_JOB_REFS,
    REINDEX_ORG_CONTENT_FOR_DEFAULTS,
)
from uniffy.domains.permissions.jobs.jobs import reindex_org_content_for_defaults
from uniffy.domains.platform.jobs.contracts import (
    NOTIFY_PENDING_ORG_PURGES_SCHEDULE,
    PLATFORM_JOB_REFS,
    PLATFORM_SCHEDULED_JOB_REFS,
)
from uniffy.domains.platform.jobs.jobs import (
    NOTIFY_PENDING_ORG_PURGES_JOB_TIMEOUT_SECONDS,
    notify_pending_org_purges,
)
from uniffy.domains.platform.support.jobs.contracts import (
    EXPIRE_SUPPORT_SESSIONS_SCHEDULE,
    SUPPORT_SESSION_JOB_REFS,
    SUPPORT_SESSION_SCHEDULED_JOB_REFS,
)
from uniffy.domains.platform.support.jobs.jobs import (
    EXPIRE_SUPPORT_SESSIONS_JOB_TIMEOUT_SECONDS,
    expire_support_sessions,
)
from uniffy.domains.projects.jobs.contracts import (
    CHECK_TASK_DUE_DATES_SCHEDULE,
    FLUSH_PROJECT_SEARCH_ACL_REFRESHES_SCHEDULE,
    PAUSE_OVERRUN_TIMERS_SCHEDULE,
    PROJECT_JOB_REFS,
    PROJECT_SCHEDULED_JOB_REFS,
    PRUNE_TASK_REMOVALS_SCHEDULE,
    REFRESH_PROJECT_SEARCH_ACL,
    TIMESHEET_PERIODS_SCHEDULE,
)
from uniffy.domains.projects.jobs.jobs import (
    check_task_due_dates,
    flush_project_search_acl_refreshes,
    pause_overrun_timers,
    prune_task_removals,
    refresh_project_search_acl,
    run_timesheet_periods,
)
from uniffy.domains.scheduling.calendar.jobs.connections import (
    DISCOVERY_JOB_TIMEOUT_SECONDS,
    PUSH_JOB_TIMEOUT_SECONDS,
    SYNC_JOB_TIMEOUT_SECONDS,
    discover_connection_calendars,
    dispatch_calendar_connections,
    push_calendar_change,
    sync_connected_calendar,
)
from uniffy.domains.scheduling.calendar.jobs.contracts import (
    CALENDAR_JOB_REFS,
    CALENDAR_SCHEDULED_JOB_REFS,
    CHECK_CALENDAR_FEED,
    CHECK_CALENDAR_REMINDERS_SCHEDULE,
    CLEANUP_CALENDAR_CONNECTION,
    CLEANUP_JOB_TIMEOUT_SECONDS,
    CLEANUP_RETRY_DELAYS_SECONDS,
    COMPLETE_CALENDAR_CONNECTION,
    CONNECT_JOB_TIMEOUT_SECONDS,
    CONNECT_RESULT_SECONDS,
    DISCOVER_CONNECTION_CALENDARS,
    DISPATCH_CALENDAR_CONNECTIONS_SCHEDULE,
    DISPATCH_CALENDAR_SUBSCRIPTIONS_SCHEDULE,
    DISPATCH_EVENT_MAIL_SCHEDULE,
    FLUSH_CALENDAR_SEARCH_ACL_REFRESHES_SCHEDULE,
    PUSH_CALENDAR_CHANGE,
    REFRESH_CALENDAR_SEARCH_ACL,
    REFRESH_CALENDAR_SUBSCRIPTION,
    SEND_EVENT_MAIL,
    SYNC_CONNECTED_CALENDAR,
)
from uniffy.domains.scheduling.calendar.jobs.event_mail import (
    dispatch_calendar_event_mail,
    send_calendar_event_mail,
)
from uniffy.domains.scheduling.calendar.jobs.jobs import check_calendar_reminders
from uniffy.domains.scheduling.calendar.jobs.lifecycle import (
    cleanup_calendar_connection,
    complete_calendar_connection,
)
from uniffy.domains.scheduling.calendar.jobs.search import (
    flush_calendar_search_acl_refreshes,
    refresh_calendar_search_acl,
)
from uniffy.domains.scheduling.calendar.jobs.subscriptions import (
    CHECK_JOB_TIMEOUT_SECONDS,
    CHECK_RESULT_SECONDS,
    REFRESH_JOB_TIMEOUT_SECONDS,
    check_calendar_feed,
    dispatch_calendar_subscription_refreshes,
    refresh_calendar_subscription,
)
from uniffy.domains.search.jobs.contracts import (
    FLUSH_SEARCH_REMOVALS,
    FLUSH_SEARCH_REMOVALS_SCHEDULE,
    REINDEX_RENAMED_CONTENT,
    SEARCH_JOB_REFS,
    SEARCH_SCHEDULED_JOB_REFS,
)
from uniffy.domains.search.jobs.jobs import (
    FLUSH_SEARCH_REMOVALS_JOB_TIMEOUT_SECONDS,
    flush_search_removals,
    reindex_renamed_content,
)
from uniffy.domains.tags.jobs.contracts import (
    REINDEX_TAG_DOC,
    REINDEX_TAG_URNS,
    TAG_JOB_REFS,
    TAG_SCHEDULED_JOB_REFS,
)
from uniffy.domains.tags.jobs.jobs import reindex_tag_doc, reindex_tag_urns
from uniffy.domains.users.jobs.contracts import (
    ERASE_DUE_ACCOUNTS,
    PROCESS_ACCOUNT_DELETIONS_SCHEDULE,
    USERS_JOB_REFS,
    USERS_SCHEDULED_JOB_REFS,
)
from uniffy.domains.users.jobs.jobs import (
    PROCESS_ACCOUNT_DELETIONS_JOB_TIMEOUT_SECONDS,
    process_account_deletions,
)
from uniffy.workers.registration import (
    JobHandler,
    JobRegistration,
    ScheduledJobRegistration,
    build_worker_definitions,
    validate_job_catalogs,
)


def _bind(ref: JobRef, handler: JobHandler, **options: Any) -> JobRegistration:
    return JobRegistration(ref=ref, handler=handler, **options)


def _bind_schedule(
    ref: JobRef,
    handler: JobHandler,
    **schedule: Any,
) -> ScheduledJobRegistration:
    return ScheduledJobRegistration(ref=ref, handler=handler, **schedule)


MEDIA_JOB_REGISTRATIONS = (
    _bind(GENERATE_IMAGE_THUMBNAIL, generate_image_thumbnail),
    _bind(GENERATE_PDF_THUMBNAIL, generate_pdf_thumbnail),
    _bind(GENERATE_VIDEO_THUMBNAIL, generate_video_thumbnail),
    _bind(
        GENERATE_PLAYBACK_RENDITION,
        generate_playback_rendition,
        timeout=MEDIA_SETTINGS.job_timeout,
        keep_result=0,
    ),
    _bind(
        TRANSCODE_VIDEO_TO_MP4,
        transcode_video_to_mp4,
        timeout=TRANSCODE_JOB_TIMEOUT_SECONDS,
        keep_result=0,
    ),
    _bind(EXTRACT_IMAGE_METADATA, extract_image_metadata),
    _bind(EXTRACT_AUDIO_METADATA, extract_audio_metadata),
    _bind(EXTRACT_DOCUMENT_CONTENT, extract_document_content),
)

CORE_JOB_REGISTRATIONS = (
    _bind(DELETE_S3_OBJECT, delete_s3_object),
    _bind(PROCESS_NOTIFICATION_EVENT, process_notification_event),
    _bind(DELIVER_NOTIFICATION_OUTBOX, deliver_notification_outbox),
    _bind(DELIVER_PUSH_NOTIFICATION, deliver_push_notification),
    _bind(SEND_EMAIL, send_email),
    _bind(SEND_NOTIFICATION_EMAIL, send_notification_email),
    _bind(SEND_NOTIFICATION_DIGEST, send_notification_digest),
    _bind(DISPATCH_NOTIFICATION_EMAILS, dispatch_notification_emails),
    _bind(SEND_EVENT_MAIL, send_calendar_event_mail),
    _bind(REINDEX_TAG_URNS, reindex_tag_urns),
    _bind(REINDEX_TAG_DOC, reindex_tag_doc),
    _bind(
        REAP_EXPIRED_MULTIPART_UPLOADS,
        reap_expired_multipart_uploads,
        timeout=REAP_MULTIPART_UPLOADS_JOB_TIMEOUT_SECONDS,
    ),
    _bind(REINDEX_ORG_CONTENT_FOR_DEFAULTS, reindex_org_content_for_defaults),
    _bind(
        ERASE_DUE_ACCOUNTS,
        process_account_deletions,
        timeout=PROCESS_ACCOUNT_DELETIONS_JOB_TIMEOUT_SECONDS,
        keep_result=0,
    ),
    # No kept result, so the reconcile schedule can restart a sweep as soon as a run ends.
    _bind(
        REAPPLY_CAPS,
        reapply_caps,
        timeout=BILLING_REAPPLY_CAPS_TIMEOUT_SECONDS,
        keep_result=0,
    ),
    _bind(PROJECT_REALTIME_DOCUMENT, project_realtime_document),
    # Retries come from the dispatcher; a kept result would also dedupe the next pass.
    _bind(
        CHECKPOINT_REALTIME_DOCUMENT,
        checkpoint_realtime_document,
        timeout=CHECKPOINT_JOB_TIMEOUT_SECONDS,
        keep_result=0,
        max_tries=1,
    ),
    _bind(REINDEX_RENAMED_CONTENT, reindex_renamed_content),
    _bind(
        FLUSH_SEARCH_REMOVALS,
        flush_search_removals,
        timeout=FLUSH_SEARCH_REMOVALS_JOB_TIMEOUT_SECONDS,
    ),
    _bind(REFRESH_CHAT_SEARCH_ACL, refresh_chat_search_acl),
    _bind(POST_SEND_CHAT_MESSAGE, post_send_chat_message),
    _bind(DELIVER_CHAT_MESSAGE, deliver_chat_message),
    _bind(REFRESH_PROJECT_SEARCH_ACL, refresh_project_search_acl),
    _bind(REFRESH_CALENDAR_SEARCH_ACL, refresh_calendar_search_acl),
)

EGRESS_JOB_REGISTRATIONS = (
    _bind(
        RUN_SKILL_EVALUATION,
        run_skill_evaluation,
        timeout=EVALUATION_TIMEOUT_SECONDS + 30,
        max_tries=1,
    ),
    _bind(
        GENERATE_SKILL_DRAFT,
        generate_skill_draft,
        timeout=GENERATION_TIMEOUT_SECONDS + 30,
        max_tries=1,
    ),
    _bind(RESPOND_TO_CHAT_MESSAGE, respond_to_chat_message),
    _bind(
        DELIVER_CHAT_TRIGGER, deliver_chat_trigger, timeout=CHAT_TRIGGER_TIMEOUT_SECONDS, max_tries=1
    ),
    _bind(
        COMPACT_SESSION,
        compact_session,
        timeout=COMPACT_SESSION_JOB_TIMEOUT_SECONDS,
    ),
    # An agent run is never started twice: the tools of a run that was cut off may have acted.
    _bind(EXECUTE_SINGLE_AGENT_CRON_TASK, execute_single_agent_cron_task, max_tries=1),
    _bind(
        RUN_AGENT_SESSION,
        run_agent_session,
        timeout=RUN_AGENT_SESSION_JOB_TIMEOUT_SECONDS,
        max_tries=1,
    ),
    _bind(DELETE_RUN_STREAM, delete_run_stream),
    _bind(
        SYNC_IDENTITY_SOURCE,
        sync_identity_source,
        timeout=SYNC_IDENTITY_SOURCE_JOB_TIMEOUT_SECONDS,
    ),
    _bind(
        REFRESH_CALENDAR_SUBSCRIPTION,
        refresh_calendar_subscription,
        timeout=REFRESH_JOB_TIMEOUT_SECONDS,
        max_tries=1,
    ),
    _bind(
        CHECK_CALENDAR_FEED,
        check_calendar_feed,
        timeout=CHECK_JOB_TIMEOUT_SECONDS,
        keep_result=CHECK_RESULT_SECONDS,
        max_tries=1,
    ),
    _bind(
        COMPLETE_CALENDAR_CONNECTION,
        complete_calendar_connection,
        timeout=CONNECT_JOB_TIMEOUT_SECONDS + 5,
        keep_result=CONNECT_RESULT_SECONDS,
        max_tries=1,
    ),
    _bind(
        CLEANUP_CALENDAR_CONNECTION,
        cleanup_calendar_connection,
        timeout=CLEANUP_JOB_TIMEOUT_SECONDS + 5,
        keep_result=0,
        max_tries=len(CLEANUP_RETRY_DELAYS_SECONDS) + 1,
    ),
    _bind(
        DISCOVER_CONNECTION_CALENDARS,
        discover_connection_calendars,
        timeout=DISCOVERY_JOB_TIMEOUT_SECONDS,
        max_tries=1,
    ),
    _bind(
        SYNC_CONNECTED_CALENDAR,
        sync_connected_calendar,
        timeout=SYNC_JOB_TIMEOUT_SECONDS,
        max_tries=1,
    ),
    _bind(
        PUSH_CALENDAR_CHANGE,
        push_calendar_change,
        timeout=PUSH_JOB_TIMEOUT_SECONDS,
        max_tries=1,
    ),
    # The API waits on these; a retry would act after the owner was told it failed.
    *(
        _bind(
            ref,
            handler,
            timeout=BILLING_CALL_WAIT_SECONDS,
            keep_result=BILLING_CALL_RESULT_SECONDS,
            max_tries=1,
        )
        for ref, handler in (
            (CREATE_CHECKOUT, create_checkout),
            (CONFIRM_CHECKOUT, confirm_checkout),
            (CREATE_PORTAL_SESSION, create_portal_session),
            (PREVIEW_CHANGE, preview_change),
            (UPDATE_SUBSCRIPTION, update_subscription),
            (LIST_INVOICES, list_invoices),
            (CREATE_TERMS_PRICE, create_terms_price),
            (CREATE_CUSTOM_PRICE, create_custom_price),
            # Also queued unwaited for a whole plan; a lost move stays visible as behind.
            (MOVE_PRICE, move_price),
        )
    ),
    _bind(
        CLOSE_STALE_CHECKOUT,
        close_stale_checkout,
        timeout=BILLING_CALL_WAIT_SECONDS,
        keep_result=0,
        max_tries=1,
    ),
    # No kept result, so the reconcile sweep can queue an event again as soon as a run ends.
    _bind(
        APPLY_EVENT,
        apply_event,
        timeout=BILLING_APPLY_EVENT_TIMEOUT_SECONDS,
        keep_result=0,
        max_tries=EVENT_JOB_MAX_TRIES,
    ),
    _bind(
        CANCEL_FOR_DELETED_ORG,
        cancel_for_deleted_org,
        timeout=BILLING_APPLY_EVENT_TIMEOUT_SECONDS,
        keep_result=0,
        max_tries=EVENT_JOB_MAX_TRIES,
    ),
    _bind(
        SYNC_CONTACT,
        sync_contact,
        timeout=BILLING_CUSTOMER_TIMEOUT_SECONDS,
        keep_result=0,
        max_tries=CUSTOMER_JOB_MAX_TRIES,
    ),
    _bind(
        SETTLE_CUSTOMER,
        settle_customer,
        timeout=BILLING_CUSTOMER_TIMEOUT_SECONDS,
        keep_result=0,
        max_tries=CUSTOMER_JOB_MAX_TRIES,
    ),
)

CORE_SCHEDULED_REGISTRATIONS = (
    _bind_schedule(RECOVER_REALTIME_PROJECTIONS_SCHEDULE, recover_realtime_projections),
    _bind_schedule(
        DISPATCH_REALTIME_CHECKPOINTS_SCHEDULE,
        dispatch_realtime_checkpoints,
        second=None,
        timeout=DISPATCH_JOB_TIMEOUT_SECONDS,
        quiet=True,
    ),
    _bind_schedule(
        MAINTAIN_REALTIME_BUFFER_SCHEDULE,
        maintain_realtime_buffer,
        second=(40,),
        timeout=MAINTENANCE_JOB_TIMEOUT_SECONDS,
    ),
    _bind_schedule(RECONCILE_INLINE_ATTACHMENTS_SCHEDULE, reconcile_pending_inline_attachments),
    _bind_schedule(
        RECOVER_CHAT_DELIVERIES_SCHEDULE,
        recover_chat_deliveries,
        second=(0, 10, 20, 30, 40, 50),
    ),
    _bind_schedule(
        RECOVER_CHAT_TRIGGERS_SCHEDULE,
        recover_chat_triggers,
        second=(5, 15, 25, 35, 45, 55),
    ),
    _bind_schedule(
        RECOVER_NOTIFICATION_EVENTS_SCHEDULE,
        recover_notification_events,
        second=(0, 10, 20, 30, 40, 50),
    ),
    _bind_schedule(EXPIRE_SKILL_EVALUATIONS_SCHEDULE, expire_skill_evaluations),
    _bind_schedule(EXPIRE_SKILL_DRAFT_GENERATIONS_SCHEDULE, expire_skill_draft_generations),
    _bind_schedule(
        CHECK_CALENDAR_REMINDERS_SCHEDULE,
        check_calendar_reminders,
    ),
    _bind_schedule(
        DISPATCH_EVENT_MAIL_SCHEDULE,
        dispatch_calendar_event_mail,
    ),
    _bind_schedule(
        DISPATCH_CALENDAR_SUBSCRIPTIONS_SCHEDULE,
        dispatch_calendar_subscription_refreshes,
    ),
    _bind_schedule(
        DISPATCH_CALENDAR_CONNECTIONS_SCHEDULE,
        dispatch_calendar_connections,
        second=(30,),
    ),
    _bind_schedule(
        CHECK_TASK_DUE_DATES_SCHEDULE,
        check_task_due_dates,
    ),
    _bind_schedule(
        DISPATCH_NOTIFICATION_EMAILS_SCHEDULE,
        dispatch_notification_emails,
        second=(10,),
    ),
    _bind_schedule(
        FLUSH_CHAT_READ_CURSORS_SCHEDULE,
        flush_chat_read_cursors,
        second=(0, 30),
    ),
    _bind_schedule(
        FLUSH_CHAT_SEARCH_ACL_REFRESHES_SCHEDULE,
        flush_chat_search_acl_refreshes,
        second=(15,),
    ),
    _bind_schedule(
        FLUSH_PROJECT_SEARCH_ACL_REFRESHES_SCHEDULE,
        flush_project_search_acl_refreshes,
        second=(25,),
    ),
    _bind_schedule(
        PAUSE_OVERRUN_TIMERS_SCHEDULE,
        pause_overrun_timers,
        minute=(0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55),
    ),
    _bind_schedule(TIMESHEET_PERIODS_SCHEDULE, run_timesheet_periods, minute=(7,)),
    _bind_schedule(PRUNE_TASK_REMOVALS_SCHEDULE, prune_task_removals, hour=3, minute=40),
    _bind_schedule(
        FLUSH_CALENDAR_SEARCH_ACL_REFRESHES_SCHEDULE,
        flush_calendar_search_acl_refreshes,
        second=(35,),
    ),
    _bind_schedule(
        AUTO_UNMUTE_CHANNELS_SCHEDULE,
        auto_unmute_channels,
        second=(0,),
    ),
    _bind_schedule(
        DERIVE_COLLABORATOR_ACTIVITY_SCHEDULE,
        derive_collaborator_activity,
        hour=4,
        minute=20,
    ),
    _bind_schedule(
        RECALCULATE_ALL_STORAGE_USAGE_SCHEDULE,
        recalculate_all_storage_usage,
        hour=3,
        minute=0,
    ),
    _bind_schedule(
        REAP_EXPIRED_MULTIPART_UPLOADS_SCHEDULE,
        reap_expired_multipart_uploads,
        minute=(0,),
        timeout=REAP_MULTIPART_UPLOADS_JOB_TIMEOUT_SECONDS,
    ),
    _bind_schedule(
        RECOVER_PENDING_FILE_PROCESSING_SCHEDULE,
        recover_pending_file_processing,
        minute=(1, 6, 11, 16, 21, 26, 31, 36, 41, 46, 51, 56),
    ),
    _bind_schedule(
        NOTIFY_PENDING_ORG_PURGES_SCHEDULE,
        notify_pending_org_purges,
        hour=2,
        minute=15,
        timeout=NOTIFY_PENDING_ORG_PURGES_JOB_TIMEOUT_SECONDS,
    ),
    _bind_schedule(
        PROCESS_ACCOUNT_DELETIONS_SCHEDULE,
        process_account_deletions,
        minute=20,
        timeout=PROCESS_ACCOUNT_DELETIONS_JOB_TIMEOUT_SECONDS,
    ),
    _bind_schedule(
        EXPIRE_SUPPORT_SESSIONS_SCHEDULE,
        expire_support_sessions,
        timeout=EXPIRE_SUPPORT_SESSIONS_JOB_TIMEOUT_SECONDS,
    ),
    _bind_schedule(
        FLUSH_CALL_HISTORY_SCHEDULE, flush_call_history, second=(0, 10, 20, 30, 40, 50), timeout=90
    ),
    _bind_schedule(MONITOR_CALLS_SCHEDULE, monitor_calls, timeout=CALLS_MONITORING_TIMEOUT_SECONDS),
    _bind_schedule(
        RECONCILE_CALLS_SCHEDULE,
        reconcile_calls,
        minute=(0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55),
        timeout=CALL_MAINTENANCE_JOB_TIMEOUT_SECONDS,
    ),
    _bind_schedule(
        CLEANUP_ORPHAN_CALL_ROOMS_SCHEDULE,
        cleanup_orphan_call_rooms,
        minute=(30,),
        timeout=CALL_MAINTENANCE_JOB_TIMEOUT_SECONDS,
    ),
    _bind_schedule(
        FLUSH_SEARCH_REMOVALS_SCHEDULE,
        flush_search_removals,
        minute=(2, 7, 12, 17, 22, 27, 32, 37, 42, 47, 52, 57),
        timeout=FLUSH_SEARCH_REMOVALS_JOB_TIMEOUT_SECONDS,
    ),
    _bind_schedule(
        PROVISION_AUDIT_PARTITIONS_SCHEDULE,
        provision_audit_partitions,
        hour=1,
        minute=7,
        timeout=PROVISION_AUDIT_PARTITIONS_JOB_TIMEOUT_SECONDS,
    ),
)

EGRESS_SCHEDULED_REGISTRATIONS = (
    _bind_schedule(
        EXECUTE_AGENT_CRON_TASKS_SCHEDULE,
        execute_agent_cron_tasks,
    ),
    _bind_schedule(
        RECONCILE_SCHEDULE,
        reconcile_billing,
        second=(5,),
        timeout=BILLING_RECONCILE_TIMEOUT_SECONDS,
    ),
    # Stripe is asked only while a paid plan's current terms have no price recorded.
    _bind_schedule(
        SYNC_PRICES_SCHEDULE,
        sync_billing_prices,
        minute=(3, 13, 23, 33, 43, 53),
        second=(35,),
        run_at_startup=True,
        timeout=BILLING_SYNC_PRICES_TIMEOUT_SECONDS,
    ),
)

_JOB_REFS = (
    *EVENT_JOB_REFS,
    *CHAT_INTEGRATION_JOB_REFS,
    *CRON_JOB_REFS,
    *RUNTIME_JOB_REFS,
    *SESSION_JOB_REFS,
    *SKILL_JOB_REFS,
    *EVALUATION_JOB_REFS,
    *AUDIT_JOB_REFS,
    *BILLING_JOB_REFS,
    *CALENDAR_JOB_REFS,
    *CALLS_JOB_REFS,
    *CHAT_JOB_REFS,
    *FILE_JOB_REFS,
    *MAIL_JOB_REFS,
    *NOTIFICATION_JOB_REFS,
    *DIRECTORY_JOB_REFS,
    *COLLABORATOR_JOB_REFS,
    *PERMISSION_JOB_REFS,
    *PLATFORM_JOB_REFS,
    *USERS_JOB_REFS,
    *SUPPORT_SESSION_JOB_REFS,
    *PROJECT_JOB_REFS,
    *REALTIME_JOB_REFS,
    *SEARCH_JOB_REFS,
    *TAG_JOB_REFS,
)
_SCHEDULED_JOB_REFS = (
    *EVENT_SCHEDULED_JOB_REFS,
    *CHAT_INTEGRATION_SCHEDULED_JOB_REFS,
    *CRON_SCHEDULED_JOB_REFS,
    *RUNTIME_SCHEDULED_JOB_REFS,
    *SESSION_SCHEDULED_JOB_REFS,
    *SKILL_SCHEDULED_JOB_REFS,
    *EVALUATION_SCHEDULED_JOB_REFS,
    *AUDIT_SCHEDULED_JOB_REFS,
    *BILLING_SCHEDULED_JOB_REFS,
    *CALENDAR_SCHEDULED_JOB_REFS,
    *CALLS_SCHEDULED_JOB_REFS,
    *CHAT_SCHEDULED_JOB_REFS,
    *FILE_SCHEDULED_JOB_REFS,
    *MAIL_SCHEDULED_JOB_REFS,
    *NOTIFICATION_SCHEDULED_JOB_REFS,
    *DIRECTORY_SCHEDULED_JOB_REFS,
    *COLLABORATOR_SCHEDULED_JOB_REFS,
    *PERMISSION_SCHEDULED_JOB_REFS,
    *PLATFORM_SCHEDULED_JOB_REFS,
    *USERS_SCHEDULED_JOB_REFS,
    *SUPPORT_SESSION_SCHEDULED_JOB_REFS,
    *PROJECT_SCHEDULED_JOB_REFS,
    *REALTIME_SCHEDULED_JOB_REFS,
    *SEARCH_SCHEDULED_JOB_REFS,
    *TAG_SCHEDULED_JOB_REFS,
)

validate_job_catalogs(
    (*CORE_JOB_REGISTRATIONS, *EGRESS_JOB_REGISTRATIONS, *MEDIA_JOB_REGISTRATIONS),
    (*CORE_SCHEDULED_REGISTRATIONS, *EGRESS_SCHEDULED_REGISTRATIONS),
    _JOB_REFS,
    _SCHEDULED_JOB_REFS,
)

_core_definitions = build_worker_definitions(
    QueueName.CORE,
    CORE_JOB_REGISTRATIONS,
    CORE_SCHEDULED_REGISTRATIONS,
)
_egress_definitions = build_worker_definitions(
    QueueName.EGRESS,
    EGRESS_JOB_REGISTRATIONS,
    EGRESS_SCHEDULED_REGISTRATIONS,
)

_media_definitions = build_worker_definitions(QueueName.MEDIA, MEDIA_JOB_REGISTRATIONS)

CORE_JOBS = _core_definitions.functions
CORE_CRON_JOBS = _core_definitions.cron_jobs
EGRESS_JOBS = _egress_definitions.functions
EGRESS_CRON_JOBS = _egress_definitions.cron_jobs
MEDIA_JOBS = _media_definitions.functions

__all__ = [
    "CORE_CRON_JOBS",
    "CORE_JOBS",
    "CORE_JOB_REGISTRATIONS",
    "CORE_SCHEDULED_REGISTRATIONS",
    "EGRESS_CRON_JOBS",
    "EGRESS_JOBS",
    "EGRESS_JOB_REGISTRATIONS",
    "EGRESS_SCHEDULED_REGISTRATIONS",
    "MEDIA_JOBS",
    "MEDIA_JOB_REGISTRATIONS",
]
