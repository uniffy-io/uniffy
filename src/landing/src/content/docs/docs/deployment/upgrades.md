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

   A Job updates the database schema. The new pods wait for it, and the old pods keep running until then.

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

## Upgrade from a release without media workers

In early releases the core worker processed media. When you upgrade from such a release:

1. Ask people to stop uploads and recordings, and wait until the core worker has finished its media jobs.
2. Upgrade Uniffy.
3. If you do not use the Helm chart, add a Deployment for the [media worker](/docs/deployment/video-processing/#deployment-without-the-helm-chart).
4. When all workers are running, upload a video that needs conversion. Check playback, thumbnails and the download of the original.

Conversions that were not finished continue on the media worker. This can take a few minutes, because a recovery job runs every five minutes.

## New releases

Uniffy does not check for new releases. Follow the [GitHub releases](https://github.com/uniffy-io/uniffy/releases), which are also available as a feed.
