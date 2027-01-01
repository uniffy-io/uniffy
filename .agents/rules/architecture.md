---
paths:
  - "**/*"
---

# Architecture

Uniffy uses **domain-driven vertical slices**. Each feature is self-contained:

- **Backend**: `src/uniffy/domains/{feature}/` or
  `src/uniffy/domains/{context}/{subdomain}/`, decomposed by owned use case rather than a required
  flat set of layer files
- **Frontend**: `src/ui/src/features/{feature}/` with api, store, components, pages, hooks
- **Proto**: `src/proto/schema/{service}/v1/{service}.proto` defines the API contract

**API layer**: ConnectRPC (Protocol Buffers + Connect). All API communication goes through generated clients rather than REST. Proto definitions are the source of truth. Generated code is imported as `from uniffy_proto.` (Python) and `@uniffy/proto/` (TypeScript).

**Multi-tenancy**: All content is scoped to `organization_id`. Users are global; memberships are org-scoped.
A notification stream serves only its request organization: `publish_notification` stamps
`organization_id` on every `notifications:{user_id}` payload, and `NotificationOrganizationFilter`
drops another organization's payloads except the two allowlists in
`domains/notifications/scope.py`: `_ORGANIZATION_CHANNEL_TYPES`, whose events ride channels named
after one organization, and `_ACCOUNT_TYPES`, whose events concern the account in every organization.

**Permission system**: Every content row carries an `access_mode` + optional `baseline_role`, resolved by `PermissionChecker.effective_role`. Personal content is private until shared - org/domain admins get no content bypass. Full model, enforcement points, caching, search/tag filtering, chat's separate model, and the hard rules live in **`.agents/rules/permissions.md`** (the single source of truth - do not duplicate it here).

**Background jobs:** The domain that owns the state and invariants also owns its typed contracts and
handlers under its `jobs/contracts.py` and `jobs/jobs.py`. Large job surfaces may keep additional
focused, one-word collaborators beside those canonical files.
`core/jobs/` is the generic type and dispatch boundary, while `workers/` only composes owner-defined
jobs into the validated core, egress and media ARQ fleets and manages their process lifecycle.

---

## Backend Ownership Map

Parent contexts group cohesive child domains without erasing their ownership.

`users` owns global accounts, self-profile preferences, avatars, and platform-role facts. Tenant
profiles, groups, identity synchronization, people-picker collaborator ranking, and USER/TEAM search projection belong to `directory`.
`scheduling/calendar` and `scheduling/rooms` remain separate child domains; only pure interval
algebra belongs to their parent. Tenant audit behavior remains distinct from the operator-facing
`platform/audit` surface.

## Backend Dependency Direction

- `core` is the shared application kernel and never imports `domains`.
- `infrastructure` owns generic technical construction, configuration, and lifecycle and never
  imports `domains`. It may implement stable core contracts.
- `transport` owns generic HTTP/ConnectRPC delivery mechanics. Core, domains, and infrastructure do
  not import it, and transport does not import product domains.
- Domains consume core and narrow owner-defined boundaries from other domains. Another domain's
  handlers, services, converters, caches, queries, and general operations are private.
- `cli/`, `oneshot/`, `factory.py`, worker lifecycle/registry modules, and explicit scripts are
  composition roots. They select adapters, install genuine extension points, and inject
  dependencies; reusable layers never import process roots, and package imports do not perform
  registration as a side effect.
- `python -m uniffy` starts every process. `cli/` holds one click command per process or operator
  task, and `oneshot/` holds what the tasks that end by themselves do. `migrate` alone changes the
  schema, the search index settings and the bucket; serving processes only check the schema. The one
  exception is the core worker, which adds the monthly partitions of the audit log.
- Search and object storage are replaceable capabilities with core-owned ports and
  infrastructure-owned adapters. PostgreSQL/SQLAlchemy, Valkey, and Prometheus are selected platform
  dependencies and do not receive speculative abstraction layers.

An externally callable mutation owns its authoritative transaction. Domain rows and required audit
facts commit together through focused `stage_*` collaborators; search, cache, realtime, mail, and
queue effects run after commit or through an owner-defined durable recovery path. Detailed backend
rules and executable boundaries live in `backend.md` and root `pyproject.toml`.

---

## Project Structure

Never hand-edit `src/proto/gen/`. `./manage.py proto` regenerates it.

**Workspace architecture**: Generated protobuf code lives in `src/proto/gen/` as shared packages consumed by all projects. Python uses `uniffy-proto` via uv workspace. TypeScript uses `@uniffy/proto` via pnpm workspace. Go uses a Go module with `replace` directives for local dev.

---

## Universal Resource Names (URNs)

Uniffy uses URNs to uniquely identify all content. This enables universal `@` mentions.

**Format:** `urn:uniffy:content:{TYPE}:{uuid}`

**Supported types:** the `ContentType` enum in `src/uniffy/core/types.py` (backend) and `UrnType` in `src/ui/src/shared/utils/urnTypes.ts` (frontend) are the source of truth. Do not copy the list into docs; it grows with every content type.

**Requirements:**
- All content models carry a `urn` property
- All content is indexed in search so `@` mention lookup works everywhere
- `BaseContentOperations` centralizes URN generation, permission gates, and search-projection hooks;
  mutation composition supplies the search writer explicitly, while read paths stay writer-independent

## Markdown Content Standard

All user-editable text content supports Markdown with URN mentions - this keeps the `@` mention experience consistent across the app.

**Mention Format:**
```markdown
Check out [[[My Note|urn:uniffy:content:NOTE:uuid]]] for details.
Contact [[[John Doe|urn:uniffy:content:USER:uuid]]] for questions.
```

---

## Search Integration Checklist

When adding a new content type (e.g., `TASK`), update these files:

**Proto** (run `./manage.py proto` after):
| File | Update |
|------|--------|
| `src/proto/schema/search/v1/search.proto` | Add `SEARCH_RESULT_TYPE_{TYPE}` |
| `src/proto/schema/common/v1/common.proto` | Add `CONTENT_TYPE_{TYPE}` |

**Backend:**
| File | Update |
|------|--------|
| `src/uniffy/core/types.py` | Add to `ContentType` enum |
| `src/uniffy/core/converters/common_proto.py` | Add to `CONTENT_TYPE_TO_PROTO` and `CONTENT_TYPE_FROM_PROTO` |
| `src/uniffy/domains/search/converters.py` | Add to `ENTITY_TYPE_TO_PROTO` |
| `src/uniffy/domains/permissions/converters.py` | Add to `DOMAIN_CONTENT_TYPE_TO_PROTO` |

**Frontend:**
| File | Update |
|------|--------|
| `src/ui/src/shared/utils/urnTypes.ts` | Add to `UrnType` const |
| `src/ui/src/config/theme/urnColors.ts` | Add hex color, theme, and a `BRAND_RAMP_ORDER` slot |
| `src/ui/src/config/theme/contentTypes.ts` | Add to `CONTENT_TYPE_CONFIG` |
| `src/ui/src/features/search/utils/queryParser.ts` | Add to `TYPE_KEYWORD_MAP` and `FILTER_PREFIXES` |
| `src/ui/src/shared/utils/searchResultTypes.ts` | Add to `SEARCH_RESULT_TYPE_TO_URN_TYPE` |
