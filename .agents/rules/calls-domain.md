---
paths:
  - "src/uniffy/domains/calls/**/*.py"
  - "src/uniffy/core/models/calls/**/*.py"
  - "src/uniffy/domains/calls/jobs/**/*.py"
  - "src/proto/schema/calls/**/*.proto"
  - "src/ui/src/features/calls/**/*.ts"
  - "src/ui/src/features/calls/**/*.tsx"
---

# Calls Domain: Voice/Video in Chat Channels

Real-time audio/video sessions attached to a chat channel, powered by a self-hosted LiveKit SFU. A
call belongs to its channel. History records have a CALL URN for direct links and pasted references, with no independent sharing or `access_mode`. Current channel access gates history and reference previews. Calls stay excluded from search discovery.

## Access rides chat membership

Calls authorize through `ChatAccessChecker` (`domains/chat/access.py`), never the content permission
system. PUBLIC channels are open to the org; other channel types require membership. A user can be an
active participant WITHOUT a `ChatChannelMember` row (an org member joining a PUBLIC channel, or an
admin moderating), so the `CallParticipant` rows - not channel-member rows - are the truth for "who is
in the call." Any recipient/visibility set that keys off channel members must also union active
participants, or those users go blind to their own call.

Call mode is fixed at creation. Prejoin selects regular call or town hall; active-call surfaces only
display it. SetCallMode rejects changes, while speaker grants remain mutable within town halls.

## Media transport

Signaling rides a WebSocket to LiveKit (`ws_url`: an edge path the client resolves against
`window.location`, or an absolute `ws(s)://` override for split-origin). Media and TURN go over UDP.
In direct-media deployments (compose) they are negotiated by LiveKit and the join-shaped responses
carry no ICE config. In relayed deployments join-shaped responses also carry `ice_servers` (per-user
ephemeral credentials minted in `domains/calls/turn.py`) plus `ice_transport_policy = RELAY`. There
are two relays, and only one may be set. `UNIFFY_LIVEKIT_TURN_URLS` names the TURN server inside LiveKit,
which is the default of the Helm chart. LiveKit itself can give clients only its IP address for UDP,
so the backend sends the DNS name. Its login format is LiveKit's own and no public API
(`base62("{api_key}|{id}|{expiry}")`, `base62(sha256("{api_secret}|{id}|{expiry}"))`), so test a real
call when LiveKit is upgraded. `UNIFFY_TURN_URLS` names an external TURN server (TURN REST spec:
`username = "{expiry}:{user_id}"`, `credential = base64(HMAC-SHA1(shared_secret, username))`).
Test media changes in Chromium, not only with the LiveKit CLI: browsers drop candidates below port
1024 on private addresses and all media from an address they know as a STUN server. Credentials cannot rotate
mid-connection, so the TTL (default 8h) must outlive the longest call; every reconnect issues a
fresh JoinCall and therefore fresh credentials - `RefreshCallToken` stays token-only. Join-shaped
RPCs return `ws_url` + a single-room-scoped `livekit_token` (short-lived user token; admin actions
mint a separate tiny-TTL room-scoped token with no admin grants). The org id prefixes the room name
as a cross-org isolation defense inside the shared SFU.

## Durability model (load-bearing)

Postgres is the source of truth. LiveKit webhooks are hints - at-least-once and out of order. The
reconciler cron (`domains/calls/jobs/jobs.py`) is the guarantee that DB state converges to SFU truth. So:
every webhook handler re-reads DB state and is idempotent; terminal lifecycle writes are compare-and-set
guarded (the domain session runs `expire_on_commit=False`, so an in-memory `ended_at`/`left_at` check is
stale across concurrent handlers); tab-close sends a keepalive leave beacon with the `participant_left`
webhook as the fallback. Never treat a single webhook or stream event as authoritative on its own.

