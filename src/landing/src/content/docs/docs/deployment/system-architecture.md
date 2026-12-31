---
title: Uniffy deployment architecture
description: Understand Uniffy's services, databases, storage, worker fleets, and call infrastructure. Plan capacity, network ports, startup checks, and scaling.
sidebar:
  label: Architecture
  order: 17
---

This page describes the services of a Uniffy deployment, how they connect, which ports they use and how they scale.

## Overview

```
                            Internet
                               |
               80/443 TCP      |       443 UDP
                    |          |           |
                    v          |           |
           +----------------+  |           |
           |  Your Gateway  |  |           |
           +----------------+  |           |
             |      |      |               |
         /   |  /api|      | /livekit      | audio and video
             v      v      v               v
      +----------+ +---------+ +--------------------+
      | Frontend | | Backend | |    LiveKit SFU     |
      |  (nginx) | |  pods   | | (signaling+media)  |
      +----------+ +----+----+ +---------+----------+
                        |                |
        +--------+------+------+------+  | room registry
        |        |             |      |  | (valkey db 1)
        v        v             v      v  v
   +----------+ +------------+ +----+ +--------+
   | Postgres | | Meilisearch| | S3 | | Valkey |
   +----------+ +------------+ +----+ +--------+
        ^        ^              ^       ^
        |        |              |       | queue + pub/sub
      +-+--------+--------------+-------+-+
      | Core + egress + media workers     |
      +-----------------------------------+
```

Clients connect to two entry points. The Gateway receives all HTTP traffic. LiveKit receives the audio and video of calls. All other services are internal.

One deployment can contain any number of organizations. A new organization needs no additional infrastructure.

## Services

| Service | Runs as | Purpose |
|---|---|---|
| Gateway | Yours on a cluster. Envoy Gateway on the VM install | TLS termination and HTTP routing. |
| Backend | Granian | API, sign in, permissions, search and live events. |
| Core worker | ARQ | Notifications, reminders, saving live edits to PostgreSQL, storage cleanup and recovery schedules. |
| Egress worker | ARQ | Agents, automations and connections to external services. |
| Media worker | ARQ, separate image | Video conversion, thumbnails, metadata and document extraction. Independent CPU, memory and scratch limits. |
| Frontend | nginx | The browser app as static assets. |
| PostgreSQL 18 | Yours on a cluster, or a single pod of the chart. CloudNativePG on the VM install | All permanent data except files. |
| Meilisearch | Yours on a cluster, or a single pod of the chart. Single pod on the VM install | Search index for search and `@` mentions. |
| Valkey | Single pod | Job queue, pub/sub, operational cache, and the edit buffer that holds live edits until they are saved. |
| Object storage | Yours on a cluster, or a single pod of the chart. Included in the VM install | Uploaded files. Browsers never connect to it. |
| LiveKit | Single pod, only with calls on | Audio and video calls. Forwards media between participants. |

## HTTP routes

The Gateway forwards these paths:

| Path | Service | Protocol | Purpose |
|---|---|---|---|
| `/api/realtime` | backend | HTTP/1.1 | Live editing over WebSocket, which needs HTTP/1.1. |
| `/api/superadmin.v1.` | backend | h2c | Separate rule for the [operator API restriction](/docs/deployment/hardening/). The chart creates it only if you set `operatorApi.allowedCIDRs`. |
| `/api/` and `/healthz` | backend | h2c | API over HTTP/2 without TLS (h2c). |
| `/livekit/` | LiveKit 7880, prefix stripped | HTTP/1.1 | Signaling for calls over WebSocket. |
| everything else | frontend | HTTP/1.1 | Browser app. |

