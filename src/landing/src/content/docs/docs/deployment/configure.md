---
title: Configure Uniffy environment variables
description: Look up Uniffy environment variables, defaults, and overrides for authentication, databases, storage, workers, video processing, calls, and email.
sidebar:
  label: Environment Variables
  order: 5
---

This page lists the environment variables of the backend and the workers. All processes read the same set.

**Helm chart.** Set variables under `config` in the values file. Passwords and keys go into `uniffy-secret`. The chart sets all addresses, ports and logins itself. On a virtual machine the values file is `/etc/uniffy/values.yaml`.

**Docker Compose.** Copy `.env.example` from the repository to `.env` and edit it. The file contains a few more variables, for the development stack and for billing on the hosted cloud.

Settings that are changed in the admin pages or platform pages take precedence over environment variables.

## Names

- Every variable of Uniffy starts with `UNIFFY_`.
- A duration ends in its unit, for example `_SECONDS`, `_MINUTES` or `_MS`.
- A number or an on or off variable without a value has its default. Write `false` to turn a setting off.
- The variables of the workers are named `UNIFFY_WORKER_CORE_*`, `UNIFFY_WORKER_EGRESS_*` and `UNIFFY_WORKER_MEDIA_*`. The few without the name of a group apply to all workers.

The sections below follow the first part of the name, in the same order as `.env.example`. The default is the value that applies when a variable is not set. `.env.example` sets some of them to other values.

