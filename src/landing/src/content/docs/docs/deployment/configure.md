---
title: Configure Uniffy environment variables
description: Look up Uniffy environment variables, defaults, and overrides for authentication, databases, storage, workers, video processing, calls, and email.
sidebar:
  label: Configure Uniffy
  order: 6
---

Uniffy is configured through environment variables. The backend, workers, and supporting services all read from the same set. A working starting point lives at `.env.example` in the repository; copy it to `.env` and edit before running the stack.

## Server

| Variable | Default | Purpose |
|---|---|---|
| `HOST` | `0.0.0.0` | Bind address for the HTTP server. |
| `PORT` | `8000` | TCP port the backend listens on. |
| `WORKERS` | `1` | Number of Granian worker processes. Use `1` for Kubernetes deployments since pods scale horizontally. Use `NUM_CPU / 2` if the backend runs on VM instances. |
| `STREAM_DRAIN_SECONDS` | `10` | Seconds over which a backend that is told to stop ends its open live streams. The stop grace of your platform must be longer. See [Stopping a backend](#stopping-a-backend). |
| `LOG_LEVEL` | `info` | One of `debug`, `info`, `warning`, `error`, `critical`. |
| `LOG_FORMAT` | `console` | Use `console` for human readable output or `json` for structured logs. |
| `ENVIRONMENT` | `development` | One of `development`, `staging`, `production`. Controls deployment sensitive safety defaults. |
| `CORS_ORIGINS` | `*` | Comma separated list of allowed origins, or `*`. Use `*` only in development. Live editing connections from any other origin are closed with code 4403. |

### Stopping a backend

Every open browser tab and phone holds live streams to one of your backends. When that backend gets a `SIGTERM`, it takes no new connections and ends its streams one after another over `STREAM_DRAIN_SECONDS`. Each client reconnects to another backend within a few seconds and reloads what it shows. Nobody has to refresh.

The wait exists for the backends that stay. A client that comes back reloads its lists, its counts and the open conversation. A thousand of them in the same second is a load spike, and spread over ten seconds it is not. Raise the value if your database gets busy during upgrades. The price is a slower rollout.

An agent test run in the builder may use the whole wait and is cut off two seconds after it. Agent replies in chat are not affected, because they run on the egress worker.

Your platform has to wait longer than that, or it kills the process before it is done. Leave about fifteen seconds on top:

| Platform | Setting | Default | With the default of 10 |
|---|---|---|---|
| Kubernetes | `terminationGracePeriodSeconds` on the pod | 30 seconds | Fits. |
| Docker Compose | `stop_grace_period` on the service | 10 seconds | Set it to `30s`. |

## PostgreSQL

The primary store. Uniffy targets PostgreSQL 18 and requires async (`asyncpg`).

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

Total max connections per backend pod is `WORKERS * (DB_POOL_SIZE + DB_MAX_OVERFLOW)`. Include backend, core, egress, and media pods when sizing Postgres `max_connections`.

Add three for account erasure. While the core worker erases accounts it opens up to three connections of its own, outside the pool. They show up in `pg_stat_activity` as `uniffy-maintenance`. Some of their statements read whole tables, so `DB_COMMAND_TIMEOUT` does not end them. `DB_STATEMENT_TIMEOUT_MS` still applies, except in the steps that lift it on purpose. The run has a time limit of its own.

Stock PostgreSQL allows 100 connections, and one busy process can take all of them. Raise `max_connections` first. An unused slot costs little.

If your server caps connections, lower `DB_POOL_SIZE` and `DB_MAX_OVERFLOW` instead. The price is that requests queue sooner when many people arrive at once, and fail after `DB_POOL_TIMEOUT`.

### Tuning

Stock PostgreSQL settings fit a tiny machine: 128 MB of shared buffers and 4 MB per sort. Uniffy runs on them. Lists and searches over a large file collection then read from disk far more than they need to. Raise these four first.

| Parameter | Starting value | Why |
|---|---|---|
| `shared_buffers` | 25% of the memory you budget for PostgreSQL | PostgreSQL's own cache for hot tables and indexes. |
| `effective_cache_size` | 75% of that budget | Tells the planner how much the operating system caches as well, so it picks index scans. Allocates nothing. |
| `work_mem` | `16MB` | Memory for each sort or hash step before it spills to disk. One query can use several, so keep it modest when `max_connections` is high. |
| `random_page_cost` | `1.1` on SSD | The stock value of 4 assumes spinning disks and steers the planner away from indexes. |

On the bundled database, set them under `postgres.parameters` in your Helm values. On your own server, set them in `postgresql.conf` or your provider's parameter group. Changing `shared_buffers` needs a PostgreSQL restart.

The 8 GB machine from [Install on k3s](/docs/deployment/install-k3s/) runs everything on one host. A budget of about 2 GB for PostgreSQL there means `shared_buffers: 512MB` and `effective_cache_size: 1536MB`.

### Query statistics

The `pg_stat_statements` extension counts how often each query runs and how long it takes. The numbers stay inside your database. Turn it on before you chase a slow page, because it shows which queries cost the most in total.

On the bundled database, add any parameter that starts with `pg_stat_statements.`. CloudNativePG then loads the library and creates the extension in every database.

```yaml
postgres:
  parameters:
    pg_stat_statements.max: "10000"
```

On your own server, add `pg_stat_statements` to `shared_preload_libraries`, restart PostgreSQL, and run `CREATE EXTENSION pg_stat_statements;` in the Uniffy database. Most managed PostgreSQL services ship the extension ready to enable.

The queries that cost the most in total:

```sql
SELECT calls, round(total_exec_time) AS total_ms, round(mean_exec_time::numeric, 1) AS mean_ms, query
FROM pg_stat_statements
ORDER BY total_exec_time DESC
LIMIT 20;
```

### Personal data in the PostgreSQL log

Uniffy keeps mail addresses and other typed values out of its own logs. PostgreSQL writes a log too, and it is less careful. When it refuses a row, it logs the row.

Say two people sign up with the same address at the same moment. The second one is refused, and the address lands in the PostgreSQL log. It stays there after the account is erased, for as long as you keep that log.

You can switch this off for the role Uniffy connects with. Run this once as a superuser, with your own role name:

```sql
ALTER ROLE uniffy SET log_min_messages = 'log';
```

It applies to new connections, so restart the backend and the workers afterwards. On the bundled database, open `psql` inside the primary PostgreSQL pod. You are the superuser there.

You lose little. Uniffy logs every failure it did not expect, with the statement and the constraint but without the values. Errors from PostgreSQL's own background work still show up, because they do not run under that role.

Do not count on `log_error_verbosity = terse` for this. It cleans the plain text log only. The CSV and JSON logs still print the whole row, and CloudNativePG uses CSV.

## Authentication and encryption

| Variable | Default | Purpose |
|---|---|---|
| `JWT_SECRET_KEY` | placeholder | HMAC key for signing access tokens. Generate with `openssl rand -hex 32`. Required. |
| `JWT_ACCESS_TOKEN_EXPIRE_MINUTES` | `15` | Access token lifetime. Refresh is handled separately by the auth flow. |
| `AUTH_REVOCATION_CACHE_SECONDS` | `60` | How long each process trusts its last check that a signed in session is still valid. A sign out or deactivation applies at once in the process that handled it and, through Valkey pub/sub, in every other worker and replica as soon as the message arrives. This window bounds the delay when that message is lost, for example while Valkey is down. Sign in, token refresh, MFA and session management, live streams, realtime connections and calls always check fresh. Set `0` to check on every request. Values above `300` are capped. |
| `JWT_VERIFY_CACHE_SIZE` | `10000` | Tokens each process remembers as already verified, so repeat requests skip the signature check. Expiry is still checked every time, and changing `JWT_SECRET_KEY` clears it. About 1 KB per entry. Set `0` to verify every request. |
| `APP_MASTER_KEY` | empty | Master Key Encryption Key (KEK). Wraps every organization Data Encryption Key in `org_encryption_keys` and application secrets such as the VAPID private key. Generate with `python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"`. Must be set before first boot. Losing this key permanently locks every encrypted column. |

Store `APP_MASTER_KEY` in a secrets manager and back it up outside the deployment. Never log it. A database backup without this key cannot restore encrypted secrets.

## Initial seed and registration

These settings control the first database seed, whether registration is open, and who may create organizations.

Public registration and self service organization creation were developed for Uniffy's hosted SaaS. They are not intended for self hosted use. The controls remain in the shared codebase and are documented here so operators can identify them.

For self hosting, set `ALLOW_PUBLIC_REGISTRATION=false` and `ALLOW_ORG_CREATION=operators_only`. Create the first organization through setup or the initial seed, then invite people to join. Platform operators can create additional organizations when needed.

Values saved in the platform's Server Settings override both environment variables. On an existing deployment, check those settings too: public registration should be off and organization creation restricted to platform operators.

| Variable | Default | Purpose |
|---|---|---|
| `ALLOW_PUBLIC_REGISTRATION` | `false` | SaaS public signup control. Keep `false` for self hosting so people join through invitations. While the deployment still waits for `/setup`, registration is refused regardless of this value. |
| `ALLOW_ORG_CREATION` | `operators_and_owners` | SaaS organization creation policy. Use `operators_only` for self hosting. Each value adds to the one before it: `operators_only` permits platform operators; `operators_and_owners` adds owners of an organization that is not suspended; `members` adds anyone with an active membership; `anyone` adds every signed in user, including users with no organization. An unknown value is ignored with a warning and the built-in default applies. |
| `ACCOUNT_DELETION_GRACE_DAYS` | `14` | Days a deleted account stays locked but restorable before it is erased. Signing in during that time offers to restore it. `0` erases at the next worker run, with no way back. The maximum is `30`. A value outside that range is ignored with a warning and the default applies. A period chosen in the platform server settings takes precedence over this variable. Choose **Server default** there to follow the variable again. |
| `INITIAL_ADMIN_EMAIL` | `admin@uniffy.io` | Email of the seeded admin user. Also the VAPID contact email for web push when the admin is seeded. The setup page uses the operator's address instead. |
| `INITIAL_ADMIN_PASSWORD` | empty | This one decides whether anything is seeded. Leave it empty and nothing is seeded. The first visit opens `/setup`, which creates the platform operator and the first organization in one step. Every other `INITIAL_*` value and both `DEFAULT_ORG_*` values are then ignored, so setting only `INITIAL_PLATFORM_ADMIN_EMAIL` and `INITIAL_PLATFORM_ADMIN_PASSWORD` seeds nothing and still opens `/setup`. Set it to seed the admin and the default organization at first boot instead, with no setup page. Change a seeded password right after the first sign in. |
| `INITIAL_PLATFORM_ADMIN_EMAIL` | same as `INITIAL_ADMIN_EMAIL` | Read only when `INITIAL_ADMIN_PASSWORD` is set. Leave it unset and the seeded admin is also the platform operator. Set a distinct address and the operator is seeded as a separate account with no organization membership. |
| `INITIAL_PLATFORM_ADMIN_PASSWORD` | `INITIAL_ADMIN_PASSWORD` | Read only when `INITIAL_ADMIN_PASSWORD` is set and the operator is a separate account. |
| `DEFAULT_ORG_NAME` | `Default` | Name of the organization seeded at first boot. The setup page asks for its own name. |
| `DEFAULT_ORG_SLUG` | derived from name | Slug used in URLs. Leave empty to generate it from the name. |

## Valkey

Valkey backs the ARQ job queue, pub/sub channels, the operational cache, and the buffer of live edits that PostgreSQL does not hold yet.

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

Queue, pub/sub, and cache connection profiles are set in code. Cache calls have a 150 ms deadline, so a slow Valkey becomes a cache miss instead of stalling the request. Live edit calls have the same deadline but never fall back to PostgreSQL. The edit stays on the editor's device, the chip reads Saving unavailable, and the editor sends it again a few seconds later.

**Eviction requirement.** Valkey's eviction policy must not be one of the `allkeys-*` policies. Under those, Valkey can silently delete edits that are waiting for their save when memory runs low. `noeviction`, the Valkey default, and every `volatile-*` policy are safe. Waiting edits carry no expiry, so caches go first, and a full instance refuses new edits instead of dropping old ones. Editors show that as Saving unavailable and keep the edits on the device.

The backend and every worker read the eviction policy, `maxmemory` and the persistence settings at startup, and again as soon as they reach a restarted or replaced Valkey. With `REALTIME_VALKEY_PREFLIGHT=strict`, a confirmed `allkeys-*` policy turns live edit acceptance off. Editors keep working on their device copies and show Saving unavailable. Content writes through the API to documents that currently hold a live edit buffer fail with a retryable error. The log names the setting to change. A document holds that buffer from the moment someone opens it in a live editor until an hour passes without new edits. `warn` accepts edits anyway and logs the risk.

Some managed services hide `CONFIG`. The policy is then unknown. Uniffy logs the requirement at startup and carries on, so check the policy yourself. `GET /healthz` reports the outcome as `realtime_buffer`, one of `enabled`, `disabled`, `unknown` or `not_run`, and the `uniffy_realtime_valkey_preflight` metric carries the same verdict. Platform admins see it on the Realtime edit buffer card of the platform overview. The card also shows the persistence Valkey reports, the budget and where it came from, and how many edits are waiting across the deployment. It refreshes every 15 seconds. Persistence is never required. [Backups and Restore](/docs/deployment/backups/#valkey-and-edits-not-yet-saved) lists what each persistence setting can lose.

The budget is a ceiling, not a reservation. It is split evenly across sixteen fixed buckets. One document may use at most a quarter of its bucket's share, up to 16 MiB, and 4096 waiting edits. One organization may use at most half of that share, so a single tenant cannot fill a bucket for everyone else. An edit over any of these limits is refused for now and kept on the device until saves catch up.

On our SaaS, public signup and organization creation add another capacity concern: someone who creates several organizations can still fill a bucket. SaaS operators should watch `uniffy_realtime_buffer_pending_bytes`. Self hosted deployments should keep the invitation and operator controls described above.

## Realtime editing

Limits for live editing of notes, task descriptions and event descriptions. Each backend process applies them on its own.

| Variable | Default | Purpose |
|---|---|---|
| `REALTIME_MAX_DOCUMENT_BYTES` | `524288` | Largest rendered text of one document, in UTF-8 bytes. Larger live edits are refused and stay on the editor's device. Content writes through the API use the same cap. |
| `REALTIME_MAX_SNAPSHOT_BYTES` | `8388608` | Largest stored CRDT state of one live document, in bytes. |
| `REALTIME_MAX_DOCS_PER_SOCKET` | `32` | Documents one browser tab or mobile app may have open live at once. |
| `REALTIME_MAX_SOCKETS_PER_USER` | `16` | Live connections one user may hold on each backend process. A connection over the limit is closed with code 1013 and tries again later. |
| `REALTIME_MAX_MESSAGES_PER_SECOND` | `120` | Messages per second one connection may send, with bursts up to twice that. A client above it is disconnected and reconnects. |

## Meilisearch

Backs universal `@` mention lookup and full text search.

| Variable | Default | Purpose |
|---|---|---|
| `MEILISEARCH_URL` | `http://localhost:7700` | Base URL of the Meilisearch instance. |
| `MEILISEARCH_MASTER_KEY` | `uniffy-dev-master-key` | Master API key. Required in production. |
| `MEILISEARCH_TIMEOUT` | `30` | HTTP timeout in seconds. |

## Workers

Uniffy runs three ARQ worker fleets. Each has its own queue and concurrency settings.

The **core worker** handles notifications, reminders, saving live edits to PostgreSQL, storage cleanup and recovery schedules. The **egress worker** handles agent runtime, conversation compaction, cron and external API integrations.

Each core worker process saves at most two documents at a time, whatever `CORE_WORKER_MAX_JOBS` allows. When many documents are edited at once, add core worker processes rather than job slots. `uniffy_realtime_buffer_oldest_pending_seconds` on the core worker metrics stays near ten seconds while saves keep up; when it stays above fifteen, the fleet is too small.

The **media worker** handles video conversion, thumbnails, metadata and document extraction. Its separate `uniffy-media-worker` image contains FFmpeg and ffprobe. PDF and Office parsers also remain in the backend image for agent document reads.

| Variable | Default | Purpose |
|---|---|---|
| `CORE_WORKER_MAX_JOBS` | `10` | Concurrent jobs per core worker. Live edit saves stay at two per process regardless. |
| `CORE_WORKER_POLL_DELAY` | `0.5` | Seconds between queue polls. |
| `EGRESS_WORKER_MAX_JOBS` | `50` | Concurrent jobs per egress worker. Higher because most jobs are I/O waiting. |
| `EGRESS_WORKER_POLL_DELAY` | `0.05` | Aggressive polling for low queue latency. |
| `MEDIA_WORKER_MAX_JOBS` | `2` | Concurrent jobs per media process. |
| `MEDIA_WORKER_POLL_DELAY` | `0.5` | Seconds between media queue polls. |
| `MEDIA_WORKER_JOB_TIMEOUT` | `300` | Default media job timeout in seconds. Video conversions have a longer duration based limit. |
| `WORKER_JOB_TIMEOUT` | `300` | Timeout per core job, in seconds. |
| `EGRESS_WORKER_JOB_TIMEOUT` | `900` | Timeout per job for the egress fleet. Agent runtime jobs may legitimately run up to `MAX_TOOL_ITERATIONS * 60s` when slow tools fan out. |
| `EGRESS_WORKER_DRAIN_SECONDS` | `20` | Seconds an egress worker lets running jobs finish after it is told to stop. The stop grace of your platform must be longer. See [Stopping an egress worker](#stopping-an-egress-worker). |
| `WORKER_KEEP_RESULT` | `3600` | Seconds to retain completed job results in Valkey. |
| `WORKER_MAX_TRIES` | `3` | Retry attempts before a job is marked failed. |
| `WORKER_HEALTH_CHECK_INTERVAL` | `30` | Seconds between worker health pings. |
| `CORE_WORKER_METRICS_PORT` | `9091` | Prometheus `/metrics` port for the core fleet. |
| `EGRESS_WORKER_METRICS_PORT` | `9092` | Prometheus `/metrics` port for the egress fleet. |
| `MEDIA_WORKER_METRICS_PORT` | `9093` | Prometheus `/metrics` port for the media fleet. |

Run each fleet as a separate process or Deployment. Core and egress use the backend image. Media uses `ghcr.io/uniffy-io/uniffy-media-worker` with the same release tag:

```sh
python -m uniffy --worker-core
python -m uniffy --worker-egress
python -m uniffy --worker-media
```

Set CPU and memory requests and limits in the Kubernetes Deployment. Size media resources for accepted inputs and concurrency, and provide disk backed scratch space. Development limits live in the Compose service definition.

When upgrading from a release that runs media jobs on core, pause new uploads and recordings, then let existing core media jobs finish before replacing workers. Start all fleets at the same release version. Pending durable file work is also recovered from PostgreSQL onto the media queue. See [Upgrades](/docs/deployment/upgrades/#moving-media-work-off-core).

### Stopping an egress worker

On `SIGTERM` an egress worker takes no new job and lets the running ones finish, for up to `EGRESS_WORKER_DRAIN_SECONDS`. Whatever still runs after that is cancelled and gets a few seconds to clean up.

An agent reply that is cut off keeps the text written so far, and the message that asked for it shows **Response interrupted**. Uniffy never starts that run again on its own, because its tools may already have changed something. Ask again if you still need the answer. An automation that is cut off shows the interruption as its last error and runs again at its next scheduled time.

Your platform has to wait longer than the worker does. If its own limit runs out first, it kills the process and nothing is cleaned up. Leave about ten seconds between the two:

| Platform | Setting | Default | With the default wait of 20 |
|---|---|---|---|
| Kubernetes | `terminationGracePeriodSeconds` on the pod | 30 seconds | Fits. |
| Docker Compose | `stop_grace_period` on the service | 10 seconds | Set it to `30s`. |

An agent run may take up to 15 minutes, so some replies outlast any wait you would accept. Raise both values together if your team loses too many of them during upgrades. The price is a slower rollout.

## Object storage (S3 compatible)

Stores original uploads, attachments, file versions, thumbnails, and completed video playback copies. Any S3 compatible service works: AWS S3, Cloudflare R2, MinIO, RustFS, Backblaze B2, etc.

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

## Chat

| Variable | Default | Purpose |
|---|---|---|
| `CHAT_TYPING_MEMBER_LIMIT` | `50` | Channels larger than this skip typing broadcasts to bound Valkey pub/sub work. |

## External calendar feeds

Members can follow an external calendar link, such as a Google or Outlook secret address or a holiday feed, as a read only calendar. The egress worker fetches each link on a schedule. The API process never does. Feed subscriptions are enabled by default; organization admins can disable them on `/admin/calendar`.

| Variable | Default | Purpose |
|---|---|---|
| `OUTBOUND_ALLOWED_PRIVATE_NETWORKS` | empty | CIDRs a member typed link may reach. Empty means the public internet only. |

A link a member types is a request your servers make on their behalf, so we refuse anything that resolves to a private, loopback, link local or cloud metadata address. We check every address a name resolves to, pin the connection to the address we checked, and check again after every redirect. If your team publishes a calendar from a server on your own network, list its range in `OUTBOUND_ALLOWED_PRIVATE_NETWORKS`, for example `10.20.0.0/16`. Nobody can change that from inside an organization.

If you route outbound traffic through `HTTPS_PROXY` or `HTTP_PROXY`, the proxy resolves names. It becomes the place that decides which networks are reachable, so give it the same rule.

## Google Calendar and Microsoft 365 sync

Members can connect a Google account (Workspace or personal Gmail) or a Microsoft account (work, school or personal Outlook) and keep its calendars in step with Uniffy. Changes made on either side show up on the other. Organization admins control who can connect accounts and whether edits sync back on `/admin/calendar`. By default, all members may connect and sync edits back. Connecting requires a configured OAuth app and the member completing sign-in.

All calendar provider requests run on the egress worker, including OAuth token exchange, account lookup and disconnect cleanup. Connecting an account needs a running egress worker; the API waits up to 65 seconds for its response. Callback codes travel encrypted through the queue. Disconnect takes effect locally before provider cleanup is queued.

Our copy of the tokens is gone at once. Withdrawing the permission at the provider is a second step, and it differs.

For Google, the egress worker asks Google to revoke it. When Google does not answer, it tries up to seven times over about ten hours, then gives up. A queue that is down has the same effect. The member can always remove the app in their Google account settings. The permission stays on purpose while the same Google account is still connected through the same app somewhere else, for example in a second organization. It is withdrawn with the last connection.

Microsoft has no revoke endpoint. The member removes the consent in their Microsoft account.

Erasing an account disconnects its calendars the same way, in every organization it ever belonged to. It also removes the mirrored events of calendars that were still private.

| Variable | Default | Purpose |
|---|---|---|
| `GOOGLE_CALENDAR_CLIENT_ID`, `GOOGLE_CALENDAR_CLIENT_SECRET` | empty | Your Google OAuth app. Leave empty to let each organization enter its own. |
| `MICROSOFT_CALENDAR_CLIENT_ID`, `MICROSOFT_CALENDAR_CLIENT_SECRET` | empty | Your Microsoft Entra app. |
| `MICROSOFT_CALENDAR_TENANT` | `common` | `common` admits any Microsoft account. A tenant id limits sign in to one organization. |
| `CALENDAR_PUSH_BASE_URL` | `UNIFFY_BASE_URL` | Public https address providers send change notices to. Without one, calendars are checked every five minutes. |

Set the variables on the backend and on both workers, then restart them. An organization can also enter its own apps on `/admin/calendar`, which take precedence over yours. Changing an app signs every member out of that provider, because their access was granted to the old one.

Register this redirect URI with both apps:

```
https://your-uniffy-host/calendar/connect/callback
```

### Google

1. In the Google Cloud console, create a project and enable the Google Calendar API.
2. Under Google Auth Platform, set the audience to External so personal Gmail accounts can connect. Add the scopes `openid`, `email`, `https://www.googleapis.com/auth/calendar.events` and `https://www.googleapis.com/auth/calendar.calendarlist.readonly`.
3. While the app is in Testing, add each account that will connect under Test users. Google expires their access after seven days, so members see a reconnect notice weekly until you publish.
4. Create an OAuth client of type Web application and add the redirect URI above.
5. To publish, Google reviews the app because `calendar.events` is a sensitive scope. Plan for a privacy policy and a short demo video.

### Microsoft

1. In the Microsoft Entra admin center, register an app that accepts accounts in any organizational directory and personal Microsoft accounts.
2. Add a Web redirect URI with the address above.
3. Create a client secret and note when it expires. The longest is 24 months.
4. Under API permissions, add the delegated Microsoft Graph permissions `openid`, `email`, `profile`, `offline_access`, `User.Read` and `Calendars.ReadWrite`. Members consent for themselves. Some organizations only let admins approve new apps, and their members are told to ask.

### What syncs

Title, description, time, all day, time zone, location, status, privacy, free or busy, repeat rules and guests sync both ways. Guests from outside your organization are shown on the event. A Uniffy meeting link is added to the description as a `Join:` line. Rooms, chat channels, tags, linked items and reminders stay in Uniffy.

When the same event changes on both sides before a sync, the later edit wins and the provider wins a tie. The losing version is kept in the event activity and the person who made it is told. A repeat rule Uniffy cannot express is shown occurrence by occurrence and stays editable only in Google Calendar or Outlook.

Disconnecting stops sync and keeps every event on both sides. Connecting the same account again picks up where it left off without duplicates.

## Video processing

Media workers prepare completed MP4 copies for uploaded videos. Browsers try the original first and use the copy if original playback fails. Uploaded originals remain in storage; screen recordings replace their WebM source with the promised MP4 after conversion succeeds.

Recording conversions and playback copies share an encode limit within each media worker process. Run one media worker process per pod. Each pod gets its own slots. Three pods with two encode slots each can run six conversions at once. LiveKit calls do not use these workers or settings.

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

These byte limits bound processing, not the general upload quota. Files outside conversion limits may still play in a compatible browser or be downloaded as originals.

Only encoded MP4 output needs video scratch space. Sources stay in object storage, including during thumbnail generation. A full conversion still transfers source bytes over the network and can reread ranges. Compose gives media workers a disk backed scratch volume. Kubernetes settings are below.

`MEDIA_SCRATCH_MAX_BYTES` defaults to `17179869184` (16 GiB). Match it to the scratch volume's size limit. Each encode reserves its output cap plus 256 MiB for packet and MP4 finalization overhead. The worker keeps another 256 MiB free and checks existing scratch files and filesystem free space before admission. Insufficient space defers the job without consuming an attempt. Reservations are conservative and can reduce concurrency before the disk fills.

An occupied encode slot delays work without consuming a conversion attempt. Transient conversion failures retry up to three attempts. Recovery runs every five minutes to find pending work and reclaim processing claims after their maximum lifetime. Expired cleanup records remove abandoned objects after live references are checked.

Configure your object store to abort incomplete multipart uploads after one day. This covers a process dying before its upload identifier reaches PostgreSQL.

Disabling conversion does not cancel an encoder already running. Apply environment changes by restarting backend and all worker Deployments with matching settings. Failed copies are terminal for that file version; replacing or restoring the file starts a new attempt budget.

### Media scratch on Kubernetes

Use a disk backed `emptyDir` for temporary files. Originals and completed copies live in object storage, so the media worker needs no PVC. Set both `MEDIA_SCRATCH_DIRECTORY` and `TMPDIR` to the mount so conversion files and other temporary work use the same disk. A memory backed volume counts against pod RAM.

This pod template fragment starts with one media replica, four job slots, and two encode slots per pod, matching `.env.example`. Apply it to the media Deployment, with the same configuration and Secret references as the backend. Replace `RELEASE_VERSION` with the backend's release version, or use the media image digest from that release's verified `images.txt`.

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
          command: [python, -m, uniffy, --worker-media]
          securityContext:
            allowPrivilegeEscalation: false
            readOnlyRootFilesystem: true
            capabilities:
              drop: [ALL]
          env:
            - name: MEDIA_WORKER_MAX_JOBS
              value: "4"
            - name: TRANSCODE_MAX_CONCURRENT
              value: "2"
            - name: MEDIA_SCRATCH_MAX_BYTES
              value: "17179869184"
            - name: MEDIA_SCRATCH_DIRECTORY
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

Keep the root filesystem read only and mount scratch for temporary writes. FFmpeg and ffprobe receive only a fixed binary search path and locale settings. Worker credentials stay out of their environment.

Restrict media pod egress to your DNS, PostgreSQL, Valkey, Meilisearch and object storage endpoints with a [NetworkPolicy](https://kubernetes.io/docs/concepts/services-networking/network-policies/). Match selectors and ports to your deployment, including external storage or node local DNS where used. Your network plugin must enforce these policies. The decoder still shares the worker's user, filesystem and network; these controls do not provide a separate decoder sandbox.

Two encodes reserve 8.5 GiB with the 4 GiB output cap. Another 256 MiB stays free. The 16 GiB scratch volume leaves room for temporary work and conservative admission checks. The pod's 20 GiB ephemeral storage limit also covers logs and writable container layers. Nodes need enough free disk for every scheduled media pod.

Normal completion and cancellation remove output files. A killed process can leave scratch files until pod replacement discards `emptyDir`. Those files count against admission. If scratch pressure persists after jobs stop, replace the media pod so pending jobs can retry with an empty volume.

Set CPU, memory, and ephemeral storage budgets in Kubernetes. Raise them alongside byte limits or concurrency, then measure with your accepted video formats. An `emptyDir` survives a container restart within the same pod, but disappears when that pod is removed. Recovery can restart interrupted work from stored originals; it does not resume a half written output.

## Calls (LiveKit)

LiveKit is the SFU for audio and video calls. Server config lives in LiveKit's own config file; only the credentials and URLs come from the env.

| Variable | Default | Purpose |
|---|---|---|
| `LIVEKIT_WS_URL` | `ws://localhost:7880` | WebSocket URL the **browser** uses to reach LiveKit signaling. |
| `LIVEKIT_HOST` | `http://localhost:7880` | HTTP URL the **backend** uses for LiveKit admin REST API (server to server). |
| `LIVEKIT_API_KEY` | `devkey` | Shared API key. Rotate together with the secret. |
| `LIVEKIT_API_SECRET` | none | Shared secret, yours to generate: `openssl rand -hex 32`. At least 32 characters, and never one published in the repository. Calls stay disabled until it is set on both the backend and the LiveKit server. |
| `LIVEKIT_VALKEY_DATABASE` | `1` | Valkey logical DB used by LiveKit for its room registry. Kept separate from the app's DB (`VALKEY_DATABASE`) to avoid eviction or pub/sub cross impact. |

## TURN relay

Optional. By default media flows directly to LiveKit and NAT traversal uses LiveKit's embedded TURN; nothing to configure. Set these only when all media must relay through an external TURN gateway.

| Variable | Default | Purpose |
|---|---|---|
| `TURN_SERVER_URLS` | empty | Comma separated TURN URIs advertised to clients. Empty means direct media mode. |
| `TURN_SHARED_SECRET` | empty | Shared secret for ephemeral TURN credentials (TURN REST spec). Must match the relay. Required when `TURN_SERVER_URLS` is set. |
| `TURN_CREDENTIAL_TTL_SECONDS` | `28800` | Lifetime of minted TURN credentials. Must exceed the longest expected call; ICE servers cannot be rotated mid connection. |

## Cache controls

| Variable | Default | Purpose |
|---|---|---|
| `CACHE_DISABLED_NAMESPACES` | empty | Comma separated list of Valkey cache namespaces to bypass at runtime. Accepts either a metrics namespace (first segment of the key) or a prefix of several segments. Known namespaces: `chat`, `chat:channel`, `perm`, `agent`, `user`, `provider`. Use only when an operational issue forces a single namespace off without taking the rest down. |

## Audit log

| Variable | Default | Purpose |
|---|---|---|
| `TRUSTED_PROXY_HOPS` | `0` | Number of reverse proxies in front of the backend, as a hop count rather than an address list. With `N` above zero, the audit middleware takes the entry `N` from the right of `X-Forwarded-For` as the client IP captured into `audit_events.ip_address`, matching how nginx, Caddy, ALB, and Cloudflare append the immediate caller. At `0` the raw socket peer is used and `X-Forwarded-For` is ignored. That is correct for direct connect deployments and the safe default behind an unknown load balancer. Rate limits per IP also depend on it. At `0` a private or loopback peer skips the per IP bucket, so a misconfigured proxy cannot lock out every user behind it. Set `1` behind a single proxy, `2` when chained. |
| `AUDIT_EVENTS_FILE_UPLOADED` | `false` | Adds the high volume `file.uploaded` audit row. Each successful upload writes one row. Turn it on once you have measured storage volume and compliance asks for upload attribution. Accepts `1`, `true`, `yes` (case insensitive). |

## Prometheus metrics

Granian forks `WORKERS` children. Without multiprocess mode, each child owns a private metrics registry and a `/metrics` scrape returns one child's slice only. The bootstrap helper in `uniffy.infrastructure.observability.bootstrap` manages a per component subdir under `PROMETHEUS_MULTIPROC_BASE_DIR` so backend and worker each get their own clean directory on startup.

| Variable | Default | Purpose |
|---|---|---|
| `PROMETHEUS_MULTIPROC_BASE_DIR` | `/tmp/uniffy_prom_metrics` | Base directory for the per component subdirs. Override only when the container needs a writable path elsewhere. |
| `PROMETHEUS_MULTIPROC_DIR` | unset | Explicit override; bypasses the per component subdir. |

### Account erasure

The core worker reports on [account erasure](/docs/deployment/admins-and-operators/#when-an-erasure-does-not-finish) on `CORE_WORKER_METRICS_PORT`. No label names an account.

| Metric | Type | Meaning |
|---|---|---|
| `uniffy_account_erasures_overdue` | gauge | Accounts past their date that the last run left unfinished. Accounts under a legal hold do not count. |
| `uniffy_account_erasure_oldest_overdue_age_seconds` | gauge | Time since the date of the longest overdue account. `0` when none is overdue. |
| `uniffy_account_erasure_step_failures_total{step}` | counter | Steps that failed and wait for the next run. Waiting for billing to end is not a failure. |

Both gauges change at the end of each hourly run. One failed run is no reason to wake anyone, because the next one retries. An account that stays overdue for hours needs a look. This is the alert we suggest.

```yaml
groups:
  - name: uniffy-account-erasure
    rules:
      - alert: UniffyAccountErasureStuck
        expr: max(uniffy_account_erasure_oldest_overdue_age_seconds) > 6 * 3600
        annotations:
          summary: An account erasure has been overdue for more than six hours
```

The gauges say nothing while the core worker is down, so alert on that separately.

## Email and SMTP (optional, system default)

Optional. Used when an organization has no SMTP override of its own, or for mail sent outside any organization, such as a password reset. Platform admins can also set the system default from the platform pages, and org admins set their organization's SMTP from the admin pages. SMTP passwords for an organization are stored encrypted via `OrgCipher` (envelope encryption, one DEK per organization).

All providers are reached through SMTP. For Resend, use the SMTP relay (`smtp.resend.com:587`, username `resend`, password is your Resend API key).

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
