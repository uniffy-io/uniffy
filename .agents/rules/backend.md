---
paths:
  - "src/uniffy/**/*.py"
  - "src/proto/schema/**/*.proto"
  - "src/proto/gen/python/**/*.py"
---

# Backend Patterns

Rules and load-bearing conventions for the Python backend. Domain-specific invariants live in their own rule files (`permissions.md`, `files-domain.md`, `chat-domain.md`, `calls-domain.md`, `notes-realtime.md`, `agents.md`) - this file does not duplicate them.

## Vertical slices

Each bounded context is self-contained at `src/uniffy/domains/{feature}/` or, when several cohesive
subdomains share a parent context, `src/uniffy/domains/{context}/{subdomain}/`:

```
domains/{owner}/
├── {usecase}/        # Cohesive operations, queries, projections, or RPC handlers
├── jobs/
│   ├── contracts.py  # Typed producer-facing job contract
│   └── jobs.py       # Canonical owner-defined handlers
├── operations.py     # Optional meaningful public content/use-case façade
├── service.py        # Optional service composition boundary
└── __init__.py       # Lightweight; no registration side effects
```

The shape is illustrative, not a required layer checklist. Small owners stay small; larger owners
split by aggregate or use case. Keep an `operations.py`, `handlers.py`, or `service.py` façade only
when it preserves a real public contract or composes behavior. Do not add a forwarding wrapper merely
to retain an internal import path.

Adding a new domain:

1. Define proto in `src/proto/schema/{service}/v1/{service}.proto`, run `./manage.py proto`
2. Model in `core/models/{feature}/` if needed, plus Alembic migration
3. Domain module in `domains/{feature}/`
4. Register in `factory.py::_create_api_dispatcher`: `add_rpc("/feature.v1.FeatureService", FeatureServiceASGIApplication, FeatureServiceImpl(...))`; a service with server-streaming methods uses `add_streaming_rpc` with its descriptor so only those methods get the stream plumbing
5. New searchable content type: complete the Search Integration Checklist in `architecture.md`

## Dependency boundaries

- `core` is the shared application kernel and never imports `domains`. `infrastructure` owns generic
  technical adapters and never imports `domains`; domain-specific adapters stay with their owner.
  Core and domains also never import concrete search or storage adapters, or observability lifecycle
  modules; web, worker, and explicit script roots select those implementations. PostgreSQL/SQLAlchemy,
  Valkey, and owner-local Prometheus instrumentation are selected platform dependencies, so application
  owners may consume their public capabilities without speculative wrapper layers. Import Linter
  enforces the live package-graph rules from `pyproject.toml` with no exceptions. Additional
  dependency rules land only when they describe a universal ownership boundary.
- Transport is a generic delivery layer: core, domains, and infrastructure never import it, and it
  never imports product domains. `cli/`, `oneshot/`, `factory.py`, `main.py` and `workers/` are
  process roots; reusable core, domain, infrastructure, and transport modules never import them.
- Domain-to-domain imports target a narrow owner-defined capability boundary named for what it
  provides, not a filename allowlist. Current examples include `directory.projection`,
  `scheduling.rooms.events`, and `chat.access`. Another domain's handlers, services, converters,
  caches, queries, and general operations are implementation details.
- Web and worker entry points perform explicit composition. Importing a package solely to trigger
  registration is not a supported integration mechanism.
- Parent namespaces group cohesive bounded contexts without flattening their subdomains. Package
  count is not an architecture quality metric.

## Core patterns

- **Async everywhere.** Database I/O goes through `AsyncSession`; the rest of the stack composes around it.
- **`BaseContentOperations`** (`core/content/base_operations.py`): extending it centralizes content
  permission gates and search-projection hooks. Mutation composition supplies a `SearchIndexer`
  explicitly when it writes a projection; read-only construction must not resolve a writer.
- **Permission checks live inside domain operations.** The full model is in `.agents/rules/permissions.md` - the single source of truth; do not re-explain it.
- **Multi-tenancy:** all content scoped to `organization_id`; users are global, memberships org-scoped. Verifying org access is part of every domain operation's contract.
- **Raise domain errors (`core/errors.py`), never leak exception text to clients.** `transport/rpc.py::DOMAIN_ERROR_CODES` maps every `UNIFFYError` subclass to its Connect code for ALL unary RPCs, so a handler without local mapping still returns the right code. Handlers may map locally for precision, but an `except Exception` block must respond with the literal `"Internal server error"` - `str(e)` in a client-facing message is a leak (the `logger.exception` line keeps the details server-side).
- **A refusal clients must act on carries a typed reason.** `transport/rpc.py::DOMAIN_ERROR_REASONS` attaches a `google.rpc.ErrorInfo` detail (domain `uniffy`) to the mapped error, including one a handler mapped itself while keeping its code. A domain-owned error declares its reason with the `UNIFFYError.error_reason` class attribute instead, because transport may not import domains. A gate that refuses because the caller has no active membership in the targeted organization raises `MembershipRequiredError` (reason `membership_required`), never a plain `PermissionDeniedError`; clients refresh once on it and learn from the refresh whether the grant is gone.
- **Imports at the top.** The one exception is the circular-import case in agent tool executors.
- **Dangerous APIs are lint failures.** Backend code rejects executable code, unsafe
  pickle/marshal/YAML/XML deserialization, weak cryptography, insecure TLS/SSH/network behavior,
  direct `subprocess`, shell execution, logging socket configuration, and unsafe template APIs.
  Backend lint repeats every selected Bandit rule and banned-API check with Ruff's source-level
  suppressions disabled, so inline and file-level `noqa` directives cannot waive these boundaries.
  When an external process is unavoidable, use `asyncio.create_subprocess_exec` with a fixed
  executable and separate arguments; never construct a shell command.