Admission locks the user within the organization before locking the call, and holds both through
the participant commit. The user lock protects one-call-at-a-time across different channels; the call
lock protects participant/device caps and termination. A rollback releases both locks, so retry paths
must reacquire the admission gate. Departure updates compare the connected `session_jti` as well as
`left_at`, so an event read before a concurrent rejoin cannot close the replacement connection.

Lifecycle regression tests live in `tests/integration/access/test_call*.py`. Contention tests use
independent PostgreSQL sessions and observe lock blockers before releasing a held lock. Test committed
rows, audit entries and emitted events, including both orders of rejoin versus ghost retirement.
Keep database operations real and stub only external media and publication boundaries. A passing test
must fail when its relevant CAS, generation check, admission lock or authorization gate is removed.

## Webhooks are server-to-server, not from the browser

LiveKit POSTs events to the backend at `/internal/webhooks/livekit` (`core/webhooks/router.py`,
processor in `domains/calls/webhook.py`), authenticated by a LiveKit-signed JWT carrying a body-hash
claim. The signature is the gate; network placement is defense-in-depth (the route is not proxied by the
edge). Self-hosters MUST make the backend reachable from their LiveKit instance and keep the shared
`api_key`/secret matched on both sides, or presence silently breaks.

Every event matches the exact persisted room name, including its organization prefix, before changing
call state. Parsing a call UUID from a room name alone does not establish tenant scope.

## Revocation reaches live calls

Every path that deactivates a user, removes or deactivates a membership, or revokes sessions calls
`CallRevocationLifecycle` (`domains/calls/lifecycle.py`) after its commit, so the person leaves any
call they are sitting in. Each participant row carries the `auth_session_id` it joined or last
refreshed on: a per-session revoke evicts only that device, while user- and membership-wide
revocations evict every device in scope. The reconciler is the backstop and reads only PostgreSQL:
`User.is_active`, the org membership, `UserSession.is_revoked`, and the organization's suspended or
deleted state. A `token_version` bump alone is invisible to it, so any "kill every session" path also
flags the session rows through `core/auth/sessions.py::stage_revoke_user_sessions`. JoinCall and
RefreshCallToken refuse a revoked session in PostgreSQL because the Valkey marker fails open.
They hold a shared row lock on that session until the participant write commits, so concurrent
revocation cannot miss an admitted participant. Scoped eviction repeats its session filter in the
terminal update so a concurrent MFA session transfer cannot evict the replacement session.

Post-commit revocation uses an injected session factory. Failures roll back only the call-owned
session. Callers invoke it before starting projection reads. Participant closure and its eviction
audit commit together, then media removal runs before profile or event publication.

Media admission matches the current SFU participant's metadata JTI against the active row's issued
or connected token generation. A user/device identity alone is not authorization. Delayed join
webhooks read the current SFU participant and recheck its SID before removal. The five-minute
reconciler also closes canonical SFU rooms with no active PostgreSQL call, including failed inline
deletions. It reads active room names after the SFU snapshot to preserve concurrently created calls.

## Media state (mic/camera/screen) is client-reported

