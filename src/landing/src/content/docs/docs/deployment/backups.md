---
title: Back up and restore Uniffy
description: Back up PostgreSQL, object storage, and the master key of self hosted Uniffy. Restore a deployment on a virtual machine or on Kubernetes and test your backups.
sidebar:
  label: Backups and Restore
  order: 11
---

## What to back up

You need three things to restore Uniffy:

- **PostgreSQL** contains notes, messages, tasks, permissions and settings.
- **Object storage** contains uploaded files, file versions, thumbnails and playback copies.
- **The master key** `UNIFFY_MASTER_KEY` decrypts stored secrets, such as mail passwords and API keys.

Other data needs no backup:

- **Meilisearch** contains only the search index. Uniffy rebuilds it from PostgreSQL.
- **Valkey** contains job queues and the edits of the last seconds. Keep its volume on reliable storage. See [Persistence](/docs/deployment/valkey/#persistence).
- **Temporary disks of media workers** can be deleted at any time.

## Back up the master key

The key does not change after the installation. Print it once and store it in a password manager or an offline vault:

```bash
kubectl -n uniffy get secret uniffy-secret \
  -o jsonpath='{.data.UNIFFY_MASTER_KEY}' | base64 -d
```

Check that the stored copy is identical.

## Back up PostgreSQL

### Virtual machine

CloudNativePG can write a daily base backup and all changes to an S3 bucket. You can then restore the database to any time within the retention period.

1. Create a bucket outside the server. Do not use the bucket for files, and use different credentials. If possible, use another provider and a key that can only write.

2. Create a Secret with the credentials:

   ```bash
   kubectl -n uniffy create secret generic uniffy-pg-backup-s3 \
     --from-literal=ACCESS_KEY_ID='...' \
     --from-literal=ACCESS_SECRET_KEY='...'
   ```

3. Add the backup settings to `/etc/uniffy/values.yaml`:

   ```yaml
   postgres:
     backup:
       enabled: true
       endpoint: https://s3.eu-central-1.amazonaws.com
       destinationPath: s3://acme-uniffy-pg-backups/prod
       retention: 30d
       schedule: "0 30 2 * * *"   # daily at 02:30:00, the first field is seconds
   ```

4. Apply the settings with `sudo uniffy-k3s upgrade`.

5. Check that the first backup is completed:

   ```bash
   kubectl -n uniffy get backups
   ```

### Kubernetes

Use the backup function of your PostgreSQL service or operator. Turn on continuous archiving with point in time recovery.

The PostgreSQL of the Helm chart has no backups. Create dumps yourself and store them outside the cluster:

```bash
kubectl -n uniffy exec uniffy-postgres-0 -c postgres -- \
  pg_dump -Fc uniffy > uniffy.dump
```

## Back up object storage

Back up the bucket, or turn on versioning with a retention period. The database backup does not include files.

On a virtual machine, the object storage runs on the same server. Copy the bucket or create snapshots of its volume, and store them outside the server.

If the Helm chart runs the object storage, copy the files out of its pod:

```bash
kubectl -n uniffy exec uniffy-storage-0 -c storage -- \
  tar -C /data -cf - uniffy-files > uniffy-files.tar
```

## Retention and deleted accounts

When an account is erased, its data remains in older backups until they expire. Set a retention period for every type of backup.

For PostgreSQL, use `retention`. For database dumps, see [Delete old dumps](/docs/deployment/upgrades/#delete-old-dumps).

In a bucket with versioning, deleted files remain as old versions. Add a lifecycle rule that deletes them after the same number of days. This is an example for AWS S3:

```json
{
  "Rules": [
    {
      "ID": "expire-noncurrent-versions",
      "Status": "Enabled",
      "Filter": {},
      "NoncurrentVersionExpiration": { "NoncurrentDays": 30 },
      "Expiration": { "ExpiredObjectDeleteMarker": true }
    }
  ]
}
```

## Restore

Read [Deleted accounts after a restore](#deleted-accounts-after-a-restore) before you start.

### Virtual machine

The installer creates a new database from the backup.

1. Add the source to the values file. Set `targetTime` to restore an earlier state:

   ```yaml
   postgres:
     recovery:
       source: s3://acme-uniffy-pg-backups/prod
       endpoint: https://s3.eu-central-1.amazonaws.com
       # targetTime: "2027-03-14 09:00:00+00"
   ```

2. Create `uniffy-secret` with the original values, including `UNIFFY_MASTER_KEY`, and the Secret with the backup credentials.

3. Run the installer.

4. Restore the files into the object storage.

### Kubernetes

1. Restore PostgreSQL with the tools of your service or operator.
2. Set `postgres.external.host` in the values file to the restored database.
3. Create `uniffy-secret` with the original values, including `UNIFFY_MASTER_KEY`.
4. Install the chart.

If the Helm chart runs PostgreSQL, install the chart first, stop the backend and the workers, and restore the dump. This command replaces the whole database:

```bash
kubectl -n uniffy exec -i uniffy-postgres-0 -c postgres -- \
  pg_restore --clean --if-exists --create --exit-on-error --dbname=postgres < uniffy.dump
```

If the chart runs the object storage, restore the files and restart it:

```bash
kubectl -n uniffy exec -i uniffy-storage-0 -c storage -- \
  tar -C /data -xf - < uniffy-files.tar
kubectl -n uniffy rollout restart statefulset uniffy-storage
```

If the dump comes from an older release, its database schema is older too. Delete the finished setup Job and run `helm upgrade` with the same version and values. The chart creates the Job again, and it updates the schema:

```bash
kubectl -n uniffy delete job -l app.kubernetes.io/component=migrate
```

Then start the backend and the workers again.

Without the Helm chart, run [`python -m uniffy migrate`](/docs/deployment/system-architecture/#commands) after each restore, before you start the backend and the workers.

The search index is rebuilt automatically. Search results are incomplete until this is finished.

### After a failed upgrade

Use the dump that was created before the upgrade. See [Return to the previous release](/docs/deployment/upgrades/#return-to-the-previous-release).

## Deleted accounts after a restore

A restored database contains accounts that were erased after the backup, and does not contain later changes to deletion requests. Uniffy corrects this with the **deletion ledger**. This is a set of small files in the file bucket:

- `system/account-erasures/`: erased accounts.
- `system/account-deletions/open/`: scheduled deletions.
- `system/account-deletions/cancelled/`: cancelled deletions.
- `system/account-deletions/held/`: deletions with a [legal hold](/docs/deployment/account-deletion/#legal-holds).

The files contain IDs, dates and options, but no names, email addresses or written reasons.

After a restore, the first hourly run of the core worker reads the ledger. It erases accounts again, cancels deletions that were cancelled, and restores missing requests and legal holds. Requests whose date has passed are carried out in the same run.

:::caution
Always use the newest version of these files. If you restore the bucket to the same time as the database, the ledger is also out of date. Erased accounts then return, and accounts with a cancelled deletion can be erased. A snapshot of a complete virtual machine has the same effect.
:::

Restore in this order:

1. Stop the core worker. The installation starts it automatically, so do this immediately after it:

   ```bash
   kubectl -n uniffy scale deploy/uniffy-worker-core --replicas=0
   ```

2. Restore the database and, if necessary, the file bucket.

3. Copy the newest version of `system/account-erasures/` and `system/account-deletions/` into the bucket.

4. If you do not have the newest version, set the legal holds again in the platform pages. Do this before the next step.

5. Start the core worker and check its log. If it changed deletions, it logs `account deletions were changed to match the ledger` with the numbers.

Notes:

- If the bucket cannot be read, no erasure starts. An empty bucket is read as an empty ledger.
- A restored legal hold has the reason `On hold before the database was restored`.
- New requests are written to the ledger once per hour. A request that was made less than an hour before the database was lost can be missing. The person must request it again.

## Test your backups

Test a restore every three months in a separate namespace or on another server:

1. Restore the database, the files and the master key.
2. Sign in, open a note, download a file and play a video.
3. Check that a stored credential works, for example the mail server.

### Isolate the test system

A restored copy is a complete Uniffy deployment. When its workers start, it sends pending mail, syncs calendars, runs automations and erases accounts.

- Use a separate file bucket. An erasure on the test system deletes files in its bucket.
- Use a separate mail server and, if you use billing, a separate Stripe account.
- Block network access to all other services. Mail servers and calendar apps from the admin pages are stored in the database, so environment variables do not override them.