- **A URL a person typed is fetched only through `infrastructure/outbound.fetch_public`, on a worker, never
  in the API process.** It refuses private, loopback, link-local and metadata addresses (operators
  open ranges with `UNIFFY_OUTBOUND_ALLOWED_PRIVATE_NETWORKS`), pins the connection to the address it
  checked, re-checks every redirect, caps the body and never puts the URL in an error. Hosts an
  admin configures (an integration `base_url`, SMTP) are trusted configuration and stay outside it.
- **Fixed provider APIs (Google Calendar, Microsoft Graph, their OAuth endpoints) go through
  `infrastructure/outbound.ApiClient`.** It is bound to one https host, follows a paging link only on that
  host, caps bodies, parses `Retry-After`, returns HTTP statuses for the caller to classify and
  never puts a token in an error. Every provider HTTP call runs on the egress fleet, including
  sign-in exchange and account lookup. The API waits for a bounded sign-in job with sealed inputs.
  Disconnect commits locally before queueing best-effort channel stop and token revoke; cleanup
  skips accounts whose generation changed after disconnect. The cleanup job retries a provider that
  is unreachable, throttling or failing over about ten hours (`CLEANUP_RETRY_DELAYS_SECONDS`), checks
  the generation again on every attempt, and leaves a grant that another live connection still runs
  on. Its sealed payload must stay readable after the organization is purged, so work that can outlive
  one is sealed with the deployment key.
- **Content we ship is a file, not a literal.** Prompts, templates, catalogs and the like go in `src/uniffy/data/` (see "Shipped content"), never in a triple-quoted string or a hand-written python catalog.
- **File size:** target 300-400 lines, soft cap 500; split into sub-modules past that.
- **Type hints** on all functions; docstring discipline per `comment-discipline.md`.
- **Internal and domain vocabularies use enums or typed constants colocated with their owner.** States, actions, event kinds, selectors, and job or queue names must not be passed or compared as raw strings.
- **Raw string comparisons are boundary-only:** external protocol values, parser tokens, MIME/schema metadata, and CLI or environment inputs. Mark an intentional comparison with a narrow `# noqa: PLR2004` and a short reason; never suppress the whole file.

## Read and mutation collaborators

A `Reader` is an explicit read-side façade, not a required layer for every aggregate. Introduce
`{Aggregate}Reader` when one public operations class would otherwise mix database/permission reads
with mutations that need search writing, object-storage cleanup, call lifecycle, queues, or other
external effects. Small domains and focused query modules stay as they are when the split adds no
meaningful contract.

- A reader exposes only observation: get/list/search-candidate hydration, permission resolution, and
  pure presentation or projection metadata derivation. It never changes authoritative rows, commits
  or rolls back, writes search/storage projections, publishes realtime events, enqueues work, or calls
  a mutation lifecycle. Read-through population of a non-authoritative cache is allowed; its matching
  invalidation remains owned by mutations.
- Construct the reader with only capabilities its reads intrinsically use. Ordinary PostgreSQL content
  readers take `AsyncSession`; they do not require `SearchIndexer` or mutation-only storage/lifecycle
  dependencies. A genuine asset read may receive a read capability such as `ObjectStorage`, but that
  does not justify adding mutation methods to the reader.
- Mutation façades may inherit or compose the reader to reuse access gates and query helpers. Their
  constructor or use-case method declares every required mutation capability as a non-optional typed
  argument. Do not use `None` defaults plus a guarded property that raises after the transaction has
  started.
- Split a projection collaborator separately when post-commit search/realtime repair needs a writer
  but not the full storage-backed mutation façade. Callers use the narrowest valid collaborator:
  reader for reads, projection operations for projection work, mutation operations for writes.
- Use `reader.py` only for a meaningful aggregate read façade. Focused owner-internal query modules may
  remain beside their use case. Naming a class `Reader` does not make it a public cross-domain API;
  the narrow owner-defined boundary rule still applies.
- Tests construct readers with their minimal read dependencies and exercise mutations through their
  real required signatures. Backend `ty` lint enforces missing arguments dynamically; never add a
  call-site allowlist or suppression to make invalid mutation composition pass.

## Transaction boundaries

- An externally callable mutation owns its authoritative transaction. Domain rows and every required
  audit row commit together; a failure before that commit leaves neither fact behind.
- Reusable helpers that join a caller's transaction use a focused `stage_*` operation. A staging
  operation validates its own invariants, adds or changes its owned rows, and may flush for generated
  identifiers, but it never commits. Do not add generic `commit=False` flags.
- Search, cache invalidation, realtime publication, email, and other external effects run only after
  the authoritative commit. A required durable effect uses an owner-defined typed job contract backed
  by a PostgreSQL recovery fact; an in-memory retry or a queue call alone is not durable. The one
  Valkey-backed exception is accepted realtime edits before their checkpoint (`BUFFERED`, below).
- PostgreSQL authorization facts remain authoritative when a post-commit projection or notification
  fails. Degraded external effects are logged and retried through their owner where a recovery path
  exists; they never cause a second write to weaken or roll back an already committed access fact.
- Transaction correctness is proven with behavior tests for rollback, concurrent mutation, and
  post-commit degradation. Commit-call counts may guide diagnosis but are not an architectural test.

## Account erasure

- Every new `text`, `varchar`, JSON or text array column is classified in
  `core/users/erasure_text.py`: in `TEXT_COLUMNS` when a person's name or address can end up in it, in
  `MACHINE_COLUMNS` when no code path can put one there. Every column that references a user goes in
  `USER_COLUMNS` in `core/users/erasure.py`. Guard tests fail on a column nobody decided about.
