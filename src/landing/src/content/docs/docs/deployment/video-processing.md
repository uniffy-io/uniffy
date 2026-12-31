---
title: Configure video processing
description: Understand how Uniffy converts uploaded videos. Set limits for size, length, and parallel conversions, and plan CPU, memory, and disk for media workers.
sidebar:
  label: Video Processing
  order: 8
---

Media workers create MP4 copies of uploaded videos, so that they play in every browser. They also create thumbnails, read metadata and extract text from documents.

## How conversion works

1. A person uploads a video. The original is stored in object storage.
2. A media worker reads the original from object storage and writes the MP4 copy to its temporary disk.
3. The worker uploads the copy to object storage and removes the temporary file.

The browser plays the original if it can. Otherwise it uses the copy. The original is always kept. The only exception are screen recordings, where the MP4 file replaces the WebM file after the conversion.

LiveKit calls do not use the media workers.

## Limits

By default Uniffy converts videos up to 8 GiB and two hours, and creates copies up to 4 GiB. Videos above a limit are not converted. They can still be downloaded, and played if the browser supports the format.

[Environment variables](/docs/deployment/configure/#video-processing) lists the settings. To turn off playback copies, set `UNIFFY_MEDIA_RENDITIONS_ENABLED=false`. Existing copies stay available, and screen recordings are still converted.

## Parallel conversions

`UNIFFY_TRANSCODE_MAX_CONCURRENT` sets the number of conversions that one media worker runs at the same time. It cannot be higher than `UNIFFY_WORKER_MEDIA_MAX_JOBS`. Each additional pod adds its own conversions, so three pods with two conversions each run six.

Additional videos wait in the queue. Raise the number of conversions only together with CPU, memory and disk space. Run one media worker process in each pod.

## Temporary disk space

Each conversion reserves the maximum size of the copy plus 256 MiB. Another 256 MiB always stays free. With the default limits, two conversions need about 9 GiB. The default size of 16 GiB leaves room for other temporary files.

If there is not enough space, the job waits. This does not count as a failed attempt.

The temporary disk needs no persistent volume and no backup. On Kubernetes, use an `emptyDir` volume on disk. A volume in memory counts against the memory of the pod.

With the Helm chart, set the size with `workerMedia.scratchSizeGiB`. Raise `ephemeral-storage` in the resources of the worker by the same amount.

## Failed and interrupted conversions

Uniffy repeats a failed conversion up to three times. After that, the copy is marked as failed. Replacing or restoring the file starts new attempts.

If a pod stops during a conversion, the conversion starts again from the original. A recovery job runs every five minutes and restarts such work when the claim of the old worker has expired.

If a worker is killed, its temporary files remain until the pod is replaced. If the disk stays full without active jobs, replace the media pod.

Set your object storage to cancel incomplete multipart uploads after one day. This removes parts that an interrupted worker leaves behind.

## Deployment without the Helm chart

Prepare the data stores with `python -m uniffy migrate` before you start a worker. See [Commands](/docs/deployment/system-architecture/#commands).

This example shows the media settings for a Deployment that you write yourself. It runs four jobs and two conversions at the same time. Add the same configuration and Secret references as for the backend, and replace `RELEASE_VERSION` with the version of the backend.

```yaml
spec:
  replicas: 1
  template:
    spec:
      automountServiceAccountToken: false
      securityContext:
        runAsNonRoot: true
        runAsUser: 10001
        runAsGroup: 10001
        fsGroup: 10001
        seccompProfile:
          type: RuntimeDefault
      containers:
        - name: worker-media
          image: ghcr.io/uniffy-io/uniffy-media-worker:RELEASE_VERSION
          command: [python, -m, uniffy, start, worker-media]
          securityContext:
            allowPrivilegeEscalation: false
            readOnlyRootFilesystem: true
            capabilities:
              drop: [ALL]
          env:
            - name: UNIFFY_WORKER_MEDIA_MAX_JOBS
              value: "4"
            - name: UNIFFY_TRANSCODE_MAX_CONCURRENT
              value: "2"
            - name: UNIFFY_MEDIA_SCRATCH_MAX_BYTES
              value: "17179869184"
            - name: UNIFFY_MEDIA_SCRATCH_DIRECTORY
              value: /var/lib/uniffy/media
            - name: TMPDIR
              value: /var/lib/uniffy/media
          ports:
            - name: metrics
              containerPort: 9093
          resources:
            requests:
              cpu: "1"
              memory: 1Gi
              ephemeral-storage: 16Gi
            limits:
              cpu: "2"
              memory: 2Gi
              ephemeral-storage: 20Gi
          volumeMounts:
            - name: media-scratch
              mountPath: /var/lib/uniffy/media
      volumes:
        - name: media-scratch
          emptyDir:
            sizeLimit: 16Gi
```

Set both `UNIFFY_MEDIA_SCRATCH_DIRECTORY` and `TMPDIR` to the volume. Set `UNIFFY_MEDIA_SCRATCH_MAX_BYTES` to its size.

Media workers open files from users. Restrict their network access to DNS and the data stores with a [NetworkPolicy](https://kubernetes.io/docs/concepts/services-networking/network-policies/). FFmpeg runs without access to the credentials of the worker, but it uses the same user, file system and network.