A few names belong to libraries that Uniffy uses, so they have no prefix. See [Variables of libraries](#variables-of-libraries).

## General

| Variable | Default | Purpose |
|---|---|---|
| `UNIFFY_ENVIRONMENT` | `development` | One of `development`, `staging`, `production`. Everything except `development` turns on the strict checks for cookies and origins. |
| `UNIFFY_BASE_URL` | `http://localhost:5173` | Public address of the app, without a slash at the end. Links in emails and calendar subscriptions start with it. Example: `https://uniffy.example.com`. |
| `UNIFFY_CORS_ORIGINS` | empty | Comma separated list of allowed origins. Required outside development, where `*` is refused. Live editing connections from any other origin are closed with code 4403. |
| `UNIFFY_TRUSTED_PROXY_HOPS` | `0` | Number of proxies in front of the backend. See [Client addresses](#client-addresses). |
| `UNIFFY_LOG_LEVEL` | `info` | One of `debug`, `info`, `warning`, `error`, `critical`. |
| `UNIFFY_LOG_FORMAT` | `console` | Use `console` for human readable output or `json` for structured logs. |

### Client addresses

Set `UNIFFY_TRUSTED_PROXY_HOPS` to `1` for one proxy and `2` for two. Uniffy takes the client address from this position, counted from the right, in `X-Forwarded-For`. With `0` it uses the address of the connection and ignores the header.

The client address is used in the audit log and for rate limits. With `0`, connections from private addresses are not limited per address, so that a missing setting does not block all users behind a proxy.

## Backend

| Variable | Default | Purpose |
|---|---|---|
| `UNIFFY_BACKEND_HOST` | `0.0.0.0` | Bind address for the HTTP server. |
| `UNIFFY_BACKEND_PORT` | `8000` | TCP port the backend listens on. |
| `UNIFFY_BACKEND_PROCESSES` | `1` | Number of backend processes. Use `1` on Kubernetes and scale the pods instead. Without Kubernetes, use half the number of CPU cores. |
| `UNIFFY_BACKEND_DRAIN_SECONDS` | `10` | Seconds over which a backend that is told to stop ends its open live streams. The grace period of your platform must be longer. See [Graceful shutdown](#graceful-shutdown). |

## Encryption

| Variable | Default | Purpose |
|---|---|---|
| `UNIFFY_MASTER_KEY` | none | Master key. It encrypts the key of every organization and the secrets of the deployment, such as the private key for web push. Required before the first start. Create it with `openssl rand -base64 32`. |

Store `UNIFFY_MASTER_KEY` in a secrets manager and keep a copy outside the deployment. If you lose it, no stored secret can be decrypted again, and a database backup cannot be used in full.

## Initial setup and registration

### First start

These variables apply only while the database has no organization. `python -m uniffy migrate` reads them. See [Commands](/docs/deployment/system-architecture/#commands).

| Variable | Default | Purpose |
|---|---|---|
| `UNIFFY_INITIAL_ADMIN_PASSWORD` | empty | Password of the first admin. If it is set, Uniffy creates the admin and the first organization. If it is empty, the first visitor completes the setup page `/setup`, and the other variables of this table are ignored. |
| `UNIFFY_INITIAL_ADMIN_EMAIL` | `admin@uniffy.io` | Email address of the first admin. Also the contact address for web push. |
| `UNIFFY_INITIAL_PLATFORM_ADMIN_EMAIL` | same as `UNIFFY_INITIAL_ADMIN_EMAIL` | Email address of the platform operator. With a different address, Uniffy creates a separate operator account that belongs to no organization. |
| `UNIFFY_INITIAL_PLATFORM_ADMIN_PASSWORD` | same as `UNIFFY_INITIAL_ADMIN_PASSWORD` | Password of the separate operator account. |
| `UNIFFY_INITIAL_ORG_NAME` | `Default` | Name of the first organization. |
| `UNIFFY_INITIAL_ORG_SLUG` | derived from the name | Name of the organization in URLs. |

### Registration and accounts

For self hosted deployments, set `UNIFFY_ALLOW_PUBLIC_REGISTRATION=false` and `UNIFFY_ALLOW_ORG_CREATION=operators_only`. People then join by invitation, and only platform operators create organizations. Public registration was developed for the hosted cloud.

Values on the Server settings page of the platform pages override these variables. Check them there too on an existing deployment.

| Variable | Default | Purpose |
|---|---|---|
| `UNIFFY_ALLOW_PUBLIC_REGISTRATION` | `false` | Allows registration without an invitation. Registration stays closed until the setup page is completed. |
| `UNIFFY_ALLOW_ORG_CREATION` | `operators_and_owners` | Who can create organizations. `operators_only` allows platform operators. `operators_and_owners` adds owners of an organization that is not suspended. `members` adds every active member. `anyone` adds every signed in user. An unknown value is ignored with a warning. |
| `UNIFFY_ACCOUNT_DELETION_GRACE_DAYS` | `14` | Days before a deleted account is erased, from `0` to `30`. The person can restore the account during this time. `0` erases it at the next worker run. A value outside the range is ignored with a warning. To use this variable after a change in the platform pages, select **Server default** there. |

## Sign in

| Variable | Default | Purpose |
|---|---|---|
| `UNIFFY_JWT_SECRET_KEY` | none | Key that signs the access tokens. Required. Create it with `openssl rand -hex 32`. |
| `UNIFFY_JWT_ACCESS_TOKEN_TTL_MINUTES` | `15` | Lifetime of an access token, up to 60 minutes. Clients renew it automatically. |
| `UNIFFY_JWT_VERIFY_CACHE_SIZE` | `10000` | Tokens each process remembers as already verified, so repeat requests skip the signature check. Expiry is still checked every time, and changing `UNIFFY_JWT_SECRET_KEY` clears it. About 1 KB per entry. Set `0` to verify every request. |
| `UNIFFY_AUTH_REVOCATION_CACHE_SECONDS` | `60` | How long each process trusts its last check that a signed in session is still valid. A sign out or deactivation applies at once in the process that handled it and, through Valkey pub/sub, in every other worker and replica as soon as the message arrives. This window bounds the delay when that message is lost, for example while Valkey is down. Sign in, token refresh, MFA and session management, live streams, realtime connections and calls always check fresh. Set `0` to check on every request. Values above `300` are capped. |
| `UNIFFY_MFA_REQUIRED_FOR_SYSTEM_ADMINS` | `true` | Requires two factor authentication for platform operators. The setting on the Server settings page takes precedence after it is changed there. |
| `UNIFFY_BREAK_GLASS_ENABLED` | empty | `1` allows the command that resets two factor authentication. Set it for this one command only. See [Account recovery](/docs/deployment/recovery/). |
| `UNIFFY_BREAK_GLASS_OPERATOR` | empty | Names the person who runs this command, if `--operator` is not given. |

### Cookie for images and media

Browsers load images, videos and avatars with a cookie. It allows reading only.

| Variable | Default | Purpose |
|---|---|---|
| `UNIFFY_ASSET_COOKIE_SECURE` | `true` outside development | Sends the cookie over HTTPS only. Set `false` if you serve Uniffy over plain HTTP on an internal network. |
| `UNIFFY_ASSET_COOKIE_SAMESITE` | `Strict` | `SameSite` mode of the cookie. |
| `UNIFFY_ASSET_COOKIE_TTL_MINUTES` | `60` | Lifetime of the cookie, up to 240 minutes. |
| `UNIFFY_ASSET_COOKIE_NAME` | `uniffy_asset` | Name of the cookie. A secure cookie gets the prefix `__Secure-`. |
| `UNIFFY_ASSET_COOKIE_PATH` | `/api` | Path of the cookie. |

## PostgreSQL

Uniffy requires PostgreSQL 18. See [PostgreSQL](/docs/deployment/postgresql/) for connection limits, tuning and statistics.

| Variable | Default | Purpose |
|---|---|---|
| `UNIFFY_POSTGRES_HOST` | `localhost` | Hostname or IP. |
| `UNIFFY_POSTGRES_PORT` | `5432` | TCP port. |
| `UNIFFY_POSTGRES_USER` | `uniffy` | Database role. |
| `UNIFFY_POSTGRES_PASSWORD` | `uniffy` | Role password. Override outside development. |
| `UNIFFY_POSTGRES_DATABASE` | `uniffy` | Database name. |
| `UNIFFY_POSTGRES_MIGRATION_USER` | empty | Role that owns the database schema. Only `python -m uniffy migrate` uses it. Empty means the role above. See [Login for migrations](/docs/deployment/postgresql/#login-for-migrations). |
| `UNIFFY_POSTGRES_MIGRATION_PASSWORD` | empty | Password of this role. |
| `UNIFFY_POSTGRES_POOL_SIZE` | `30` | Connections each process keeps open for reuse. The backend and every worker process have their own pool. |
| `UNIFFY_POSTGRES_POOL_MAX_OVERFLOW` | `70` | Additional connections allowed beyond the pool under load. They close when returned. |
| `UNIFFY_POSTGRES_POOL_RECYCLE_SECONDS` | `1800` | Seconds before a pooled connection is replaced. Prevents stale connections. |
| `UNIFFY_POSTGRES_POOL_TIMEOUT_SECONDS` | `10` | Seconds to wait for a free connection before failing the request. |
| `UNIFFY_POSTGRES_POOL_PRE_PING` | `false` | Ping every pooled connection before lending it. Off by default because a closed connection is detected without a round trip. Turn it on only if your network silently drops idle connections. |
| `UNIFFY_POSTGRES_POOL_PING_IDLE_SECONDS` | `30` | A pooled connection idle longer than this gets one ping on its next checkout. `0` skips it. Ignored when `UNIFFY_POSTGRES_POOL_PRE_PING` is on. |
| `UNIFFY_POSTGRES_STATEMENT_TIMEOUT_MS` | `30000` | Milliseconds. Applied per SQL statement via `SET statement_timeout`. |
| `UNIFFY_POSTGRES_COMMAND_TIMEOUT_SECONDS` | `30` | Seconds. Timeout of the database driver per command. Does not apply to [maintenance connections](/docs/deployment/postgresql/#connections). |
| `UNIFFY_POSTGRES_ECHO` | `false` | Echo every SQL statement to logs, without the values in it. Debug only. |

## Valkey

Valkey holds the job queues, live events, caches and live edits that are not saved yet. See [Valkey and live editing](/docs/deployment/valkey/) for persistence, the eviction policy and maintenance.

| Variable | Default | Purpose |
|---|---|---|
| `UNIFFY_VALKEY_HOST` | `localhost` | Hostname. |
| `UNIFFY_VALKEY_PORT` | `6380` | TCP port. The development stack publishes Valkey on 6380 to avoid a collision with a local Redis. The usual port is 6379. |
| `UNIFFY_VALKEY_USERNAME` | empty | User for the sign in. Empty means the default user of Valkey. |
| `UNIFFY_VALKEY_PASSWORD` | `uniffy-valkey-dev` | Password of this user. |
| `UNIFFY_VALKEY_DATABASE` | `0` | Number of the database. |
| `UNIFFY_VALKEY_PUBSUB_CONNECTIONS` | `4` | Connections per process that carry the live event streams of everyone signed in. All streams share them, so the number of connections does not grow with the number of people online. They open on demand. When one drops it reconnects, and clients reload what they may have missed. |
| `UNIFFY_VALKEY_BINARY_MAX_CONNECTIONS` | `10` | Connection cap per process for the pool that stores live edits not yet saved. Connections open on demand, and a call that finds them all busy waits up to 50 ms for one. |
| `UNIFFY_VALKEY_OPS_MAX_CONNECTIONS` | `10` | Connection cap per process for caches and other short commands. |
| `UNIFFY_VALKEY_STREAMS_MAX_CONNECTIONS` | `50` | Connection cap per process for agent answers that people are watching. Each watched answer uses one. |

## Live editing

The document and connection limits apply to notes, task descriptions and event descriptions. Each backend process applies them separately.

| Variable | Default | Purpose |
|---|---|---|
| `UNIFFY_REALTIME_VALKEY_PREFLIGHT` | `strict` | Startup check of the [eviction policy](/docs/deployment/valkey/#eviction-policy). `strict` stops accepting live edits into Valkey when the policy is `allkeys-*`. `warn` only logs. |
| `UNIFFY_REALTIME_PENDING_BUDGET_BYTES` | empty | Stored bytes of unsaved live edits Valkey may hold across all documents. Each edit counts its bytes, twice its id and 256 bytes of entry overhead, which is close to the memory Valkey spends on it. Empty means a quarter of `maxmemory` capped at 512 MiB, or 256 MiB when `maxmemory` is 0 or unreadable. |
| `UNIFFY_REALTIME_MAX_DOCUMENT_BYTES` | `524288` | Largest rendered text of one document, in UTF-8 bytes. Larger live edits are refused and stay on the editor's device. Content writes through the API use the same cap. |
| `UNIFFY_REALTIME_MAX_SNAPSHOT_BYTES` | `8388608` | Largest stored CRDT state of one live document, in bytes. |
| `UNIFFY_REALTIME_MAX_DOCS_PER_SOCKET` | `32` | Documents one browser tab or mobile app may have open live at once. |
| `UNIFFY_REALTIME_MAX_SOCKETS_PER_USER` | `16` | Live connections one user may hold on each backend process. A connection over the limit is closed with code 1013 and tries again later. |
| `UNIFFY_REALTIME_MAX_MESSAGES_PER_SECOND` | `120` | Messages per second one connection may send, with bursts up to twice that. A client above it is disconnected and reconnects. |

## Meilisearch

| Variable | Default | Purpose |
|---|---|---|
| `UNIFFY_MEILISEARCH_URL` | `http://localhost:7700` | Base URL of the Meilisearch instance. |
| `UNIFFY_MEILISEARCH_MASTER_KEY` | `uniffy-dev-master-key` | Master key. `python -m uniffy migrate` needs it to create the index and to change its settings. |
| `UNIFFY_MEILISEARCH_API_KEY` | empty | Key with fewer rights for the backend and the workers. Empty means the master key. [Kubernetes](/docs/deployment/install-kubernetes/#meilisearch) shows how to create it. |
| `UNIFFY_MEILISEARCH_INDEX_NAME` | `uniffy` | Name of the index. The API key must be valid for it. |
| `UNIFFY_MEILISEARCH_TIMEOUT_SECONDS` | `30` | HTTP timeout in seconds. |

## Object storage

Object storage holds uploaded files, file versions, thumbnails and playback copies. Any S3 compatible service works, for example AWS S3, Cloudflare R2, MinIO, RustFS or Backblaze B2.

| Variable | Default | Purpose |
|---|---|---|
| `UNIFFY_S3_ENDPOINT_URL` | `http://localhost:9000` | Endpoint URL. Set to `https://s3.<region>.amazonaws.com` for AWS, or your provider's URL. |
| `UNIFFY_S3_ACCESS_KEY` | `minioadmin` | Access key (username). |
| `UNIFFY_S3_SECRET_KEY` | `minioadmin` | Secret key (password). |
| `UNIFFY_S3_BUCKET_NAME` | `uniffy-files` | Bucket for stored objects. `python -m uniffy migrate` creates it if it does not exist. |
| `UNIFFY_S3_REGION` | `us-east-1` | Region. Required even on providers that ignore it. |
| `UNIFFY_S3_USE_SSL` | `false` | Use HTTPS to the endpoint. Set `true` for any remote provider. |
| `UNIFFY_S3_CONNECT_TIMEOUT_SECONDS` | `10` | Seconds. |
| `UNIFFY_S3_READ_TIMEOUT_SECONDS` | `30` | Seconds. |
| `UNIFFY_S3_MAX_RETRIES` | `3` | Adaptive backoff. |
| `UNIFFY_S3_MAX_POOL_CONNECTIONS` | `64` | Open connections each process keeps to the endpoint for short calls. Raise it if uploads or thumbnail reads queue under load. |

## Files

| Variable | Default | Purpose |
|---|---|---|
| `UNIFFY_FILE_VERSION_RETENTION` | `10` | Number of versions that are kept for each file, from 1 to 100. Organization admins can set their own value in the admin pages. |
| `UNIFFY_UPLOAD_EXPIRY_HOURS` | `24` | Hours until an unfinished upload expires. |

## Workers

There are three groups of workers. Each has its own queue:

- The **core worker** handles notifications, reminders, saving live edits, storage cleanup and recovery jobs.
- The **egress worker** handles agents, automations, conversation summaries and connections to external services.
- The **media worker** handles video conversion, thumbnails, metadata and text extraction. It uses the image `uniffy-media-worker`, which includes FFmpeg.

| Variable | Default | Purpose |
|---|---|---|
| `UNIFFY_WORKER_KEEP_RESULT_SECONDS` | `3600` | Seconds to retain completed job results of the core and egress workers in Valkey. |
| `UNIFFY_WORKER_MAX_TRIES` | `3` | Attempts before a job is marked failed. |
| `UNIFFY_WORKER_HEALTH_CHECK_INTERVAL_SECONDS` | `30` | Seconds between worker health pings. |
| `UNIFFY_WORKER_CORE_MAX_JOBS` | `10` | Concurrent jobs per core worker. Live edit saves stay at two per process regardless. |
| `UNIFFY_WORKER_CORE_POLL_DELAY_SECONDS` | `0.5` | Seconds between queue polls. |
| `UNIFFY_WORKER_CORE_JOB_TIMEOUT_SECONDS` | `300` | Timeout per core job. |
| `UNIFFY_WORKER_CORE_METRICS_PORT` | `9091` | Prometheus `/metrics` port of the core worker. |
| `UNIFFY_WORKER_EGRESS_MAX_JOBS` | `50` | Concurrent jobs per egress worker. Higher because most jobs are I/O waiting. |
| `UNIFFY_WORKER_EGRESS_POLL_DELAY_SECONDS` | `0.05` | Seconds between queue polls. The low value keeps the delay of new jobs short. |
| `UNIFFY_WORKER_EGRESS_JOB_TIMEOUT_SECONDS` | `900` | Timeout per egress job. An agent answer that uses many slow tools can take this long. |
| `UNIFFY_WORKER_EGRESS_DRAIN_SECONDS` | `20` | Seconds an egress worker lets running jobs finish after it is told to stop. The grace period of your platform must be longer. See [Graceful shutdown](#graceful-shutdown). |
| `UNIFFY_WORKER_EGRESS_METRICS_PORT` | `9092` | Prometheus `/metrics` port of the egress worker. |
| `UNIFFY_WORKER_MEDIA_MAX_JOBS` | `2` | Concurrent jobs per media worker. |
| `UNIFFY_WORKER_MEDIA_POLL_DELAY_SECONDS` | `0.5` | Seconds between queue polls. |
| `UNIFFY_WORKER_MEDIA_JOB_TIMEOUT_SECONDS` | `300` | Default timeout per media job. Video conversions have a longer limit that depends on their length. |
| `UNIFFY_WORKER_MEDIA_METRICS_PORT` | `9093` | Prometheus `/metrics` port of the media worker. |

The Helm chart runs each group as its own Deployment. Without the chart, start one process for each group. All processes must use the same release.

```sh
python -m uniffy start worker-core
python -m uniffy start worker-egress
python -m uniffy start worker-media
```

[Commands](/docs/deployment/system-architecture/#commands) lists the other commands, including the one that prepares the database.

Each core worker process saves at most two documents at the same time. If `uniffy_realtime_buffer_oldest_pending_seconds` stays above 15 seconds, add core worker processes. A higher `UNIFFY_WORKER_CORE_MAX_JOBS` does not help.

## Graceful shutdown

The backend and the egress worker finish their current work before they stop. The platform must wait longer than they do. The Helm chart sets the grace period automatically.

### Backend streams

On `SIGTERM` the backend accepts no new connections and closes its open streams over `UNIFFY_BACKEND_DRAIN_SECONDS`. Clients reconnect to another backend and reload their data. Closing the streams gradually avoids a load peak on the remaining backends. Raise the value if the database is under high load during upgrades.

Set the grace period of the platform about 15 seconds longer than `UNIFFY_BACKEND_DRAIN_SECONDS`. With the default of 10 seconds, the Kubernetes default of 30 seconds is sufficient. In Docker Compose, set `stop_grace_period: 30s`.

An agent test run in the agent builder is stopped two seconds after this time. Agent answers in chat are not affected, because they run on the egress worker.

### Egress worker jobs

On `SIGTERM` the egress worker accepts no new jobs and waits up to `UNIFFY_WORKER_EGRESS_DRAIN_SECONDS` for running jobs. Then it cancels the remaining jobs.

A cancelled agent answer keeps the text that is already written and shows **Response interrupted**. Uniffy does not repeat it, because its tools may already have made changes. A cancelled automation records the interruption as its last error and runs again at its next scheduled time.

Set the grace period of the platform about 10 seconds longer than `UNIFFY_WORKER_EGRESS_DRAIN_SECONDS`. With the default of 20 seconds, the Kubernetes default is sufficient. In Docker Compose, set `stop_grace_period: 30s`.

An agent can run for up to 15 minutes. If upgrades interrupt too many answers, raise both values. Upgrades then take longer.

## Video processing

[Video processing](/docs/deployment/video-processing/) explains how conversions work and how to size the media worker.

| Variable | Default | Purpose |
|---|---|---|
| `UNIFFY_MEDIA_RENDITIONS_ENABLED` | `true` | Allow new playback conversions. When false, pending copies terminate as failed. Existing copies and original playback stay available. Recording swaps remain active. |
| `UNIFFY_MEDIA_SCRATCH_DIRECTORY` | system temporary directory | Existing writable directory for output files. Mount it in every media worker. The Helm chart and the development stack use `/var/lib/uniffy/media` on a disk volume. |
| `UNIFFY_MEDIA_SCRATCH_MAX_BYTES` | `17179869184` | Scratch admission budget, 16 GiB. Match the disk volume size. Existing files, output reservations and free disk can defer new encodes. |
| `UNIFFY_TRANSCODE_MAX_CONCURRENT` | `1` | Encode slots per media worker process, capped at that worker's `UNIFFY_WORKER_MEDIA_MAX_JOBS`. Raise alongside pod CPU, memory and scratch capacity. Replicas add independent capacity. |
| `UNIFFY_TRANSCODE_THREADS` | `2` | Decoder and encoder thread budget. Filter processing uses one thread. |
| `UNIFFY_TRANSCODE_MAX_SOURCE_BYTES` | `8589934592` | Maximum video source size, 8 GiB. Probes, thumbnails and conversions read object storage through HTTP Range without a local source copy. |
| `UNIFFY_TRANSCODE_MAX_OUTPUT_BYTES` | `4294967296` | Maximum encoded file size, 4 GiB. Incomplete output is rejected. |
| `UNIFFY_TRANSCODE_MAX_DURATION_SECONDS` | `7200` | Maximum video length accepted for conversion, two hours. |
| `UNIFFY_TRANSCODE_FFMPEG_TIMEOUT_SECONDS` | `1800` | Minimum encoder deadline. Longer videos receive four times their duration. Worker deadline includes ten extra minutes for storage work. |
| `UNIFFY_TRANSCODE_OLD_KEY_DELETE_DELAY_SECONDS` | `86400` | Seconds until the original of a converted screen recording is deleted, so that open players can finish. |

These limits apply to conversion only. Larger files can still be uploaded, downloaded and played if the browser supports the format.

## Calls

See [Calls](/docs/deployment/calls/). The Helm chart sets the addresses and the keys of this section.

| Variable | Default | Purpose |
|---|---|---|
| `UNIFFY_CALLS_DEFAULT_SCREEN_SHARE_QUALITY` | `BALANCED` | Highest quality of shared screens in group and channel calls. One of `BALANCED`, `HIGH`, `MAX`. Direct calls use `MAX`. Organization admins can change it for each type of call. |
| `UNIFFY_CALLS_TURN_PROBE_URLS` | empty | Comma separated addresses of TURN servers. Uniffy tests regularly whether they answer and shows the result in its metrics. |

### LiveKit

| Variable | Default | Purpose |
|---|---|---|
| `UNIFFY_LIVEKIT_PUBLIC_URL` | `/livekit` | Where the **browser** reaches LiveKit to set up a call. A path belongs to the address of the app. Use a full `wss://` address only for a LiveKit on its own domain. |
| `UNIFFY_LIVEKIT_URL` | empty | HTTP address where the **backend** and the workers reach LiveKit, for example `http://localhost:7880`. |
| `UNIFFY_LIVEKIT_API_KEY` | empty | Shared API key. Rotate together with the secret. |
| `UNIFFY_LIVEKIT_API_SECRET` | empty | Shared secret, yours to generate: `openssl rand -hex 32`. At least 32 characters, and never one published in the repository. |

Calls stay disabled until the address, the key and the secret are set. LiveKit must use the same key and secret.

### Relay

By default browsers connect directly to the address of LiveKit. With a relay they connect to a hostname. The Helm chart uses the relay that is built into LiveKit. Set only one of `UNIFFY_LIVEKIT_TURN_URLS` and `UNIFFY_TURN_URLS`.

| Variable | Default | Purpose |
|---|---|---|
| `UNIFFY_LIVEKIT_TURN_URLS` | empty | Comma separated addresses of the relay inside LiveKit, as in `turn:calls.example.com:443?transport=udp`. The logins are signed with `UNIFFY_LIVEKIT_API_SECRET`. Needs LiveKit 1.12 or newer with `turn.enabled`. |
| `UNIFFY_TURN_URLS` | empty | The same for a TURN server that you run. |
| `UNIFFY_TURN_SHARED_SECRET` | empty | Shared secret for ephemeral TURN credentials (TURN REST spec). Must match the TURN server. Required when `UNIFFY_TURN_URLS` is set. |
| `UNIFFY_TURN_CREDENTIAL_TTL_SECONDS` | `28800` | Lifetime of the logins for the relay. Must exceed the longest expected call, because a login cannot be renewed during a call. |

## Chat

| Variable | Default | Purpose |
|---|---|---|
| `UNIFFY_CHAT_TYPING_MEMBER_LIMIT` | `50` | Channels larger than this skip typing broadcasts to bound Valkey pub/sub work. |
| `UNIFFY_CHAT_RATE_LIMIT_WINDOW_SECONDS` | `60` | Time window for the limits below. They apply to each user in each organization. |
| `UNIFFY_CHAT_SEND_RATE_LIMIT` | `60` | Messages in one time window. |
| `UNIFFY_CHAT_CHANNEL_CREATE_RATE_LIMIT` | `10` | New channels in one time window. |
| `UNIFFY_CHAT_MEMBER_ADD_RATE_LIMIT` | `30` | Added channel members in one time window. |
| `UNIFFY_CHAT_REACTION_ADD_RATE_LIMIT` | `120` | Reactions in one time window. |

## Agents and integrations

| Variable | Default | Purpose |
|---|---|---|
| `UNIFFY_AGENT_RUN_TOKEN_FLUSH_MS` | `30` | Milliseconds for which new text of an agent answer is collected before it is sent. |
| `UNIFFY_AGENT_RUN_SUBSCRIBE_BLOCK_MS` | `1000` | Milliseconds that one read of a running answer waits for news. Each waiting reader uses one connection of `UNIFFY_VALKEY_STREAMS_MAX_CONNECTIONS`. |
| `UNIFFY_PROVIDER_CLIENT_LRU_SIZE` | `5000` | Connections to AI providers that each process keeps ready. Set it above the number of provider keys in the deployment. |
| `UNIFFY_INTEGRATION_CLIENT_LRU_SIZE` | `5000` | The same for integrations. |

## Email

These variables set the default mail server. Uniffy uses it for organizations without their own mail server and for system mail such as password resets. You can also set the default in the platform pages. Organization admins can set their own mail server in the admin pages.

Uniffy sends all mail over SMTP. For Resend, use `smtp.resend.com`, port `587`, the username `resend` and your API key as the password.

| Variable | Default | Purpose |
|---|---|---|
| `UNIFFY_MAIL_FROM_ADDRESS` | empty | Default `From` address. Required to send mail. |
| `UNIFFY_MAIL_FROM_NAME` | `Uniffy` | Display name shown to recipients. |
| `UNIFFY_MAIL_REPLY_TO` | empty | Optional `Reply-To` header. |
| `UNIFFY_MAIL_RATE_LIMIT_PER_MIN` | `100` | Mails per minute, for each organization and for system mail. |
| `UNIFFY_SMTP_HOST` | empty | SMTP server hostname. Required to send mail. |
| `UNIFFY_SMTP_PORT` | `587` | SMTP port. `587` for STARTTLS, `465` for implicit TLS. |
| `UNIFFY_SMTP_USERNAME` | empty | SMTP auth user. |
| `UNIFFY_SMTP_PASSWORD` | empty | SMTP auth password. |
| `UNIFFY_SMTP_USE_TLS` | `true` | Use STARTTLS on connect. Disable only for plain text dev relays. |

Links in emails start with [`UNIFFY_BASE_URL`](#general).

## Calendar sync

See [Calendar sync](/docs/deployment/calendar-sync/) for the setup with Google and Microsoft.

| Variable | Default | Purpose |
|---|---|---|
| `UNIFFY_GOOGLE_CALENDAR_CLIENT_ID`, `UNIFFY_GOOGLE_CALENDAR_CLIENT_SECRET` | empty | Your Google OAuth app. Leave empty to let each organization enter its own. |
| `UNIFFY_MICROSOFT_CALENDAR_CLIENT_ID`, `UNIFFY_MICROSOFT_CALENDAR_CLIENT_SECRET` | empty | Your Microsoft Entra app. |
| `UNIFFY_MICROSOFT_CALENDAR_TENANT` | `common` | `common` admits any Microsoft account. A tenant id limits sign in to one organization. |
| `UNIFFY_CALENDAR_PUSH_BASE_URL` | same as `UNIFFY_BASE_URL` | Public https address providers send change notices to. Without one, calendars are checked every five minutes. |

## External calendar feeds

Members can subscribe to calendar links, for example a holiday calendar. The egress worker loads them on a schedule. Organization admins can turn off the feature in the admin pages.

| Variable | Default | Purpose |
|---|---|---|
| `UNIFFY_OUTBOUND_ALLOWED_PRIVATE_NETWORKS` | empty | Comma separated networks that a link from a member may reach. Empty means the public internet only. |

Uniffy refuses links that lead to private, loopback, link local or cloud metadata addresses. It checks every address that a hostname resolves to, and checks again after each redirect. To allow a calendar server in your own network, add its range, for example `10.20.0.0/16`. Organizations cannot change this setting.

If you set `HTTPS_PROXY` or `HTTP_PROXY`, the proxy resolves hostnames. Apply the same restriction on the proxy.

## Support sessions

A platform operator needs a support session to access the content of an organization. See [Admins and operators](/docs/deployment/admins-and-operators/#access-to-content).

| Variable | Default | Purpose |
|---|---|---|
| `UNIFFY_SUPPORT_SESSION_MODE` | `OWNER_APPROVED` | `OWNER_APPROVED` requires the approval of the organization. `OPERATOR_JUSTIFIED` requires only a written reason. |
| `UNIFFY_SUPPORT_SESSION_DEFAULT_DURATION_MINUTES` | `30` | Suggested duration of a session. |
| `UNIFFY_SUPPORT_SESSION_MAX_DURATION_MINUTES` | `120` | Longest duration of a session. |

## Audit log

| Variable | Default | Purpose |
|---|---|---|
| `UNIFFY_AUDIT_EVENTS_FILE_UPLOADED` | `false` | Writes one audit entry for each uploaded file. |

[Client addresses](#client-addresses) explains which address the audit log shows.

## Cache

| Variable | Default | Purpose |
|---|---|---|
| `UNIFFY_CACHE_DISABLED_NAMESPACES` | empty | Comma separated list of Valkey cache namespaces to bypass at runtime. Accepts either a metrics namespace (first segment of the key) or a prefix of several segments. Known namespaces: `chat`, `chat:channel`, `perm`, `agent`, `user`, `provider`. Use only when an operational issue forces a single namespace off without taking the rest down. |

## Metrics

The backend serves Prometheus metrics on `/metrics` of its own port. The workers use the ports from [Workers](#workers).

| Variable | Default | Purpose |
|---|---|---|
| `UNIFFY_PROMETHEUS_MULTIPROC_BASE_DIR` | `/tmp/uniffy_prom_metrics` | The processes of one container collect their metrics in files below this directory. Override only when the container needs a writable path elsewhere. |

## Variables of libraries

These names belong to libraries that Uniffy uses. The Helm chart sets the first four itself.

| Variable | Purpose |
|---|---|
| `PGSSLMODE` | TLS to PostgreSQL: `disable`, `prefer`, `require`, `verify-ca` or `verify-full`. |
| `PGSSLROOTCERT` | File with the certificate authority of PostgreSQL. |
| `AWS_CA_BUNDLE` | File with the certificate authority of the object storage. |
| `TMPDIR` | Directory for temporary files. The media worker needs it on its [disk volume](/docs/deployment/video-processing/#deployment-without-the-helm-chart). |
| `HTTPS_PROXY`, `HTTP_PROXY` | Proxy for requests to external services. |
| `PROMETHEUS_MULTIPROC_DIR` | Exact directory for the metrics files. Replaces `UNIFFY_PROMETHEUS_MULTIPROC_BASE_DIR`. |