- `MENTIONS` is enough for text that quotes people through mentions, because the relabel pass then
  rewrites it. `OWNED` promises that the domain's own eraser finds the name, so choose it only
  together with that code.
- Work that reads or deletes whole tables runs on `open_maintenance_session` and calls
  `allow_long_statements` in each transaction. On a pooled session the driver still ends the
  statement after `UNIFFY_POSTGRES_COMMAND_TIMEOUT_SECONDS`, so the caller bounds the work with its own time budget.

## Integration tests

Integration tests assert behavior: the rows, responses, events and metric counts a flow produces.
They never assert query plans or index names (`EXPLAIN`), wall-clock durations, latency budgets or
throttle timing, and they never depend on how much data the database already holds. Planner
statistics, autovacuum and runner speed flip those results without a bug. Seed the few rows a case
needs. Measure performance with `tests/benchmarks/` and the scale lab (`uniffy.scripts.org_scale`).
A timeout that only stops a hung test is fine.

## JSON serialization

Backend JSON goes through `uniffy.core.json_codec`; never import the stdlib `json` module in active backend code. Ruff enforces this with `TID251` (historical migrations and vendored code remain excluded).

- `dumps_bytes(...)` for Valkey, files, HTTP bodies, and any other byte-capable transport.
- `dumps_str(...)` only where the contract requires text: protobuf string fields/maps, OpenAI tool arguments, ARQ string arguments, and SQLAlchemy's JSON serializer.
- `loads(...)` accepts `str`, `bytes`, `bytearray`, and `memoryview`; catch the codec's `JSONDecodeError` alias when malformed input is expected.
- Preserve a boundary's existing shape with the codec's `default` and `option` parameters. `OPTION_INDENT_2` is the shared pretty-print option; compact output is the default.
- Do not import `orjson` directly outside `core/json_codec.py`. The wrapper is the compatibility boundary and keeps byte-versus-string choices explicit at call sites.

## Migrations

Prefer module-level enum variables over inline definitions inside `sa.Column()` - inline forms drift between migrations:

```python
from sqlalchemy.dialects import postgresql

_access_mode_enum = postgresql.ENUM(
    "OWNER_ONLY",
    "EXPLICIT_MEMBERS",
    "OPEN_TO_ORG",
    name="accessmode",
    create_type=False,
)

def upgrade() -> None:
    op.create_table(
        "my_table",
        sa.Column("access_mode", _access_mode_enum, nullable=True),
    )
```

When a migration introduces a brand new enum type, create it explicitly inside `upgrade()` first (`postgresql.ENUM(..., name="mystatus").create(op.get_bind(), checkfirst=True)`), then reference the module-level `create_type=False` variable in columns.

## Logging (loguru)

Configured in `infrastructure/observability/`; console by default, structured JSON when `UNIFFY_LOG_FORMAT=json`.

- **Every module binds a `component` once, right after the import:**
  ```python
  from loguru import logger

  logger = logger.bind(component="agents.runtime.operations")
  ```
  The name is the dotted module path minus the top-level package. Do not repeat `component=` on each call; an explicit `component=` on one call overrides the bound value.
- **Never stdlib `exc_info=True`** - loguru silently drops it into `extra` and captures NO traceback. Inside `except` blocks:
  ```python
  logger.exception("upload failed")                  # ERROR + traceback
  logger.opt(exception=True).warning("degraded")     # other level + traceback
  ```
  A runtime patcher rescues stray `exc_info=True`, but it is a safety net - write the correct idiom.
  Both formats print the traceback at every level and never print local variables. A console
  formatter is a function, and loguru adds no exception to those, so a new one calls
  `_exception_text` itself.
- **A call with arguments or keyword fields takes a string literal as its message.** Loguru then runs `str.format` on the message, so an f-string or variable holding a request path, an exception or a user value raises on a `{` (a braced URL once turned a 404 into a 500). Runtime text goes in as an argument: `logger.warning("access denied {}", path, user_id=...)`. `lint/capabilities.py` enforces this on `logger`, `log` and `_logger` receivers outside `vendor/`. `AccessLog.info` is exempt: it never formats its message.
- **Every engine comes from `create_database_engine`** (`infrastructure/database/session.py`). It hides
  bound parameters and registers `withhold_values` (`infrastructure/database/errors.py`), because a
  database error quotes the conflicting key, the failing row or the value that did not parse, and that
  text reaches logs, job results and stored failures. The constraint, the SQLSTATE and the statement stay.
- **Per-request lines use `AccessLog`** (`infrastructure/observability/logger.py`). It writes the INFO line in either format without building a loguru record: about 27 µs inside a request against 110 µs through loguru. Output is identical, and it hands the line to loguru whenever a sink was added after `configure_logging` or a `logger.contextualize` block is active. Core and domains cannot import it (import contract), so per-request lines stay in transport.

## Processes and commands

Everything starts through `python -m uniffy`, a click group in `src/uniffy/cli/`. A new process or operator command is a click command there, never a new `argparse` parser, a flag or a second entry module.

- One module per command group, registered in `cli/root.py`. A command that ends by itself keeps its logic in `oneshot/`, so the CLI module only parses, checks and reports.
- A command imports what it runs inside its function. `--help` stays fast that way, and `start` sets up the metrics directory before anything imports `prometheus_client`.
- `migrate` (`oneshot/deployment.py::prepare_deployment`) does everything that must exist before a process serves: extensions, migrations, index settings, bucket, shipped rows, first organization and, last, the deployment key. Each step is safe to repeat and to run from several processes at once. It has no Valkey, so an effect that needs a queue, a cache or pub/sub does not belong there.
- Serving processes never create or alter schema, index settings or bucket. The one exception is the core worker, which adds the monthly audit partitions (`core/audit/partitions.py`). Each process calls `require_schema` (`infrastructure/database/schema.py`) once at start: the backend refuses to start on an old schema, a worker checks again with backoff. They sign in with the normal PostgreSQL login and the limited search key; only `migrate` uses `UNIFFY_POSTGRES_MIGRATION_USER` and the Meilisearch master key.
- A renamed or new command changes the compose files, `manage.py`, the Helm chart and the deployment guide with it.

