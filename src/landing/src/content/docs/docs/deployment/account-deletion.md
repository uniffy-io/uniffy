---
title: Delete accounts and place legal holds
description: Delete user accounts on request as a platform operator. Covers the grace period, organization owners, legal holds, overdue erasures, and monitoring.
sidebar:
  label: Account Deletion
  order: 13
---

People can delete their own account in their settings. Platform operators can schedule a deletion for a person who cannot sign in. This page describes the tasks of the operator.

## Schedule a deletion

1. Check that the request comes from the owner of the account.
2. Open the user list in the platform pages and schedule the deletion.

The account is locked and erased after the grace period. The default is 14 days. See `UNIFFY_ACCOUNT_DELETION_GRACE_DAYS` in [Environment variables](/docs/deployment/configure/#initial-setup-and-registration).

You can cancel the deletion until the erasure starts. The person can also cancel it by signing in during the grace period. To prevent this, deactivate the account first.

If a person only forgot the password, no deletion is necessary. The password reset also works while a deletion is scheduled.

### Delete without a grace period

You can skip the grace period. You must enter your password and, if you use it, a code for two factor authentication. This cannot be undone.

If the person is the only member of an organization, the organization is erased as well, within one hour. It cannot be restored.

## Organizations with an external directory

If an organization manages its members through an external directory, neither the person nor the operator can schedule the deletion. An admin of the organization must first remove the person from the directory.

## Owners of an organization

An owner cannot be deleted while the organization has other members. Transfer the ownership first:

1. Open the organization in the platform pages.
2. Select a new owner. This must be an active member and cannot be you.
3. Enter a reason and confirm with your password.

The previous owner becomes an admin. The new owner receives an email that a platform operator made the change. You receive no access to the organization.

The admins of the organization can read the reason in their audit log, also after the account is erased. Do not include the name of the previous owner.

You can transfer the ownership of a suspended organization, but not of a deleted one.

## Legal holds

A **legal hold** prevents an erasure, for example during a court case. Place it on the scheduled deletion and enter a reason. This is possible until the erasure starts, also after the planned date. You cannot place or release a hold on your own account.

While a hold is active:

- The account stays locked and is not erased.
- It does not count as overdue and no reminders are sent.
- The person is not notified. Check with your legal department whether you must inform them.
- The person can restore the account by signing in until the original date. If they request a deletion again, the hold applies to the new request.

The hold ends when an operator releases it or cancels the deletion. If you release a hold after the planned date, the erasure starts immediately. If you release it earlier, the planned date does not change.

A hold is kept when the [database is restored](/docs/deployment/backups/#deleted-accounts-after-a-restore), but the reason is not. Keep a separate record of the reason.

After the erasure, the audit log contains only that the deletion took place, when, and which operator scheduled it. The reasons are removed.

## Overdue erasures

The core worker erases accounts every hour. It first removes the credentials and sessions, then the content in each organization, then the profile. If a step fails, the next run continues with the remaining steps.

One day after the planned date, the user list shows **Erasure overdue**, with the number of attempts and the last failure. The failure consists of the step and the type of error, for example `audit: TimeoutError`. The log of the core worker contains the same step with the ID of the deletion.

An account can already have an address such as `erased-1f2e@erased.invalid` while other steps are not finished. The erasure is complete when the list shows the account as erased.

### Failures

**`organization:<id>:purge: PurgeNotReadyError`**

This is not an error. The billing of the organization must end first, and the list shows **Waits for billing**. It occurs only if billing is set up.

**`organization:<id>:mention_labels: MentionScrubIncompleteError`**

Unsaved live edits could not be read. Check that the core worker can reach Valkey.

**`cancellation_check`, `ledger` or `avatar` with any error**

The file bucket did not respond. Check the object storage and its credentials. While the bucket cannot be read, no new erasure starts.

**Any step with `TimeoutError`**

The step took too long. The next run continues from there. Investigate if the same step fails for several hours.

## Monitoring

The core worker provides these metrics on `UNIFFY_WORKER_CORE_METRICS_PORT`. They do not contain account data.

| Metric | Type | Meaning |
|---|---|---|
| `uniffy_account_erasures_overdue` | gauge | Accounts past their date that the last run left unfinished. Accounts under a legal hold do not count. |
| `uniffy_account_erasure_oldest_overdue_age_seconds` | gauge | Time since the date of the longest overdue account. `0` when none is overdue. |
| `uniffy_account_erasure_step_failures_total{step}` | counter | Steps that failed and wait for the next run. Waiting for billing to end is not a failure. |

The first two metrics are updated after each hourly run. A single failed run needs no action, because the next run repeats it. We recommend an alert after six hours:

```yaml
groups:
  - name: uniffy-account-erasure
    rules:
      - alert: UniffyAccountErasureStuck
        expr: max(uniffy_account_erasure_oldest_overdue_age_seconds) > 6 * 3600
        annotations:
          summary: An account erasure has been overdue for more than six hours
```

Add a separate alert for the core worker itself. The metrics do not change while it is not running.
