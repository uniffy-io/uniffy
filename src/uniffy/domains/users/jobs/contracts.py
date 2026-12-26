"""Producer-facing account background-job contracts."""

from uniffy.core.jobs import JobRecovery, JobRef, JobReliability, JobWorkload, QueueName

PROCESS_ACCOUNT_DELETIONS_SCHEDULE = JobRef(
    name="cron:process_account_deletions",
    queue=QueueName.CORE,
    workload=JobWorkload.CONTROL,
    reliability=JobReliability.DURABLE,
    recovery=JobRecovery(
        fact=(
            "login_account_deletions rows in PENDING or ERASING status past scheduled_for, "
            "and finished ones that still hold completion_address_encrypted"
        ),
        trigger="the hourly cron:process_account_deletions run picks every such row again",
    ),
)

# Runs the same pass as the schedule, for a request whose grace period is zero.
ERASE_DUE_ACCOUNTS = JobRef(
    name="erase_due_accounts",
    queue=QueueName.CORE,
    workload=JobWorkload.CONTROL,
    reliability=JobReliability.DURABLE,
    recovery=PROCESS_ACCOUNT_DELETIONS_SCHEDULE.recovery,
)

USERS_JOB_REFS = (ERASE_DUE_ACCOUNTS,)
USERS_SCHEDULED_JOB_REFS = (PROCESS_ACCOUNT_DELETIONS_SCHEDULE,)