## Environment variables

- **Reads go through `uniffy.core.env`** (`text`, `optional`, `integer`, `number`, `flag`, `items`), never `os.getenv` or `os.environ`. A malformed value then fails with the name of the variable and without its value. Two exceptions: migrations are frozen and read `os.environ` themselves, and so does the metrics bootstrap, which also sets the variable of `prometheus_client`.
- **Every name we own starts with `UNIFFY_`**, followed by its group (`UNIFFY_POSTGRES_*`, `UNIFFY_WORKER_CORE_*`). A duration ends in its unit (`_MS`, `_SECONDS`, `_MINUTES`, `_HOURS`, `_DAYS`), a size in `_BYTES`. A name that a library or another image reads keeps its own spelling (`PGSSLMODE`, `AWS_CA_BUNDLE`, `PROMETHEUS_MULTIPROC_DIR`, `POSTGRES_*` of the postgres image).
- **A new name goes in three places with the same default as the code:** `.env.example`, the configure page (`src/landing/src/content/docs/docs/deployment/configure.md`), and the chart in the `uniffy-io/charts` repo when the chart sets it itself or it is a secret (`files/process-access.yaml`).
- An environment value is the deployment default. A setting that an admin changes at runtime belongs in a settings store, with the variable as its fallback.

## Settings and configuration

Exactly **two generic settings stores**. Do NOT add per-domain settings/policy/config tables (`{domain}_settings` etc.) - they fragment encryption, DEK rotation, audit, and the admin surface; we consolidated them away.

| Store | Table | Ops class | Scope | Cipher |
|---|---|---|---|---|
| Deployment | `deployment_settings` | `DeploymentSettingsOperations` | whole install | `DeploymentCipher` |
| Per-org | `org_settings` | `OrgSettingsOperations` | one tenant | `OrgCipher` |

The generic store implementations live in `core/config/settings/deployment.py` and
`core/config/settings/organization.py`.

Both are `(namespace, key) -> value` KV rows: plaintext JSONB `value`, or `value_encrypted` when `is_secret=true` (CHECK constraint enforces exclusivity).

- **Pick by scope.** Operator config (registration policy, VAPID keys, system mail relay) -> `deployment_settings`. Tenant config (per-org mail, security, MFA, call policy, agent runtime knobs) -> `org_settings`. Per-**user** preferences stay in `settings_profiles`, not the KV stores.
- **One namespace per domain** (`namespace='calls'`, `namespace='mail'`, ...), one JSON blob or key-per-setting within it.
- **Wrap the blob in a frozen dataclass with code-level defaults.** Reference: `domains/calls/policy.py::ResolvedCallPolicy`, `domains/agents/runtime/settings/operations.py::ResolvedRuntimeSettings`. The loader never returns a raw dict; a missing row resolves to defaults.
- **Secrets:** `is_secret=True` encrypts through the tenant/deployment cipher; reads are opt-in via `get_secret(...)`. The `ReEncryptingConsumer` registered per table rotates every `is_secret` row automatically. Never plaintext, never a hand-rolled shared-key Fernet path.
- **Pick the cipher by what it protects.** Secrets in PostgreSQL columns use `OrgCipher` (tenant) or `DeploymentCipher` (install). Binary data at rest in Valkey or in flight through its pub/sub uses `OrgDataCipher` (`core/crypto/org_data_cipher.py`, AES-256-GCM under a key derived from the same per-org DEK, with associated data binding the bytes to their owner). Never call Fernet directly or hand-roll a key for either.
- **Resolution chain:** per-org row -> env default -> coded default -> typed error. Canonical: `core/mail/resolver.py`, `core/config/registration.py`.
- **Audit operator-facing writes** in the same transaction (`write_audit_event`).
- **A real table is still right** for high-cardinality, relational, or hot-path-indexed config (`permissions_org_defaults` is the reference counter-example: materialized policy, not operator config).

## Shipped content (`src/uniffy/data/`)

Content we author and ship with the build - prompts, agent templates, bundled skills, the model catalog. It is neither user data nor operator config: nobody edits it at runtime, and a release is the only thing that changes it. **All of it lives in `src/uniffy/data/{kind}/`, never in a python literal and never in a per-domain folder.** One directory means one place to look, one reader, and one packaging path (`COPY src/uniffy` ships it; it works air-gapped and self-hosters get updates on image upgrade).

| Kind | Path | Consumed by |
|---|---|---|
| Agent templates | `data/catalog/*.md` | `domains/agents/templates.py` |
| Bundled agent skills | `data/skills/*.md` | `domains/agents/skills/bundled.py` |
| Platform prompts | `data/prompts/*.md` | `domains/agents/runtime/workspace.py` |
| Model catalog | `data/models/catalog.json` | `domains/agents/providers/catalog/loader.py` |

`core/data_files.py` is the only reader: `DATA_DIR`, `load_documents(dir) -> list[DataDocument]`, and a deliberately tiny frontmatter parser (scalar `key: value` plus `- item` block lists - enough for this content, so no PyYAML dependency). Markdown-with-frontmatter is the default shape: metadata in the frontmatter, prose in the body, so prompt text stays readable and diffable instead of hiding inside a triple-quoted string.

