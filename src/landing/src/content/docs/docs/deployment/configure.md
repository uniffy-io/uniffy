---
title: Configure Uniffy environment variables
description: Look up Uniffy environment variables, defaults, and overrides for authentication, databases, storage, workers, video processing, calls, and email.
sidebar:
  label: Environment Variables
  order: 5
---

This page lists the environment variables of the backend and the workers. All processes read the same set. The file `.env.example` in the repository contains a few more, for example for billing on the hosted cloud.

**Helm chart.** Set variables under `config` in the values file. The chart sets all addresses, ports and logins itself. On a virtual machine the values file is `/etc/uniffy/values.yaml`.

**Docker Compose.** Copy `.env.example` from the repository to `.env` and edit it.

Settings that are changed in the admin pages or platform pages take precedence over environment variables.

## Server

| Variable | Default | Purpose |
|---|---|---|
| `HOST` | `0.0.0.0` | Bind address for the HTTP server. |
| `PORT` | `8000` | TCP port the backend listens on. |
| `WORKERS` | `1` | Number of backend processes. Use `1` on Kubernetes and scale the pods instead. Without Kubernetes, use half the number of CPU cores. |
| `STREAM_DRAIN_SECONDS` | `10` | Seconds over which a backend that is told to stop ends its open live streams. The grace period of your platform must be longer. See [Graceful shutdown](#graceful-shutdown). |
| `LOG_LEVEL` | `info` | One of `debug`, `info`, `warning`, `error`, `critical`. |
| `LOG_FORMAT` | `console` | Use `console` for human readable output or `json` for structured logs. |
| `ENVIRONMENT` | `development` | One of `development`, `staging`, `production`. Controls deployment sensitive safety defaults. |
| `CORS_ORIGINS` | `*` | Comma separated list of allowed origins, or `*`. Use `*` only in development. Live editing connections from any other origin are closed with code 4403. |

## Initial setup and registration

These variables create the first accounts and control who can register.

For self hosted deployments, set `ALLOW_PUBLIC_REGISTRATION=false` and `ALLOW_ORG_CREATION=operators_only`. People then join by invitation, and only platform operators create organizations. Public registration was developed for the hosted cloud.

Values on the Server settings page of the platform pages override both variables. Check them there too on an existing deployment.

| Variable | Default | Purpose |
|---|---|---|
| `ALLOW_PUBLIC_REGISTRATION` | `false` | Allows registration without an invitation. Registration stays closed until the setup page is completed. |
| `ALLOW_ORG_CREATION` | `operators_and_owners` | Who can create organizations. `operators_only` allows platform operators. `operators_and_owners` adds owners of an organization that is not suspended. `members` adds every active member. `anyone` adds every signed in user. An unknown value is ignored with a warning. |
| `ACCOUNT_DELETION_GRACE_DAYS` | `14` | Days before a deleted account is erased, from `0` to `30`. The person can restore the account during this time. `0` erases it at the next worker run. A value outside the range is ignored with a warning. The platform server settings override this variable, unless **Server default** is selected there. |
| `INITIAL_ADMIN_PASSWORD` | empty | Password of the first admin. If it is set, Uniffy creates the admin and the default organization at the first start. If it is empty, the first visitor completes the setup page `/setup`, and all other variables in this table that start with `INITIAL_` or `DEFAULT_ORG_` are ignored. |
| `INITIAL_ADMIN_EMAIL` | `admin@uniffy.io` | Email address of the first admin. Also the contact address for web push. |
| `INITIAL_PLATFORM_ADMIN_EMAIL` | same as `INITIAL_ADMIN_EMAIL` | Email address of the platform operator. With a different address, Uniffy creates a separate operator account that belongs to no organization. |
| `INITIAL_PLATFORM_ADMIN_PASSWORD` | `INITIAL_ADMIN_PASSWORD` | Password of the separate operator account. |
| `DEFAULT_ORG_NAME` | `Default` | Name of the first organization. |
| `DEFAULT_ORG_SLUG` | derived from name | Name of the organization in URLs. |

## Authentication and encryption

| Variable | Default | Purpose |
|---|---|---|
| `JWT_SECRET_KEY` | placeholder | HMAC key for signing access tokens. Generate with `openssl rand -hex 32`. Required. |
| `JWT_ACCESS_TOKEN_EXPIRE_MINUTES` | `15` | Access token lifetime. Refresh is handled separately by the auth flow. |
| `AUTH_REVOCATION_CACHE_SECONDS` | `60` | How long each process trusts its last check that a signed in session is still valid. A sign out or deactivation applies at once in the process that handled it and, through Valkey pub/sub, in every other worker and replica as soon as the message arrives. This window bounds the delay when that message is lost, for example while Valkey is down. Sign in, token refresh, MFA and session management, live streams, realtime connections and calls always check fresh. Set `0` to check on every request. Values above `300` are capped. |
| `JWT_VERIFY_CACHE_SIZE` | `10000` | Tokens each process remembers as already verified, so repeat requests skip the signature check. Expiry is still checked every time, and changing `JWT_SECRET_KEY` clears it. About 1 KB per entry. Set `0` to verify every request. |
| `APP_MASTER_KEY` | empty | Master Key Encryption Key (KEK). Wraps every organization Data Encryption Key in `org_encryption_keys` and application secrets such as the VAPID private key. Generate with `python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"`. Must be set before first boot. Losing this key permanently locks every encrypted column. |

| Variable | Default | Purpose |
|---|---|---|
| `MFA_REQUIRED_FOR_SYSTEM_ADMINS` | `true` | Requires two factor authentication for platform operators. The setting on the Server settings page takes precedence after it is changed there. |
| `ASSET_COOKIE_SECURE` | `true` outside development | Sends the cookie for images and videos over HTTPS only. Set `false` if you serve Uniffy over plain HTTP on an internal network. |
| `ASSET_COOKIE_SAMESITE` | `Strict` | `SameSite` mode of this cookie. |
| `ASSET_COOKIE_TTL_MINUTES` | `60` | Lifetime of this cookie, up to 240 minutes. |

Store `APP_MASTER_KEY` in a secrets manager and keep a copy outside the deployment. A database backup cannot be used in full without it.

## PostgreSQL

Uniffy requires PostgreSQL 18. See [PostgreSQL](/docs/deployment/postgresql/) for connection limits, tuning and statistics.

| Variable | Default | Purpose |
|---|---|---|
| `POSTGRES_HOST` | `localhost` | Hostname or IP. |
| `POSTGRES_PORT` | `5432` | TCP port. |
| `POSTGRES_USER` | `uniffy` | Database role. |
| `POSTGRES_PASSWORD` | `uniffy` | Role password. Override outside development. |
| `POSTGRES_DB` | `uniffy` | Database name. |
| `SQL_ECHO` | `false` | Echo every SQL statement to logs, without the values in it. Debug only. |
| `DB_POOL_SIZE` | `30` | Connections each process keeps open for reuse. The backend and every worker process have their own pool. |
| `DB_MAX_OVERFLOW` | `70` | Additional connections allowed beyond the pool under load. They close when returned. |
| `DB_POOL_RECYCLE` | `1800` | Seconds before a pooled connection is replaced. Prevents stale connections. |
| `DB_POOL_PRE_PING` | `false` | Ping every pooled connection before lending it. Off by default because a closed connection is detected without a round trip. Turn it on only if your network silently drops idle connections. |
| `DB_POOL_PING_IDLE_SECONDS` | `30` | A pooled connection idle longer than this gets one ping on its next checkout. `0` skips it. Ignored when `DB_POOL_PRE_PING` is on. |
| `DB_POOL_TIMEOUT` | `10` | Seconds to wait for a free connection before failing the request. |
| `DB_STATEMENT_TIMEOUT_MS` | `30000` | Milliseconds. Applied per SQL statement via `SET statement_timeout`. |
| `DB_COMMAND_TIMEOUT` | `30` | Seconds. `asyncpg` timeout per command. Does not apply to the maintenance connections described below. |

## Valkey

Valkey holds the job queues, live events, caches and live edits that are not saved yet. See [Valkey and live editing](/docs/deployment/valkey/) for persistence, the eviction policy and maintenance.

| Variable | Default | Purpose |
|---|---|---|
| `VALKEY_HOST` | `localhost` | Hostname. |
| `VALKEY_PORT` | `6380` | TCP port. The local compose maps Valkey to 6380 to avoid collision with a host Redis on 6379. |
| `VALKEY_PASSWORD` | `uniffy-valkey-dev` | Auth password. |
| `VALKEY_DATABASE` | `0` | Logical DB used by app code. |
| `VALKEY_PUBSUB_CONNECTIONS` | `4` | Connections per process that carry the live event streams of everyone signed in. All streams share them, so the number of connections does not grow with the number of people online. They open on demand. When one drops it reconnects, and clients reload what they may have missed. |
| `VALKEY_BINARY_MAX_CONNECTIONS` | `10` | Connection cap per process for the pool that stores live edits not yet saved. Connections open on demand, and a call that finds them all busy waits up to 50 ms for one. |
| `REALTIME_VALKEY_PREFLIGHT` | `strict` | Startup check of the eviction policy. `strict` stops accepting live edits into Valkey when the policy is `allkeys-*`. `warn` only logs. |
| `REALTIME_PENDING_BUDGET_BYTES` | empty | Stored bytes of unsaved live edits Valkey may hold across all documents. Each edit counts its bytes, twice its id and 256 bytes of entry overhead, which is close to the memory Valkey spends on it. Empty means a quarter of `maxmemory` capped at 512 MiB, or 256 MiB when `maxmemory` is 0 or unreadable. |

## Live editing

These limits apply to notes, task descriptions and event descriptions. Each backend process applies them separately.

| Variable | Default | Purpose |
|---|---|---|
| `REALTIME_MAX_DOCUMENT_BYTES` | `524288` | Largest rendered text of one document, in UTF-8 bytes. Larger live edits are refused and stay on the editor's device. Content writes through the API use the same cap. |
| `REALTIME_MAX_SNAPSHOT_BYTES` | `8388608` | Largest stored CRDT state of one live document, in bytes. |
| `REALTIME_MAX_DOCS_PER_SOCKET` | `32` | Documents one browser tab or mobile app may have open live at once. |
| `REALTIME_MAX_SOCKETS_PER_USER` | `16` | Live connections one user may hold on each backend process. A connection over the limit is closed with code 1013 and tries again later. |
| `REALTIME_MAX_MESSAGES_PER_SECOND` | `120` | Messages per second one connection may send, with bursts up to twice that. A client above it is disconnected and reconnects. |

## Meilisearch

| Variable | Default | Purpose |
|---|---|---|
| `MEILISEARCH_URL` | `http://localhost:7700` | Base URL of the Meilisearch instance. |
| `MEILISEARCH_MASTER_KEY` | `uniffy-dev-master-key` | Master API key. Required in production. |
| `MEILISEARCH_TIMEOUT` | `30` | HTTP timeout in seconds. |

## Object storage

Object storage holds uploaded files, file versions, thumbnails and playback copies. Any S3 compatible service works, for example AWS S3, Cloudflare R2, MinIO, RustFS or Backblaze B2.

| Variable | Default | Purpose |
|---|---|---|
| `S3_ENDPOINT_URL` | `http://localhost:9000` | Endpoint URL. Set to `https://s3.<region>.amazonaws.com` for AWS, or your provider's URL. |
| `S3_ACCESS_KEY` | `rustfsadmin` | Access key (username). |
| `S3_SECRET_KEY` | `rustfsadmin` | Secret key (password). |
| `S3_BUCKET_NAME` | `uniffy-files` | Bucket for stored objects. Must exist before first write. |
| `S3_REGION` | `us-east-1` | Region. Required even on providers that ignore it. |
| `S3_USE_SSL` | `false` | Use HTTPS to the endpoint. Set `true` for any remote provider. |
| `S3_CONNECT_TIMEOUT` | `10` | Seconds. |
| `S3_READ_TIMEOUT` | `30` | Seconds. |
| `S3_MAX_RETRIES` | `3` | Adaptive backoff. |
| `S3_MAX_POOL_CONNECTIONS` | `64` | Open connections each process keeps to the endpoint for short calls. Raise it if uploads or thumbnail reads queue under load. |

### File versions

| Variable | Default | Purpose |
|---|---|---|
| `FILE_VERSION_RETENTION` | `10` | Number of versions that are kept for each file, from 1 to 100. Organization admins can set their own value in the admin pages. |

## Workers

There are three groups of workers. Each has its own queue:

- The **core worker** handles notifications, reminders, saving live edits, storage cleanup and recovery jobs.
- The **egress worker** handles agents, automations, conversation summaries and connections to external services.
- The **media worker** handles video conversion, thumbnails, metadata and text extraction. It uses the image `uniffy-media-worker`, which includes FFmpeg.

| Variable | Default | Purpose |
|---|---|---|
| `CORE_WORKER_MAX_JOBS` | `10` | Concurrent jobs per core worker. Live edit saves stay at two per process regardless. |
| `CORE_WORKER_POLL_DELAY` | `0.5` | Seconds between queue polls. |
| `EGRESS_WORKER_MAX_JOBS` | `50` | Concurrent jobs per egress worker. Higher because most jobs are I/O waiting. |
| `EGRESS_WORKER_POLL_DELAY` | `0.05` | Seconds between queue polls. The low value keeps the delay of new jobs short. |
| `MEDIA_WORKER_MAX_JOBS` | `2` | Concurrent jobs per media process. |
| `MEDIA_WORKER_POLL_DELAY` | `0.5` | Seconds between media queue polls. |
| `MEDIA_WORKER_JOB_TIMEOUT` | `300` | Default media job timeout in seconds. Video conversions have a longer duration based limit. |
| `WORKER_JOB_TIMEOUT` | `300` | Timeout per core job, in seconds. |
| `EGRESS_WORKER_JOB_TIMEOUT` | `900` | Timeout per job for the egress fleet. An agent answer that uses many slow tools can take this long. |
| `EGRESS_WORKER_DRAIN_SECONDS` | `20` | Seconds an egress worker lets running jobs finish after it is told to stop. The grace period of your platform must be longer. See [Graceful shutdown](#graceful-shutdown). |
| `WORKER_KEEP_RESULT` | `3600` | Seconds to retain completed job results in Valkey. |
| `WORKER_MAX_TRIES` | `3` | Retry attempts before a job is marked failed. |
| `WORKER_HEALTH_CHECK_INTERVAL` | `30` | Seconds between worker health pings. |
| `CORE_WORKER_METRICS_PORT` | `9091` | Prometheus `/metrics` port for the core fleet. |
| `EGRESS_WORKER_METRICS_PORT` | `9092` | Prometheus `/metrics` port for the egress fleet. |
| `MEDIA_WORKER_METRICS_PORT` | `9093` | Prometheus `/metrics` port for the media fleet. |

The Helm chart runs each group as its own Deployment. Without the chart, start one process for each group. All processes must use the same release.

```sh
python -m uniffy --worker-core
python -m uniffy --worker-egress
python -m uniffy --worker-media
```

Each core worker process saves at most two documents at the same time. If `uniffy_realtime_buffer_oldest_pending_seconds` stays above 15 seconds, add core worker processes. A higher `CORE_WORKER_MAX_JOBS` does not help.

## Graceful shutdown

The backend and the egress worker finish their current work before they stop. The platform must wait longer than they do. The Helm chart sets the grace period automatically.

### Backend

On `SIGTERM` the backend accepts no new connections and closes its open streams over `STREAM_DRAIN_SECONDS`. Clients reconnect to another backend and reload their data. Closing the streams gradually avoids a load peak on the remaining backends. Raise the value if the database is under high load during upgrades.

Set the grace period of the platform about 15 seconds longer than `STREAM_DRAIN_SECONDS`. With the default of 10 seconds, the Kubernetes default of 30 seconds is sufficient. In Docker Compose, set `stop_grace_period: 30s`.

An agent test run in the agent builder is stopped two seconds after this time. Agent answers in chat are not affected, because they run on the egress worker.

### Egress worker

On `SIGTERM` the egress worker accepts no new jobs and waits up to `EGRESS_WORKER_DRAIN_SECONDS` for running jobs. Then it cancels the remaining jobs.

A cancelled agent answer keeps the text that is already written and shows **Response interrupted**. Uniffy does not repeat it, because its tools may already have made changes. A cancelled automation records the interruption as its last error and runs again at its next scheduled time.

Set the grace period of the platform about 10 seconds longer than `EGRESS_WORKER_DRAIN_SECONDS`. With the default of 20 seconds, the Kubernetes default is sufficient. In Docker Compose, set `stop_grace_period: 30s`.

An agent can run for up to 15 minutes. If upgrades interrupt too many answers, raise both values. Upgrades then take longer.

## Video processing

[Video processing](/docs/deployment/video-processing/) explains how conversions work and how to size the media worker.

| Variable | Default | Purpose |
|---|---|---|
| `MEDIA_RENDITIONS_ENABLED` | `true` | Allow new playback conversions. When false, pending copies terminate as failed. Existing copies and original playback stay available. Recording swaps remain active. |
| `TRANSCODE_MAX_CONCURRENT` | `1` | Encode slots per media worker process, capped at that worker's `MEDIA_WORKER_MAX_JOBS`. Raise alongside pod CPU, memory and scratch capacity. Replicas add independent capacity. |
| `TRANSCODE_MAX_SOURCE_BYTES` | `8589934592` | Maximum video source size, 8 GiB. Probes, thumbnails and conversions read object storage through HTTP Range without a local source copy. |
| `TRANSCODE_MAX_OUTPUT_BYTES` | `4294967296` | Maximum encoded file size, 4 GiB. Incomplete output is rejected. |
| `TRANSCODE_MAX_DURATION_SECONDS` | `7200` | Maximum video length accepted for conversion, two hours. |
| `TRANSCODE_FFMPEG_TIMEOUT` | `1800` | Minimum encoder deadline. Longer videos receive four times their duration. Worker deadline includes ten extra minutes for storage work. |
| `TRANSCODE_THREADS` | `2` | Decoder and encoder thread budget. Filter processing uses one thread. |
| `MEDIA_SCRATCH_DIRECTORY` | system temporary directory | Existing writable directory for output files. Mount it in every media worker. Compose uses `/var/lib/uniffy/media` on a disk volume. |
| `MEDIA_SCRATCH_MAX_BYTES` | `17179869184` | Scratch admission budget, 16 GiB. Match the disk volume size. Existing files, output reservations and free disk can defer new encodes. |

These limits apply to conversion only. Larger files can still be uploaded, downloaded and played if the browser supports the format.

## Calls

The Helm chart sets all variables in this section. See [Calls](/docs/deployment/calls/).

### LiveKit

| Variable | Default | Purpose |
|---|---|---|
| `LIVEKIT_WS_URL` | `/livekit` | Where the **browser** reaches LiveKit to set up a call. A path belongs to the address of the app. Use a full `wss://` address only for a LiveKit on its own domain. |
| `LIVEKIT_HOST` | `http://localhost:7880` | HTTP URL the **backend** uses for LiveKit admin REST API (server to server). |
| `LIVEKIT_API_KEY` | `devkey` | Shared API key. Rotate together with the secret. |
| `LIVEKIT_API_SECRET` | none | Shared secret, yours to generate: `openssl rand -hex 32`. At least 32 characters, and never one published in the repository. Calls stay disabled until it is set on both the backend and the LiveKit server. |
| `LIVEKIT_VALKEY_DATABASE` | `1` | Valkey logical DB used by LiveKit for its room registry. Kept separate from the app's DB (`VALKEY_DATABASE`) to avoid eviction or pub/sub cross impact. |

| Variable | Default | Purpose |
|---|---|---|
| `CALLS_DEFAULT_SCREEN_SHARE_QUALITY` | `BALANCED` | Highest quality of shared screens in group and channel calls. One of `BALANCED`, `HIGH`, `MAX`. Direct calls use `MAX`. Organization admins can change it for each type of call. |

### Relay

By default browsers connect directly to the address of LiveKit. With a relay they connect to a hostname. The Helm chart uses the relay that is built into LiveKit. Set only one of `LIVEKIT_TURN_URLS` and `TURN_SERVER_URLS`.

| Variable | Default | Purpose |
|---|---|---|
| `LIVEKIT_TURN_URLS` | empty | Comma separated addresses of the relay inside LiveKit, as in `turn:calls.example.com:443?transport=udp`. The logins are signed with `LIVEKIT_API_SECRET`. Needs LiveKit 1.12 or newer with `turn.enabled`. |
| `TURN_SERVER_URLS` | empty | The same for a TURN server that you run. Set one of the two, not both. |
| `TURN_SHARED_SECRET` | empty | Shared secret for ephemeral TURN credentials (TURN REST spec). Must match the relay. Required when `TURN_SERVER_URLS` is set. |
| `TURN_CREDENTIAL_TTL_SECONDS` | `28800` | Lifetime of minted TURN credentials. Must exceed the longest expected call; ICE servers cannot be rotated mid connection. |

## Chat

| Variable | Default | Purpose |
|---|---|---|
| `CHAT_TYPING_MEMBER_LIMIT` | `50` | Channels larger than this skip typing broadcasts to bound Valkey pub/sub work. |
| `CHAT_RATE_LIMIT_WINDOW_SECONDS` | `60` | Time window for the limits below. They apply to each user in each organization. |
| `CHAT_SEND_RATE_LIMIT` | `60` | Messages in one time window. |
| `CHAT_CHANNEL_CREATE_RATE_LIMIT` | `10` | New channels in one time window. |
| `CHAT_MEMBER_ADD_RATE_LIMIT` | `30` | Added channel members in one time window. |
| `CHAT_REACTION_ADD_RATE_LIMIT` | `120` | Reactions in one time window. |

## External calendar feeds

Members can subscribe to calendar links, for example a holiday calendar. The egress worker loads them on a schedule. Organization admins can turn off the feature in the admin pages.

| Variable | Default | Purpose |
|---|---|---|
| `OUTBOUND_ALLOWED_PRIVATE_NETWORKS` | empty | CIDRs a member typed link may reach. Empty means the public internet only. |

Uniffy refuses links that lead to private, loopback, link local or cloud metadata addresses. It checks every address that a hostname resolves to, and checks again after each redirect. To allow a calendar server in your own network, add its range, for example `10.20.0.0/16`. Organizations cannot change this setting.

If you set `HTTPS_PROXY` or `HTTP_PROXY`, the proxy resolves hostnames. Apply the same restriction on the proxy.

## Calendar sync

See [Calendar sync](/docs/deployment/calendar-sync/) for the setup with Google and Microsoft.

| Variable | Default | Purpose |
|---|---|---|
| `GOOGLE_CALENDAR_CLIENT_ID`, `GOOGLE_CALENDAR_CLIENT_SECRET` | empty | Your Google OAuth app. Leave empty to let each organization enter its own. |
| `MICROSOFT_CALENDAR_CLIENT_ID`, `MICROSOFT_CALENDAR_CLIENT_SECRET` | empty | Your Microsoft Entra app. |
| `MICROSOFT_CALENDAR_TENANT` | `common` | `common` admits any Microsoft account. A tenant id limits sign in to one organization. |
| `CALENDAR_PUSH_BASE_URL` | `UNIFFY_BASE_URL` | Public https address providers send change notices to. Without one, calendars are checked every five minutes. |

## Email

These variables set the default mail server. Uniffy uses it for organizations without their own mail server and for system mail such as password resets. You can also set the default in the platform pages. Organization admins can set their own mail server in the admin pages.

Uniffy sends all mail over SMTP. For Resend, use `smtp.resend.com`, port `587`, the username `resend` and your API key as the password.

| Variable | Default | Purpose |
|---|---|---|
| `MAIL_FROM_ADDRESS` | empty | Default `From` address. Required to send mail. |
| `MAIL_FROM_NAME` | `Uniffy` | Display name shown to recipients. |
| `MAIL_REPLY_TO` | empty | Optional `Reply-To` header. |
| `MAIL_RATE_LIMIT_PER_MIN` | `100` | Per organization or per system cap, enforced via a Valkey token bucket. |
| `MAIL_DELIVERY_LOG_ENABLED` | `false` | Persist one row per send in `mail_delivery_log`. Off saves storage; on gives forensics. |
| `UNIFFY_BASE_URL` | `http://localhost:5173` | Public app URL used to build user facing links in outbound email (accept invite, password reset, support session notifications). No trailing slash. Example: `https://cloud.uniffy.io`. |
| `SMTP_HOST` | empty | SMTP server hostname. |
| `SMTP_PORT` | `587` | SMTP port. `587` for STARTTLS, `465` for implicit TLS. |
| `SMTP_USERNAME` | empty | SMTP auth user. For Resend: `resend`. |
| `SMTP_PASSWORD` | empty | SMTP auth password. For Resend: your API key. |
| `SMTP_USE_TLS` | `true` | Use STARTTLS on connect. Disable only for plain text dev relays. |

## Support sessions

A platform operator needs a support session to access the content of an organization. See [Admins and operators](/docs/deployment/admins-and-operators/#access-to-content).

| Variable | Default | Purpose |
|---|---|---|
| `SUPPORT_SESSION_MODE` | `OWNER_APPROVED` | `OWNER_APPROVED` requires the approval of the organization. `OPERATOR_JUSTIFIED` requires only a written reason. |
| `DEFAULT_SUPPORT_SESSION_DURATION_MINUTES` | `30` | Suggested duration of a session. |
| `MAX_SUPPORT_SESSION_DURATION_MINUTES` | `120` | Longest duration of a session. |

## Audit log

| Variable | Default | Purpose |
|---|---|---|
| `TRUSTED_PROXY_HOPS` | `0` | Number of proxies in front of the backend. Set `1` for one proxy and `2` for two. Uniffy takes the client address from this position, counted from the right, in `X-Forwarded-For`. With `0` it uses the address of the connection and ignores the header. |
| `AUDIT_EVENTS_FILE_UPLOADED` | `false` | Writes one audit entry for each uploaded file. Accepts `1`, `true` and `yes`. |

The client address is used in the audit log and for rate limits. With `TRUSTED_PROXY_HOPS=0`, connections from private addresses are not limited per address, so that a missing setting does not block all users behind a proxy.

## Cache

| Variable | Default | Purpose |
|---|---|---|
| `CACHE_DISABLED_NAMESPACES` | empty | Comma separated list of Valkey cache namespaces to bypass at runtime. Accepts either a metrics namespace (first segment of the key) or a prefix of several segments. Known namespaces: `chat`, `chat:channel`, `perm`, `agent`, `user`, `provider`. Use only when an operational issue forces a single namespace off without taking the rest down. |
| `PROVIDER_CLIENT_LRU_SIZE` | `5000` | Connections to AI providers that each process keeps ready. Set it above the number of provider keys in the deployment. |
| `INTEGRATION_CLIENT_LRU_SIZE` | `5000` | The same for integrations. |

## Metrics

The backend serves Prometheus metrics on `/metrics` of its own port. The workers use the ports from [Workers](#workers).

The processes of one container collect their metrics in files. These variables set the directory:

| Variable | Default | Purpose |
|---|---|---|
| `PROMETHEUS_MULTIPROC_BASE_DIR` | `/tmp/uniffy_prom_metrics` | Base directory for the per component subdirs. Override only when the container needs a writable path elsewhere. |
| `PROMETHEUS_MULTIPROC_DIR` | unset | Explicit override; bypasses the per component subdir. |