LiveKit emits NO mute webhook and a muted mic stays published, so roster media flags cannot be inferred
server-side. The client is the source of truth: it reports its own mic/camera/screen via a dedicated RPC
that fans the change out to the channel. In-call tiles read live SDK state; snapshot surfaces
(`GetActiveCall`/`ListActiveCalls`, sidebar roster, a late joiner's first paint) read the DB flags the
client last reported. Do not reintroduce webhook-driven mute inference.

## Frontend shape

`CallProvider` (`features/calls/components/CallProvider.tsx`) mounts once near the app root and wraps
every route including `/auth`, so it never unmounts. It owns the LiveKit `Room`, the bounded rejoin
loop, token refresh, and continuity across refresh/reconnect. Because it never unmounts, teardown on
identity change (logout) and org switch is EXPLICIT via effects - not unmount-driven; a room left
connected keeps transmitting the mic behind stale UI. `CallDock` renders the global chrome (bottom
strip, pre-join, ringing toasts, room audio). `CALL_*` events arrive over the chat user-stream
(`ChatStreamProvider`); a stream reconnect resyncs indicator state via `ListActiveCalls`, so that
snapshot must include every call the user can actually see.

## Mobile background audio

Backgrounding a call disables the camera and keeps the room connected and the microphone publishing.
Android enforces that with a foreground service: a backgrounded app loses microphone capture unless a
service of type `microphone` is running, and the failure is silent - inbound audio keeps playing and
the UI shows no error while the remote side hears nothing. The local `call-foreground-service` Expo
module (`src/mobile/modules/`) owns that service and the `FOREGROUND_SERVICE_MICROPHONE` permission.

`RECORD_AUDIO` is a while-in-use permission, so the service can only START while the app is still
foregrounded. It is therefore driven from `startCallAudio`/`stopCallAudio` in
`features/calls/livekit.native.ts`, which sit on the connect and teardown paths - never from the
`AppState` background handler, which runs too late. iOS needs no equivalent: `UIBackgroundModes:
["audio"]` plus the active audio session already keep the microphone alive.

Neither LiveKit's Expo plugin nor `@config-plugins/react-native-webrtc` supplies a service, and
`expo-audio`'s `mediaPlayback` service does not cover microphone capture. Ringing while the app is
killed is out of scope on both platforms - it needs push infrastructure the repo does not have.

## Two product targets

Self-hosted customers run their own LiveKit (embedded TURN), point its `webhook.urls` at their backend,
and share the `api_key`/secret. Cloud runs the same code against a shared LiveKit deployment. Keep
cloud-only assumptions out; every call path must work on a single-org self-hosted deploy with LiveKit
configured, and degrade cleanly (no crash, features gated off) when LiveKit is NOT configured.

## Scope and limits

Calls-only for now - no AI participants. The SFU is a single media node by construction (the dev config
pins node-ip and host ports); real multi-node media scaling is deferred to the cloud fleet-controller
path. LiveKit's coordination registry shares the app's Valkey instance.

## Key files

| File | Purpose |
|------|---------|
| `src/proto/schema/calls/v1/calls.proto` | `CallService` contract (source of truth; run `./manage.py proto` after edits) |
| `src/uniffy/domains/calls/operations.py` | Call lifecycle business logic + fanout |
| `src/uniffy/domains/calls/handlers.py` | Thin ConnectRPC handlers |
| `src/uniffy/domains/calls/webhook.py` | LiveKit webhook processor (join eviction, leave/abort, room-ended) |
| `src/uniffy/domains/calls/tokens.py` | LiveKit token minting + webhook verification |
| `src/uniffy/domains/calls/jobs/jobs.py` | Reconciler + orphan-room cron (the durability backstop) |
| `src/uniffy/core/models/calls/call.py` | `Call` + `CallParticipant` models |
| `src/ui/src/features/calls/components/CallProvider.tsx` | Global Room owner, rejoin, teardown |
| `src/mobile/src/features/calls/livekit.native.ts` | Native LiveKit glue: audio session + mic foreground service |
| `src/mobile/modules/call-foreground-service/` | Local Expo module: Android `microphone` foreground service |
| `.docker/compose/core.yaml` | LiveKit service + `webhook.urls`/keys config |

## Speaking activity

Each client reports its own approximate one-second speaking observations. An empty ReportCallActivity
bootstraps server elapsed time and the attendance id. Subsequent reports bind to that attendance,
user, device, organization and authenticated session, with current channel access required.
Thirty-second observed/speaking bit masks merge with PostgreSQL bitwise OR; device overlap is unioned
before talk time is counted. No audio is stored. Reports are bounded to eight chunks and the latest
120 seconds, with a 120-second final-upload grace after leaving. Missing observations are unknown,
never silence. History returns at most 240 buckets per paginated person and preserves coverage counts.
Mobile suspension can leave gaps; activity is an estimate rather than an authoritative attendance or
performance measure.