Two consumption shapes. Pick by whether other rows must reference the content:

- **Read at import into a module constant** - the default. `WORKSPACE_PROMPT`, `AGENT_TEMPLATES`, the model catalog. No table, no migration, no seeding, no lifecycle. Editing the file and restarting is the whole update path.
- **Project into rows** only when other tables key on it (bundled skills: agents store skill ids in `enabled_skills`, usages record `skill_id`). Then the file stays the source of truth and the rows are its projection, which carries four obligations:
  - Sync on **every** run of `migrate` (`oneshot/deployment.py::_seed`) with its own advisory lock, **before** `bootstrap_deployment`. Never inside the "no organizations exist" guard - that block runs once on a virgin DB, so anything seeded there never reaches an existing deployment again. `migrate` reaches no Valkey, so a cache over such rows is dropped when the backend starts (`factory.py::lifespan`).
  - The file declares a **fixed id** (v7 literal, generated once and committed - `generate_id = uuid7`, there is no uuid5 anywhere). Generating ids at install time makes the same content a different entity per deployment and breaks every cross-deployment reference.
  - Upsert by that id so content edits propagate; insert-if-absent silently freezes old text forever.
  - Content removed from the repo is **retired** (a status flag the list/picker paths filter), never deleted - deleting cascades child rows and silently strips the id out of whatever referenced it.

Editing a file that is read at import needs a restart. Editing one that is projected into rows needs `./manage.py db migrate` too.

Do not duplicate shipped content in the frontend. Expose it over an RPC (`ListAgentTemplates` is the reference) - a hand-synced TS mirror drifts the first time someone edits one side.

## Performance-critical domains

`domains/chat/` and `domains/agents/` carry the bulk of user traffic; changes there (and in what they call: `core/auth/`, `core/cache/`, `core/content/`, `core/users/`, `infrastructure/valkey/`) are held to a higher bar:

| Rule | Why |
|---|---|
| Hot non-authoritative reads go through Valkey before PG. | Authorization decisions are the measured exception: use the PostgreSQL scalar/batch permission resolvers and request-local reuse. Other cache helpers live in `domains/{x}/cache.py` / `core/{x}/cache.py`. |
| Mutations invalidate caches in the same commit. | Stale cache beats no cache. |
| Fan-out callers fetch dependencies once and thread them through. | A downstream helper that re-fetches doubles the load. |
| No `LIKE` on text columns for indexed lookups. | e.g. mention counting uses `mentioned_urns @> ARRAY[...]` against a partial GIN index. |
| Pagination caps on every growable list endpoint. | Default page 200, max 500; opaque keyset cursors; no `limit=None` back-doors. Internal full-set callers get a lean ID-only method. |
| LLM / external HTTP / unbounded loops stay off the request thread. | ARQ + Valkey `SET NX` idempotency lock keyed by the natural identifier. |
| Single-query aggregates beat UNION-per-N. | `unnest(...)` joins or batch IN clauses. |
| Batch INSERTs / UPSERTs / DELETEs. | `pg_insert.values([...]).on_conflict_do_nothing().returning(...)`, tuple-IN DELETEs. |
| Optimistic counters on hot rows. | Gate with `WHERE current < new_value` so concurrent writers race deterministically. |
| Per-call deadline on every Valkey call. | The 150ms `ops_call` guard is the contract; on miss, fall through to PG. No retry loops around cache calls. |
| Fix root causes, not symptoms. | Slow query -> missing index or query reshape first; caching covers spikes, not O(N) hot paths. |
| Request-path middleware is raw ASGI, never `BaseHTTPMiddleware` or `@app.middleware("http")`. | Its anyio task group and memory streams measured ~0.6 ms per asset request. Cross-cutting per-request work goes into `transport/edge.py` (one pass for every route) or a Connect interceptor; `/api` reaches the dispatcher through `transport/routing.py::ApiFrontDoor`, not a FastAPI mount. `tests/benchmarks/test_request_stack_benchmark.py` measures the stack. |

Cache adoption + invalidation hooks are part of any change that adds a hot read/write/fan-out path - not follow-up work.

## Valkey cache layer

Five physical clients per process; importing the right tier matters (mismatches cause subtle hangs):

| Tier | Module | Purpose | Resilience |
|---|---|---|---|
| Pubsub | `infrastructure/valkey/pubsub.py` | PUBLISH / SUBSCRIBE / PSUBSCRIBE transport | 5s socket timeout, retries, long-lived connections |
| Ops | `infrastructure/valkey/ops.py` | Fail-fast non-blocking commands | 200ms connect, 100ms read, zero retries, 150ms `ops_call` deadline |
| Binary | `infrastructure/valkey/binary.py` | Raw bytes of the realtime update buffer | 200ms connect, 150ms read, zero retries, `UNIFFY_VALKEY_BINARY_MAX_CONNECTIONS` pool; each new connection verifies the server `run_id` |
| Streams | `infrastructure/valkey/streams.py` | Blocking XREAD for agent-run replay | 30s socket timeout, zero retries |
| Queue | `infrastructure/valkey/queue.py` | ARQ pools | 10s timeout, 5 retries |

Channel subscriptions of all streams in a process share a few connections (`subscribers.py`,
`UNIFFY_VALKEY_PUBSUB_CONNECTIONS`), so connections do not grow with people online:

- Subscribe through `subscribe_channels`, never with a client per stream or a wildcard over users.
- A payload is decoded once and shared by every stream on the channel. A consumer copies before it
  changes one.
- Events can be lost when a connection drops or a stream falls behind. A caller passes
  `notify_subscriptions=True` and reloads its state on every ready, or handles
  `SubscriptionLostError`.
