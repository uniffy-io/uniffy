---
title: Upgrade Uniffy
description: Upgrade self hosted Uniffy on a virtual machine or on Kubernetes. Back up the database, install the new release, verify it, and return to the previous version if needed.
sidebar:
  label: Upgrades
  order: 10
---

An upgrade installs a new release and updates the database schema. Uniffy is unavailable for about one minute on a virtual machine. On Kubernetes, plan a short maintenance window.

## Before you upgrade

- Read the release notes. They also state when a data store or the Gateway needs a newer version.
- Create a database dump. On a virtual machine the upgrade command does this.
- Upgrade one major version at a time.
- Use the same release for all images: `uniffy`, `uniffy-media-worker` and `uniffy-frontend`.

You cannot return to an earlier release without restoring the database. See [Return to the previous release](#return-to-the-previous-release).

## Virtual machine

Install the newest release:

```bash
sudo uniffy-k3s upgrade
```

Install a specific release:

```bash
sudo uniffy-k3s upgrade --version 1.2.0
```

Install the newest release and update platform components such as Envoy Gateway and CloudNativePG:

```bash
sudo uniffy-k3s upgrade --infra
```

The command verifies the release, creates a database dump, upgrades Uniffy, waits until it is healthy and confirms the version. Your settings in `/etc/uniffy/` are kept. It refuses to install an older release or to skip a major version.

### Servers without internet access

1. On a computer with internet access, download the offline bundle and [verify it](/docs/deployment/verify/).
2. Copy the bundle to the server.
3. Run the upgrade with the bundle:

   ```bash
   sudo uniffy-k3s upgrade --bundle ./uniffy-airgap-1.2.0.tar.gz
   ```

## Kubernetes

1. If you use a private registry, copy the new images with `mirror.sh`.

2. Create a database dump:

   ```bash
   pg_dump -Fc -h postgres.internal -U uniffy_owner uniffy > pre-upgrade.dump
   ```

   If the chart runs PostgreSQL, create the dump inside its pod:

   ```bash
   kubectl -n uniffy exec uniffy-postgres-0 -c postgres -- \
     pg_dump -Fc uniffy > pre-upgrade.dump
   ```

3. Upgrade the chart:

   ```bash
   helm upgrade uniffy oci://ghcr.io/uniffy-io/charts/uniffy \
     --version 1.2.0 -n uniffy -f values.yaml
   ```

   A Job runs `python -m uniffy migrate`, which updates the database schema. The new pods wait for it, and the old pods keep running until then.

4. Wait for all workloads:

   ```bash
   kubectl -n uniffy rollout status deploy/uniffy-backend
   kubectl -n uniffy rollout status deploy/uniffy-worker-core
   kubectl -n uniffy rollout status deploy/uniffy-worker-egress
   kubectl -n uniffy rollout status deploy/uniffy-worker-media
   ```

5. Verify the result:

   ```bash
   curl -f https://uniffy.example.com/healthz
   helm test uniffy -n uniffy
   ```

Upgrades without downtime are not guaranteed, because old pods can fail with the new database schema.

If the upgrade replaces LiveKit, active calls are silent for about six seconds. See [Run several LiveKit pods](/docs/deployment/calls/#run-several-livekit-pods) to avoid this.

## Without the Helm chart

1. Create a database dump.

2. Stop the backend and the workers.

3. Run `migrate` with the image and the settings of the new release, for example:

   ```bash
   docker run --rm --env-file .env ghcr.io/uniffy-io/uniffy:1.2.0 \
     python -m uniffy migrate
   ```

   It updates the database schema, the search index and the shipped content. Continue only if it ends with status 0.

4. Start the backend and all workers with the images of the new release.

5. Check `/healthz` of the backend.

[Commands](/docs/deployment/system-architecture/#commands) describes `migrate` and the command to wait for it.

## Return to the previous release

`helm rollback` restores the old pods but not the old database schema. Old pods with a new schema can damage data, so this combination is not supported.

If a release causes a problem, first check whether a patch release fixes it. To return to the previous release:

1. Stop the backend and the workers.
2. Restore the dump that you created before the upgrade. Do not restore the file bucket. It contains the records of accounts that were erased since the dump. See [Deleted accounts after a restore](/docs/deployment/backups/#deleted-accounts-after-a-restore).
3. Install the previous version of the chart.

Changes in the database since the dump are lost.

## Delete old dumps

Dumps contain all data of the database, including accounts that were deleted later. On a virtual machine the last two dumps are kept in `/var/backups/uniffy/` until newer upgrades replace them.

Delete dumps when you no longer need them. This command deletes dumps that are older than 30 days. Run it daily with cron or a systemd timer:

```bash
sudo find /var/backups/uniffy/ -type f -mtime +30 -delete
```

Dumps are not a replacement for [backups](/docs/deployment/backups/).

## Upgrade from release 0.0.9 or earlier

The names of the environment variables and the commands of the processes changed. Uniffy does not read the old names. Change them before you install the new release.

Add `UNIFFY_` in front of every name. `SMTP_HOST` becomes `UNIFFY_SMTP_HOST`. Names that already start with `UNIFFY_` stay the same, and so do the [variables of libraries](/docs/deployment/configure/#variables-of-libraries). These names change further:

| Old name | New name |
|---|---|
| `HOST` | `UNIFFY_BACKEND_HOST` |
| `PORT` | `UNIFFY_BACKEND_PORT` |
| `WORKERS` | `UNIFFY_BACKEND_PROCESSES` |
| `STREAM_DRAIN_SECONDS` | `UNIFFY_BACKEND_DRAIN_SECONDS` |
| `POSTGRES_DB` | `UNIFFY_POSTGRES_DATABASE` |
| `SQL_ECHO` | `UNIFFY_POSTGRES_ECHO` |
| `DB_POOL_SIZE` | `UNIFFY_POSTGRES_POOL_SIZE` |
| `DB_MAX_OVERFLOW` | `UNIFFY_POSTGRES_POOL_MAX_OVERFLOW` |
| `DB_POOL_RECYCLE` | `UNIFFY_POSTGRES_POOL_RECYCLE_SECONDS` |
| `DB_POOL_PRE_PING` | `UNIFFY_POSTGRES_POOL_PRE_PING` |
| `DB_POOL_PING_IDLE_SECONDS` | `UNIFFY_POSTGRES_POOL_PING_IDLE_SECONDS` |
| `DB_POOL_TIMEOUT` | `UNIFFY_POSTGRES_POOL_TIMEOUT_SECONDS` |
| `DB_STATEMENT_TIMEOUT_MS` | `UNIFFY_POSTGRES_STATEMENT_TIMEOUT_MS` |
| `DB_COMMAND_TIMEOUT` | `UNIFFY_POSTGRES_COMMAND_TIMEOUT_SECONDS` |
| `MEILISEARCH_TIMEOUT` | `UNIFFY_MEILISEARCH_TIMEOUT_SECONDS` |
| `S3_CONNECT_TIMEOUT` | `UNIFFY_S3_CONNECT_TIMEOUT_SECONDS` |
| `S3_READ_TIMEOUT` | `UNIFFY_S3_READ_TIMEOUT_SECONDS` |
| `LIVEKIT_WS_URL` | `UNIFFY_LIVEKIT_PUBLIC_URL` |
| `LIVEKIT_HOST` | `UNIFFY_LIVEKIT_URL` |
| `TURN_SERVER_URLS` | `UNIFFY_TURN_URLS` |
| `JWT_ACCESS_TOKEN_EXPIRE_MINUTES` | `UNIFFY_JWT_ACCESS_TOKEN_TTL_MINUTES` |
| `APP_MASTER_KEY` | `UNIFFY_MASTER_KEY` |
| `DEFAULT_ORG_NAME` | `UNIFFY_INITIAL_ORG_NAME` |
| `DEFAULT_ORG_SLUG` | `UNIFFY_INITIAL_ORG_SLUG` |
| `DEFAULT_SUPPORT_SESSION_DURATION_MINUTES` | `UNIFFY_SUPPORT_SESSION_DEFAULT_DURATION_MINUTES` |
| `MAX_SUPPORT_SESSION_DURATION_MINUTES` | `UNIFFY_SUPPORT_SESSION_MAX_DURATION_MINUTES` |
| `ENABLE_BREAK_GLASS_CLI` | `UNIFFY_BREAK_GLASS_ENABLED` |
| `CORE_WORKER_MAX_JOBS` | `UNIFFY_WORKER_CORE_MAX_JOBS` |
| `CORE_WORKER_POLL_DELAY` | `UNIFFY_WORKER_CORE_POLL_DELAY_SECONDS` |
| `CORE_WORKER_METRICS_PORT` | `UNIFFY_WORKER_CORE_METRICS_PORT` |
| `WORKER_JOB_TIMEOUT` | `UNIFFY_WORKER_CORE_JOB_TIMEOUT_SECONDS` |
| `EGRESS_WORKER_MAX_JOBS` | `UNIFFY_WORKER_EGRESS_MAX_JOBS` |
| `EGRESS_WORKER_POLL_DELAY` | `UNIFFY_WORKER_EGRESS_POLL_DELAY_SECONDS` |
| `EGRESS_WORKER_METRICS_PORT` | `UNIFFY_WORKER_EGRESS_METRICS_PORT` |
| `EGRESS_WORKER_JOB_TIMEOUT` | `UNIFFY_WORKER_EGRESS_JOB_TIMEOUT_SECONDS` |
| `EGRESS_WORKER_DRAIN_SECONDS` | `UNIFFY_WORKER_EGRESS_DRAIN_SECONDS` |
| `MEDIA_WORKER_MAX_JOBS` | `UNIFFY_WORKER_MEDIA_MAX_JOBS` |
| `MEDIA_WORKER_POLL_DELAY` | `UNIFFY_WORKER_MEDIA_POLL_DELAY_SECONDS` |
| `MEDIA_WORKER_METRICS_PORT` | `UNIFFY_WORKER_MEDIA_METRICS_PORT` |
| `MEDIA_WORKER_JOB_TIMEOUT` | `UNIFFY_WORKER_MEDIA_JOB_TIMEOUT_SECONDS` |
| `WORKER_KEEP_RESULT` | `UNIFFY_WORKER_KEEP_RESULT_SECONDS` |
| `WORKER_MAX_TRIES` | `UNIFFY_WORKER_MAX_TRIES` |
| `WORKER_HEALTH_CHECK_INTERVAL` | `UNIFFY_WORKER_HEALTH_CHECK_INTERVAL_SECONDS` |
| `TRANSCODE_FFMPEG_TIMEOUT` | `UNIFFY_TRANSCODE_FFMPEG_TIMEOUT_SECONDS` |

An on or off variable without a value now has its default. Write `false` to turn a setting off.

If you write your own manifests, also change the commands:

| Old command | New command |
|---|---|
| `python -m uniffy --backend` | `python -m uniffy start backend` |
| `python -m uniffy --worker-core` | `python -m uniffy start worker-core` |
| `python -m uniffy --worker-egress` | `python -m uniffy start worker-egress` |
| `python -m uniffy --worker-media` | `python -m uniffy start worker-media` |
| `python -m uniffy --mfa-reset` | `python -m uniffy mfa reset` |
| `python -m uniffy --realtime-checkpoint-now` | `python -m uniffy realtime checkpoint` |

The backend does not update the database schema when it starts. Run [`migrate`](#without-the-helm-chart) first.

## Upgrade from a release without media workers

In early releases the core worker processed media. When you upgrade from such a release:

1. Ask people to stop uploads and recordings, and wait until the core worker has finished its media jobs.
2. Upgrade Uniffy.
3. If you do not use the Helm chart, run [`migrate`](#without-the-helm-chart) and add a Deployment for the [media worker](/docs/deployment/video-processing/#deployment-without-the-helm-chart).
4. When all workers are running, upload a video that needs conversion. Check playback, thumbnails and the download of the original.

Conversions that were not finished continue on the media worker. This can take a few minutes, because a recovery job runs every five minutes.

## New releases

Uniffy does not check for new releases. Follow the [GitHub releases](https://github.com/uniffy-io/uniffy/releases), which are also available as a feed.