Requests to the backend must have no time limit and no buffering, because agent answers and live events are streamed. [Gateway configuration](/docs/deployment/install-kubernetes/#gateway-configuration) describes the requirements.

The API uses HTTP POST with JSON or binary Protocol Buffers. File downloads and video playback use HTTP GET with range requests. Live editing uses a WebSocket.

## Workers

Background jobs run in three groups of workers. Each group has its own queue in Valkey, so that slow agent or media jobs do not delay notifications.

| Workers | Default parallel jobs | Default timeout | Typical work |
|---|---|---|---|
| Core | 10 jobs per process | 300s | Push notifications, reminder dispatch, live edit saves, storage cleanup and recovery schedules. |
| Egress | 50 jobs per process | 900s | Agents, conversation summaries, automations and webhooks. |
| Media | 2 jobs per process | 300s, longer for video | Video conversion, thumbnails, metadata and document text extraction. |

Core and egress workers use the backend image. Media workers use the image `uniffy-media-worker`, which includes FFmpeg. All images must have the same release version.

[Video processing](/docs/deployment/video-processing/) describes the media worker in detail.

## Data stores

### PostgreSQL

PostgreSQL contains all permanent data except files. The [migrate command](#commands) updates its schema before new pods start. See [PostgreSQL](/docs/deployment/postgresql/) for connections and tuning.

### Object storage

Object storage contains uploaded files, file versions, thumbnails and playback copies. All uploads and downloads pass through the backend, which checks permissions for every request. Keep the storage on a private network. It needs no CORS configuration.

Many large uploads increase the network traffic of the backend. Add backend pods in this case.

### Meilisearch

Meilisearch contains the search index. Uniffy can rebuild it from PostgreSQL at any time. If the index is lost, search results are incomplete until the rebuild is finished.

### Valkey

Valkey contains job queues, live events, caches and live edits that are not saved yet. Permissions are always read from PostgreSQL, not from Valkey. LiveKit uses its own database in the same Valkey instance.

If Valkey is slow, Uniffy skips the cache after 150 milliseconds. If it is unavailable, live edits stay on the device until it returns. See [Valkey and live editing](/docs/deployment/valkey/).

## Calls

LiveKit forwards audio and video between the participants of a call. It runs independently of the backend. Media does not pass through the backend or the Gateway. See [Calls](/docs/deployment/calls/).

## Scaling

| Component | Bottleneck | Scaling pattern |
|---|---|---|
| Backend | CPU on RPC handlers, Postgres pool, upload bandwidth | Horizontal. Stateless pods. Watch the connection budget. |
| Core worker | Live edit saves, two at a time per process; local I/O | Horizontal. Add processes when `uniffy_realtime_buffer_oldest_pending_seconds` stays above fifteen seconds; `UNIFFY_WORKER_CORE_MAX_JOBS` adds no save slots. |
| Egress worker | External API latency | Horizontal. The default of 50 parallel jobs is high because most jobs wait for other services. |
| Media worker | CPU, memory, scratch capacity and disk I/O | Horizontal. Each pod adds its own encode slots. Size resources and scratch for each pod's concurrency. |
| PostgreSQL | Connections, write throughput | Vertical first, then read replicas. |
| Meilisearch | RAM, index size | Vertical. Plan for full rebuild capacity. |
| Valkey | Memory, network, volume of edits waiting for their save | Vertical first. Watch `uniffy_realtime_buffer_oldest_pending_seconds` and `uniffy_realtime_buffer_pending_bytes`. |
| Object storage | Provider managed | Managed by the provider. |
| LiveKit | Egress bandwidth, CPU per room | Add pods for more calls. See [LiveKit](#livekit). |

### LiveKit

A call always runs on one LiveKit pod. The CPU and the network bandwidth of this pod limit the size of the call. More pods allow more calls at the same time.

LiveKit sends the video of each participant to all others, so the traffic grows quickly with the number of cameras. Screen sharing uses the most bandwidth. `UNIFFY_CALLS_DEFAULT_SCREEN_SHARE_QUALITY` limits its quality. The default is `BALANCED`. Raise it only if the network has free capacity.

The [LiveKit benchmarks](https://docs.livekit.io/transport/self-hosting/benchmark/) show typical values. See [Run several LiveKit pods](/docs/deployment/calls/#run-several-livekit-pods) for the configuration.

## Network ports

These ports are public:

| Port | Component |
|---|---|
| 80/443 TCP | Your Gateway. TLS and every HTTP path. |
| 443 UDP | LiveKit. Audio and video. |

These ports are used only inside the cluster:

| Port | Service |
|---|---|
| 8000 | Backend |
| 5432 | PostgreSQL |
| 6379 | Valkey |
| 7700 | Meilisearch |
| 7880 | LiveKit signaling, through the route `/livekit/` |
| 3478 | LiveKit relay, the target of the public port 443/udp and of calls over TLS |
| 7882/udp | LiveKit media, between the relay and LiveKit |
| 9091, 9092, 9093 | Metrics of the core, egress and media workers |

## Startup and health checks

1. The Gateway and the data stores must be available first.
2. `python -m uniffy migrate` prepares the data stores. The Helm chart runs it as a Job. The backend and the workers wait for it.
3. The backend is ready when `GET /healthz` succeeds. The response also contains the result of the [eviction policy check](/docs/deployment/valkey/#eviction-policy) as `realtime_buffer`. A failed check turns off live editing but does not make the pod unhealthy.
4. The workers connect to Valkey and start to process jobs. They report their state every `UNIFFY_WORKER_HEALTH_CHECK_INTERVAL_SECONDS` seconds.

LiveKit starts independently.

### Commands

The Helm chart and the VM install run these commands for you. Without them, start each one yourself in its own container:

| Command | Image | Purpose |
|---|---|---|
| `python -m uniffy migrate` | `uniffy` | Prepares the data stores and ends. |
| `python -m uniffy check-schema` | `uniffy` | Reports whether the database is ready for this release. |
| `python -m uniffy start backend` | `uniffy` | Backend. |
| `python -m uniffy start worker-core` | `uniffy` | Core worker. |
| `python -m uniffy start worker-egress` | `uniffy` | Egress worker. |
| `python -m uniffy start worker-media` | `uniffy-media-worker` | Media worker. |

**`migrate`** creates or updates the database schema, the search index, the bucket and the content that ships with a release, such as agent skills. On an empty database it also creates the first organization, if `UNIFFY_INITIAL_ADMIN_PASSWORD` is set.

Run it before the first start and before each upgrade, with the image of the new release. Start the other processes when it has ended with status 0. You can run it again at any time. It needs PostgreSQL, Meilisearch, the object storage and `UNIFFY_MASTER_KEY`.

**`check-schema`** ends with status 0 if the database is ready, and with status 1 if not. With `--wait 600` it repeats the check for up to 600 seconds. Use it in an init container to hold back a pod until the schema fits. During an upgrade it can succeed while `migrate` still updates the search settings and the shipped content, which takes a few seconds.

The backend and the workers make the same check when they start. If the database is not ready, the backend stops, and the workers repeat the check until it succeeds. Both log a message that names the command.

## Stateful and stateless services

The backend, the workers, the browser app, the Gateway and LiveKit store no permanent data. You can replace their pods at any time.

PostgreSQL, object storage and `UNIFFY_MASTER_KEY` contain data that cannot be recreated. See [Backups and restore](/docs/deployment/backups/).

Meilisearch can be rebuilt. If Valkey loses its data, queued jobs and some edits of the last seconds can be lost. See [Persistence](/docs/deployment/valkey/#persistence).