- The server runs the lifespan shutdown only after every response has ended, so nothing there can
  end a stream. `core/streaming/drain.py` does it on `SIGTERM`: it sets the disconnect event of each
  stream in turn over `UNIFFY_BACKEND_DRAIN_SECONDS` and cancels what is left. A streaming service goes
  through `add_streaming_rpc` to get this, and its handler checks `get_disconnect_event()` at least
  once a second.

Conventions:

- Key naming `{namespace}:{scope}:{id}[:subkind]`; first segment is the metrics namespace.
- Application cache, presence, mention, tag, realtime-event, rate-limit, and agent-run semantics stay
  with their core or domain owner; infrastructure exposes transport operations only.
- Application owners use the public `get_ops_client` accessor when they need concrete Valkey commands;
  underscore-prefixed adapter state remains private to infrastructure.
- Tag-based bulk invalidation via `tag:{name}` sets (`cache_invalidate_by_tag`) when the blast radius isn't cheaply enumerable.
- Stampede control via `cache_get_or_set_locked` on the hottest helpers.
- Per-namespace kill-switch: `UNIFFY_CACHE_DISABLED_NAMESPACES` env var (misses still counted).
- Soft-deleted rows are NOT seeded into caches whose read path filters `is_deleted=false`.
- A counter with a window goes through `infrastructure/valkey/rate.py`, never through `INCR` with an
  `EXPIRE` in a second call: a stop in between leaves a count that never ends and blocks a person for
  good. A lock that refuses before it counts reads with `read_window`, which also sets a missing end.
- **The fail-fast contract is load-bearing:** a cache call returns within ~150ms or returns `CACHE_MISS`. Holding a request thread on Valkey beyond that budget is a bug.
- The realtime update buffer is the one Valkey store whose loss loses user data. Its keys carry no
  TTL, its scripts and key layout belong to `core/realtime/`, and a failed call never falls through
  to PostgreSQL: admission and content writes fail retryably instead. `notes-realtime.md` owns it.

## Authentication

JWT access/refresh pattern; users authenticate globally, then select an org context.

- `auth.v1.AuthService` is **authentication only** (Register, Login, RefreshToken, GetCurrentUser, Logout). User / org / group management live on their own services.
- Access token carries `user_id`, `org_id`, `token_version`; refresh token has no org context.
- `User.token_version` revokes: incrementing it invalidates all existing tokens; validated on every refresh.
- Access-token revocation is read from PostgreSQL (`core/auth/revocation.py::token_revocation`), never from Valkey. Ordinary unary RPCs and asset GETs go through `recent_token_revocation`, which reuses a not-revoked answer in process for at most `UNIFFY_AUTH_REVOCATION_CACHE_SECONDS` (default 60, capped at 300, 0 disables); revoked answers and outages are never reused, every `mark_*_revoked` call drops the local entries at once, and `core/streaming/revoke_coordinator.py` drops them in every other process when the matching `publish_token_revoke` / `publish_session_revoke` arrives, so a revoke path calls both after its commit. Public methods, every `auth.v1` method (they mint or change credentials) and every stream open read fresh (`domains/auth/interceptors.py::_needs_fresh_revocation`), as do realtime connect and reauth and calls. Content access is unaffected: `effective_role` still checks membership in PostgreSQL on every request.
- The ConnectRPC interceptor decodes a protected request once and publishes an immutable
  `AuthenticatedPrincipal` through `core/auth/principal.py`; handlers consume that request-scoped identity.
- Key files: `domains/auth/operations.py`, `domains/auth/interceptors.py`, `core/auth/principal.py`,
  `core/auth/tokens.py`, `core/models/login/user.py`.
- `User.cache_key_seed` wraps the key of everything a client stores on a device, so rotating it makes that data
  unreadable. `OrganizationMember.cache_key_seed` is a further part of the key for the rows of that organization.
  `domains/auth/storage_key.py` owns both. `RotateCacheKeySeed` says how far it reaches: with `organization_id`
  only the membership seed goes, which that organization's OWNER or ADMIN and platform admins may ask for; without
  it the account seed goes, which only the person and platform admins may. The role never widens the request. A
  device compares the seeds themselves and uses `cache_key_version` only for rows older than any seed. Only the
  person ever gets a seed back, never the admin. `GetCacheKeySeed` names the seed of every membership, past ones included, since unsynced edits
  wait on the device until access is back. Each rotation is audited and then signalled with
  `publish_storage_key_changed`, which carries no organization, so every stream of that person passes it on. `RevokeOtherSessions` rotates too and returns the seed
  to the kept device instead of signalling. It also leaves the old seed on the kept session's row
  (`replaced_cache_key_seed`), which only `GetCacheKeySeed` of that session hands out. So a device that
  never got the answer can tell its own request from a clear and keeps its data. Any other rotation and the end of that session erase it. A rotation locks the user row before session rows.
- A web push subscription belongs to the login session that registered it (`push_subscriptions.session_id`).
  Delivery reads only sessions that pass `session_is_live()` (`core/auth/sessions.py`), so a signed out,
  revoked or expired browser gets no notification text. An endpoint has one row and moves to the session
  that registers it last.
- The asset-read cookie (GET asset reads for `<img>`/`<video>`/`<audio>`) is owned by `.agents/rules/files-domain.md` - do not add cookie handling elsewhere.

## HTTP routes vs ConnectRPC

Default is ConnectRPC. Plain FastAPI HTTP routes (`domains/{feature}/routes.py`, mounted in `factory.py` under `/api`) exist for GET asset reads that an `<img>`, `<video>` or `<audio>` element loads itself: files, thumbnails, media, avatars. They answer `private, no-store`. Identity comes from `get_current_user_id` (`core/auth/http.py`), which accepts Bearer OR the asset cookie; permission gating stays in the route handler via the domain operations. Media seeking is a native HTTP Range route - do NOT reintroduce a ConnectRPC media stream. Full contract: `.agents/rules/files-domain.md`.

## Attachments (sub-feature of files)

Attachments link a file to content via a generic `(content_type, content_id)` row; RPCs live on `files.v1.FilesService`. `AttachFile` copies the source file into an Attachments folder and writes one `Attachment` row (`file_id` unique - each attachment owns its copy). Folder placement follows the parent's effective access mode (`OPEN_TO_ORG` parent -> shared org attachments folder; otherwise the attacher's personal folder). Attachment copies stay `OWNER_ONLY` with no baseline. Live parent authorization grants read access, so an independent organization baseline cannot bypass a parent denial. Intentional independent file grants remain valid. `DetachFile` deletes the row AND the file copy. Permissions: attach = VIEW on source + edit-equivalent on target (chat delegates to `ChatAccessChecker`); view/list = VIEW on parent; detach = attacher or EDIT on parent. Key files: `core/models/files/attachment.py`, `domains/files/attachments/`.

## Background jobs (ARQ + Valkey)

Job behavior and producer-facing contracts belong to the domain or core subsystem whose state and
invariants they operate on. Every domain owner uses its `jobs/contracts.py` and `jobs/jobs.py`; a
parent-context child such as `scheduling/calendar` keeps the same shape below that child. A large
surface may keep additional focused, one-word collaborators beside those files rather than breaching
the 500-line soft cap. `core/jobs/` owns only the generic contract types and dispatch helpers;
`workers/` is the composition root that validates registrations, builds the core, egress and media fleets,
manages their resources, and renders the executable inventory.

### Creating a job

1. **Put the contract and handler beside their owner.** The contract exports `JobRef` constants and
   imports neither handlers nor `workers/*`. Add every enqueueable ref to the owner's `*_JOB_REFS`
   tuple and every scheduled ref to its `*_SCHEDULED_JOB_REFS` tuple so registry drift validation can
   prove that both catalogs and their bindings agree. Export both tuples even when one is empty.
   Core-owned subsystems follow the same owner-local split; never create a domain handler under
   `workers/`.
2. **Classify the ref explicitly.** Give it a stable ARQ `name`, a `JobWorkload`, its matching
   `QueueName`, and a `JobReliability`. `CONTROL` and `DELIVERY` run on `CORE`; `MEDIA` runs on `MEDIA`; `AGENT` and
   `INTEGRATION` run on `EGRESS`. Scheduled refs use the `cron:` name prefix and a `_SCHEDULE`
   constant; changing an existing name or queue is a compatibility migration, not a refactor.
3. **Make durability concrete.** A `DURABLE` ref declares `JobRecovery` with the exact PostgreSQL
   pending/outbox fact and the automatic sweep or schedule that retries it. Commit that fact before
   enqueueing. A `BUFFERED` ref declares `JobRecovery(store=RecoveryStore.VALKEY)` naming the Valkey
   fact and the sweep that rediscovers it; losing that Valkey data loses the work with it. Only the
   realtime buffer jobs (checkpoint, dispatcher and maintenance in `core/realtime/job_contracts.py`)
   use it, and only for accepted edits before their checkpoint; projection and its effects stay
   `DURABLE`. `JobRef` validation refuses a `DURABLE` ref without a PostgreSQL fact and a `BUFFERED`
   ref without a Valkey fact. Never relabel buffered work as durable or add per-item PostgreSQL rows
   to satisfy the label. Use `BEST_EFFORT` only when losing the job cannot leave authoritative state
   incomplete or incorrect.
4. **Keep the handler domain-shaped.** Handlers are async, accept ARQ `ctx` first, and receive only
   primitive values or JSON strings. The queue codec (`core/jobs/codec.py`) encodes every payload
   as JSON and refuses at enqueue any argument that is not a string, number, boolean, None, list or
   string-keyed dict; ids travel as `str`. Workers parse JSON only, so a queue entry can name a
   registered handler but never carry code. Reload authoritative rows inside the job, carry
   `organization_id` for tenant work unless a single canonical payload row supplies it, enforce the
   actor identity when work runs on a user's behalf, never invent an admin/content bypass, and make
   repeated execution safe. Use `raise Retry(defer=ctx["job_try"] * 10)` only when replaying the same
   fact is safe.
5. **Dispatch through the typed boundary.** Business producers call
   `core.jobs.enqueue_job(ref, *payload)`; use `enqueue_job_reconnecting` only when an unavailable
   queue is deliberately non-fatal and the caller handles its `JobEnqueueResult.outcome`.
   Worker-internal batch fan-out may reuse its existing queue connection, but still takes the name
   from a `JobRef`, never a string literal. Every fleet opens a pool for each queue at startup, so a
   handler may enqueue for another fleet. The owning operation decides whether enqueue failure is
   returned, recovered from PostgreSQL, or safely dropped.
6. **Bind once in `workers/registry.py`.** Import the ref and handler, then add `_bind(...)` to the
   matching `*_JOB_REGISTRATIONS` tuple or `_bind_schedule(...)` to the matching
   `*_SCHEDULED_REGISTRATIONS` tuple. Do not add domain jobs directly to `WorkerSettings.functions` or
   `cron_jobs`; fleet settings consume the validated registry output. If the handler needs a process
   resource its fleet does not already own, add it to the typed resource profile and lifecycle hooks
   instead of initializing an undeclared global inside the handler. A schedule that fires every
   second passes `quiet=True`, which logs its successful runs at DEBUG; retries, aborts and failures
   keep their level.
7. **Never lose the cause of a failure.** A job has no caller to tell. Let an unexpected exception
   leave the handler: ARQ logs it with its traceback and counts the job as `failed`. A handler that
   must settle its own state returns `{"status": "error" | "failed", "error" | "reason": ...}`, which
   `workers/reports.py` turns into a WARNING and the `reported_failure` metric status; `skipped` with
   a `reason` shows in the finish line. In job code a broad `except` logs, uses or re-raises the
   exception (`lint/capabilities.py` enforces it); log only `type(exc).__name__` where the text can
   hold a credential, a prompt or a personal value. `core/jobs/dispatch.py` logs every refused
   enqueue with its cause.
8. **Test behavior at the owner.** Cover the real effect, idempotent replay, retry/recovery path,
   tenant scope, and the typed ref passed through the dispatch boundary. Keep only registry,
   lifecycle, resource-topology, and queue mechanics under `tests/unit/workers/`; never snapshot job
   names, cron strings, tuple lengths, or settings attributes. Render `uniffy.workers.inventory` from
   the active backend or worker environment to inspect the live name/owner/workload/reliability/queue/
   schedule/retry picture.

Use `core.jobs.locks` only for ordinary token-owned `SET NX` leases with identical semantics. Domain
claim/version algorithms stay with their owner; idempotency does not imply that every job needs a
Valkey lock.

File processing routes through `domains/files/jobs/mime.py::get_jobs_for_mime_type`; queue failure
leaves PostgreSQL state recoverable by the bounded file-processing sweep. Thumbnail, extraction, and
transcode handlers each own a separate persisted status, and the producer plus recovery sweep use one
versioned `file-processing:` job id so queued work deduplicates across both paths. Thumbnail and
extraction flows are `PENDING -> PROCESSING -> COMPLETED | FAILED (after 3 retries) | SKIPPED`.

## Project task sync

A client keeps a whole project and asks `SyncProjectTasks` for what changed (`domains/projects/tasks/sync.py`).
`ListTasks` serves bounded pages for pickers, search and subtasks.

- `projects_tasks.change_xid` holds the transaction that last changed what a client shows for the
  task. Triggers set it, so no write path can miss it. Application code never writes it and never
  orders changes by `updated_at`, which skips a transaction that commits late.
- A value a client shows on the task but another table owns needs a trigger that marks the task, as
  tag assignments and tag names have. Logged time lands in a task column and needs none.
- Such a trigger locks task rows. Lock the row that owns the value first (`TagOperations._lock_tags`),
  then the tasks.
- Permanent deletes leave a `projects_task_removals` row by trigger. It must outlive every cursor, so
  `REMOVAL_RETENTION` stays longer than `CURSOR_LIFETIME`.
- Every page passes the project view gate before the cursor is read. A cursor is a position, never a
  grant; one that cannot continue gets `reset` and no data.
- A write that changes tasks calls `tasks_changed` (`domains/projects/changes.py`) after its commit.
  An operation that commits more than once, or for many tasks, runs inside `one_change_event`, so
  clients hear once per project. The event is a hint: a lost one delays a client, never misleads it.

## Recurring events

A series is one row with a rule, plus a `RecurrenceException` per day that was cancelled or edited.

- `expand_recurrence` returns every day, the first one included, and leaves the exceptions out. No reader
  adds the row of the series on its own. Days are dates on the clock of the event, never in UTC.
- The row keeps its first day when that day is gone. People see the series from its first day that still
  takes place: load with `load_seen_series` or `as_seen` before you answer, notify, mail or index.
- The times and the rule of an `all_events` edit count from that seen day. `SeriesChange` turns them back
  and moves the exceptions along. Another rule starts the row on the first day that was not deleted, or
  it could name days before the ones people see. `moved_days` in `calendar/series.py` is the only place that decides
  where a day goes. Do not write `original_date` anywhere else, apart from imports and provider sync.
- `PreviewRecurrence` answers what a rule would do before it is saved: the event that stays and the
  edited days that go. It runs the plan of `SeriesChange`, so a client asks about what really happens.
  It names no edited day that is blocked for the person who asks.
- An edited day is for whoever sees its series, and for whoever has a grant or an invitation on the day
  itself. A block on either one hides it. Owner, policy and visibility are those of the series. One
  rule, five readers: `_granted_role` (`events/content.py`, one person), `calendar/access.py` (many
  events), `filter_resource_audience` (many people), `authorize_many` (live text) and
  `event_access_filter` (lists). `test_calendar_series_access.py` asks all of them, so add a case there
  first. The search document of an edited day names the audience of its series in the container fields.
- "This and following" makes a second series. What hangs on the first one by its id, such as guests, tags,
  grants and blocks, has to be copied to it (`recurrence/parts.py`, `ContentContinuation`).
- A series that stops repeating goes on as its first day. When somebody edited that day, the event takes
  the guests, the grants, the blocks and the room of it, and whoever stops the series needs the right to
  edit that day (`stage_goes_on_as`).
- `check_rule` refuses a rule from a client or an agent that no calendar can show. Files and feeds do not
  pass it, so code that reads a rule has to cope with any interval: bound a window with `reach_of`.
- An exception whose own row is deleted is a cancelled day. Read the row before you trust `override_event_id`.

## Shared systems (pointers)

- **Bookmarks** (`domains/bookmarks/`, `bookmarks` table, unique `(user_id, organization_id, urn)`): no `is_pinned` / `is_starred` / `is_favorite` fields on content models.
- **Keyboard shortcuts**: backend is the source of truth - `domains/settings/defaults.py::DEFAULT_KEYBOARD_SHORTCUTS`.
- **Search indexing**: through `BaseContentOperations._index_for_search`; mention live-state contract in `.agents/rules/mentions.md`.
