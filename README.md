<p align="center">
  <img src="assets/uniffy-symbol.png" alt="The Uniffy mark, a cube with violet, pink, orange, and green faces" width="140">
</p>

<h1 align="center">Uniffy</h1>

<p align="center"><strong>Teamwork. Simplified, amplified, unified.</strong></p>

<p align="center">
  <a href="https://github.com/uniffy-io/uniffy/actions/workflows/test.yml"><img src="https://github.com/uniffy-io/uniffy/actions/workflows/test.yml/badge.svg?branch=main" alt="CI status"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-FSL--1.1--Apache--2.0-694aff" alt="License: FSL-1.1-Apache-2.0"></a>
  <a href="https://uniffy.io/docs/deployment/"><img src="https://img.shields.io/badge/self%20hosting-free%20and%20unlimited-01b77f" alt="Self hosting: free and unlimited"></a>
  <a href="https://uniffy.io/docs/principles/"><img src="https://img.shields.io/badge/telemetry-none-fd7eea" alt="Telemetry: None"></a>
</p>

<p align="center">
  <a href="https://uniffy.io">Website</a> ·
  <a href="https://uniffy.io/docs">Documentation</a> ·
  <a href="SECURITY.md">Security</a> ·
  <a href="CONTRIBUTING.md">Contributing</a>
</p>

---

Notes, diagrams, chat, files, projects, and calendar in one private workspace. Agents work with the same content and permissions as your team.

Every piece of information can be referenced from anywhere with a universal `@` mention. Use it on our cloud or on your own hardware. Same code, same features, no user limit. No trackers, no data harvesting, no training on your data. AI agents are opt in and yours to control: you choose the model, the skills, and the permissions.

## Table of Contents

- [Documentation](#documentation)
- [Development](#development)
  - [Setup](#setup)
- [Why we pin actions and images](#why-we-pin-actions-and-images)
- [Repository Structure](#repository-structure)
- [System Architecture](#system-architecture)

## Documentation

- [Sharing and Permissions](https://uniffy.io/docs/user/sharing/)
- [Library and search](https://uniffy.io/docs/user/library/)
- [Principles and transparency](https://uniffy.io/docs/principles/)
- [Third party licenses](https://uniffy.io/docs/legal/licenses/)
- [Trademarks](https://uniffy.io/docs/legal/trademarks/)
- [Deployment and worker architecture](https://uniffy.io/docs/deployment/system-architecture/)
- [Video playback](https://uniffy.io/docs/user/video/)

## Development

### Setup

```bash
git clone git@github.com:uniffy-io/uniffy.git
cd uniffy
cp .env.example .env
# Edit .env before the first start:
#   UNIFFY_ENVIRONMENT=development
#   UNIFFY_MASTER_KEY       create it with: openssl rand -base64 32
#   UNIFFY_JWT_SECRET_KEY   create it with: openssl rand -hex 32
```

#### Start Developing

Uniffy supports development fully in docker, and that is the recommended mode for supply-chain safety. Dependencies are resolved, installed, and executed only inside containers. A compromised npm or PyPI release never runs code on your machine, so it cannot reach your shell profile, ssh keys, browser sessions, or anything else outside a throwaway container. Two more guards apply everywhere: package install scripts are blocked by default (`allowBuilds` in `pnpm-workspace.yaml`), and new package versions are refused until they are at least 5 days old (`minimumReleaseAge`), which gives poisoned releases time to be caught and pulled before they can ever be installed.

You can also run only the infrastructure in docker and develop natively on the host with uv and pnpm. This is handy for editor integration, but understand the tradeoff: package code executes on your host. The lockfile review and the two guards above still apply, the container isolation does not.

Editor IntelliSense does not require the native mode. The repo ships a dev container (`.devcontainer/`) that attaches your editor to a container holding the full workspace `node_modules` and `.venv`, so pyright, tsserver, ruff, and oxlint all resolve from inside it:

- **VS Code**: install the "Dev Containers" extension, open the repo, accept the "Reopen in Container" popup (or run "Dev Containers: Reopen in Container" from the command palette).
- **Zed** (v0.218+): open the repo and accept the dev container prompt, or run "Project: Open Remote" from the command palette and choose "Connect Dev Container". Docker must be in your PATH.

Both modes support hot reload in the backend and the ui. Every command below is a `./manage.py` subcommand; `--help` on any level shows the full tree.

##### Everything in docker (nothing installed on the host)

```bash
./manage.py start --stack docker              # build images, install deps in volumes, run the stack
./manage.py start --stack docker -p mobile    # same, plus the expo/metro dev server on :8081
./manage.py stack down                        # stop everything
```

View logs:

```bash
./manage.py logs --stack docker               # all services combined
./manage.py logs --stack docker -s backend    # one service: backend, ui, landing, mobile,
./manage.py logs --stack docker -s postgres   #   worker-core, worker-egress, worker-media, postgres, livekit, ...
```

Manage dependencies (resolution runs inside the containers; package.json / lockfiles change in your working tree as usual):

```bash
./manage.py deps add httpx -s backend --stack docker
./manage.py deps add zod -s ui --stack docker
./manage.py deps update @tanstack/react-query -s mobile --stack docker
./manage.py deps install --stack docker       # sync every workspace from the lockfiles
```

Quality and codegen, containerized:

```bash
./manage.py lint --stack docker
./manage.py test --stack docker
./manage.py proto --stack docker              # runs in the toolbox container
```

##### Native on the host (infra stays in docker)

```bash
./manage.py start --stack local  # installs host deps if missing, infra up, migrate, backend + workers + vite
./manage.py serve backend        # or run individual processes in separate terminals:
./manage.py serve ui             #   backend, worker-core, worker-egress, worker-media, ui, landing, mobile
```

The media worker needs `ffmpeg` and `ffprobe` on its PATH. Docker development includes both in its separate media image.

View logs:

```bash
./manage.py logs --stack local              # host processes started by `start --stack local` / `serve all`
./manage.py logs --stack local -s backend   # one process: backend, worker-core, worker-egress, worker-media
./manage.py logs --stack docker -s postgres # infra logs still come from docker
```

Manage dependencies with the host toolchains:

```bash
./manage.py deps install --stack local
./manage.py deps add httpx -s backend --stack local
./manage.py deps update @tanstack/react-query -s mobile --stack local
./manage.py lint --stack local && ./manage.py test --stack local
./manage.py proto --stack local             # needs buf, node, and the venv on the host
```

##### Data and profiles

Reset the data services without killing the dev stack. Wipes the Postgres, Valkey, Meilisearch, and RustFS volumes, runs `migrate` on the empty services, then starts the backend, the workers, and the demo seeder again. UI / landing keep running.

```bash
./manage.py stack reset-data    # one-shot helper with confirmation prompt
```

`python -m uniffy migrate` prepares PostgreSQL, the search index, and the bucket. Every start of the stack runs it first. The backend only checks the schema and does not start on an old one. The workers wait until it is ready. Run it yourself after you add or pull a migration while the stack is running:

```bash
./manage.py db migrate
```

Profiles are independent building blocks. Stack them to compose an environment:

```bash
docker compose --profile core --profile dev up        # infra + app (== ./manage.py stack up)
docker compose --profile core --profile adminuis up   # infra + db inspection UIs
docker compose --profile all up                       # everything
```

## Why we pin actions and images

Tags can move. An upstream publisher can point the same action or Docker tag at different code without changing anything in our repository. Hash pins keep the selected dependency fixed until we change its reference. That makes updates visible in a pull request and gives us an exact revision to investigate when something breaks.

For **GitHub Actions**, a full commit SHA selects one revision of the action. A version comment next to it helps people read the workflow; the SHA controls what GitHub checks out. This prevents a moved tag from silently replacing that action's code. See [GitHub's guidance on action pinning](https://docs.github.com/en/actions/reference/security/secure-use#using-third-party-actions).

For **Docker images**, `image:version@sha256:...` selects content by digest. The version tag is a readable label; the digest fixes the image manifest and the layers it references. Rebuilding after an upstream tag moves still uses the pinned image. See [Docker's guidance on image pinning](https://docs.docker.com/build/building/best-practices/#pin-base-image-versions).

Every external action reference in the [test](.github/workflows/test.yml) and [release](.github/workflows/release.yml) workflows uses a full commit SHA with a version comment. Local actions and reusable workflows run from the same repository revision as their caller. Production [backend](src/uniffy/Dockerfile) and [frontend](src/ui/Dockerfile) base images use digests.

A hash identifies content; it does not prove that content is safe or pin everything an action downloads later. Review the upstream source and release when changing a pin, update its readable version alongside it, and run the relevant checks. Pins also hold back security fixes until updated. Keep them current through reviewed changes. For published Uniffy images, [verify release signatures](https://uniffy.io/docs/deployment/verify/) as well as pinning digests.

## Repository Structure

Uniffy is a monorepo managed with [uv](https://github.com/astral-sh/uv) (Python) and [pnpm workspaces](https://pnpm.io/workspaces) (TypeScript). Protocol Buffer definitions in `src/proto/schema/` are the single source of truth for all API contracts. A single `./manage.py proto` generates code for all three languages into shared packages under `src/proto/gen/`.

```
uniffy/
  src/
    proto/
      schema/           Source .proto definitions, grouped by domain and version
      gen/
        python/         uniffy-proto    (uv workspace member)
        typescript/     @uniffy/proto   (pnpm workspace member)
        go/             Go module for CLI
      tests/fixtures/   Shared filter and sort cases
    uniffy/             Python backend  (FastAPI + ConnectRPC)
    ui/                 React web app   (Vite + Redux + Tailwind)
    landing/            Website and docs (Astro + Starlight)
    mobile/             React Native    (Expo)
    unictl/             Go CLI for Uniffy
  pyproject.toml        uv workspace root
  pnpm-workspace.yaml   pnpm workspace root
  buf.gen.yaml          Codegen config (all languages, single pass)
  manage.py             All project commands (uv-run click CLI)
```

| Package | Language | Consumed by | Resolution |
|---------|----------|-------------|------------|
| `uniffy-proto` | Python | backend | `uv sync` (workspace) |
| `@uniffy/proto` | TypeScript | ui, mobile | `pnpm install` (workspace) |
| `uniffy-proto-go` | Go | CLI | `go mod` (replace directive) |

## System Architecture

- For production deployments, it is recommended to support HTTP/2 at all levels of the stack. This is especially important for large deployments, as ConnectRPC benefits significantly from HTTP/2 multiplexing to avoid head-of-line blocking and reduce connection overhead.

- **Live editing:** Reverse proxies must forward WebSocket upgrades on `/api/realtime`, including `Upgrade`, `Connection`, and `Sec-WebSocket-Protocol` headers, and allow long-lived connections. Use HTTPS in production so browsers can encrypt device drafts. If live editing cannot connect, notes remain readable with a Retry action. Task and event descriptions offer editing without live updates and save through ConnectRPC on Done.

- **Note on Valkey:** While Redis should in theory work as a drop-in replacement for Valkey, this has not been tested and is not recommended by us. We only support and test against Valkey.

- **Note on Calls:** LiveKit is the SFU for audio/video/screen. It reuses the existing Valkey on a separate database (DB 1; the app uses DB 0) for its room registry. All app traffic and call signaling enter through the same reverse proxy on a single TLS endpoint; the proxy routes `/livekit/*` to the LiveKit signaling port (7880). The backend calls LiveKit's admin REST API server-to-server, and LiveKit posts signed webhooks back to the backend at `/internal/webhooks/livekit`. WebRTC media cannot ride HTTP and takes one of two paths depending on the deployment:
  - **Direct media** (default, and the development stack): clients send media straight to the IP address of LiveKit on UDP 7882. Join responses carry no ICE configuration.
  - **Relayed media** (`UNIFFY_LIVEKIT_TURN_URLS` set, as the Helm chart does): clients reach the TURN server inside LiveKit by DNS name on UDP 443, so LiveKit needs no fixed IP address and can run on several pods. Networks that block UDP can use TLS on 443/tcp. The backend mints per-user logins that LiveKit accepts (default TTL 8 hours), and join responses carry the `ice_servers` list plus a relay-only ICE policy.
  - `UNIFFY_TURN_URLS` does the same with a TURN server of your own, such as coturn (TURN REST spec: HMAC of `UNIFFY_TURN_SHARED_SECRET`).
  - [Configure calls](https://uniffy.io/docs/deployment/calls/) describes the port, DNS and the setup for cloud providers, MetalLB and networks that block UDP.

Direct media mode (default):

```
        +--------------+    +-----------+    +-------+
        | Browser      |    | Mobile    |    |  CLI  |
        | (React)      |    | (Expo/RN) |    +---+---+
        +------+-------+    +-----+-----+        |
               |                  |              |
               +---------+--------+-------+------+
                         |                |
     HTTP/2 + WebSocket (443/tcp)         |  443/udp  WebRTC media
                         |                |  7882/udp in development
                         v                |
               +--------------------+     |
               | Reverse Proxy      |     |
               | or Gateway         |     |
               +--+--------------+--+     |
                  |              |        |
                  | h2c          | /livekit/* (signaling ws -> :7880)
                  v              v        v
            +-----------+ admin REST +-----------+
            |  Backend  |----------->| LiveKit   |
            |  FastAPI  |<-----------|    SFU    |
            +-----+-----+  webhooks  +-----------+
                  |
   +--------------+---+-----------+------------+
   |                  |           |            |
   v                  v           v            v
+----------+   +-----------+  +-----------+  +---------+
| Postgres |   |Meilisearch|  | Valkey    |  | RustFS  |
| Database |   | Search    |  | DB 0: app |  | Storage |
|          |   |           |  | DB 1: LK  |  |         |
+----------+   +-----------+  +-----+-----+  +---------+
                                    |
                                    v
                              +-----------+
                              | Workers   |
                              | core      |
                              | egress    |
                              | media     |
                              +-----------+
```

Relayed media with a TURN server of your own changes the live call path:

```text
Clients -> Reverse Proxy -> Backend  RPCs, streams, and files on TCP 443
                         -> LiveKit  Call signaling on the same TLS endpoint
Clients -> TURN server -> LiveKit     Calls through your TURN server
                                     Backend issues temporary TURN credentials
```

### Background work

Three worker fleets consume separate Valkey queues. Core handles notifications, reminders, cleanup, and recovery. Egress handles agents and external integrations. Media handles video conversion, thumbnails, metadata, and document extraction.

```text
                      Valkey queues
                            |
          +-----------------+-----------------+
          v                 v                 v
  +---------------+ +---------------+ +---------------+
  | Core workers  | | Egress workers| | Media workers |
  | Backend image | | Backend image| | Media image   |
  +---------------+ +---------------+ +-------+-------+
                                              |
                                              v
                                      +---------------+
                                      | Disk scratch  |
                                      | K8s: emptyDir |
                                      +---------------+

  All fleets use shared Postgres, Valkey, and object storage.
  Originals and completed playback copies live in object storage.
```

Each release publishes three images. Use versions from the same release, or their verified digests from `images.txt`.

| Image | Runs |
|---|---|
| `ghcr.io/uniffy-io/uniffy` | Backend, core worker, egress worker |
| `ghcr.io/uniffy-io/uniffy-media-worker` | Media worker, including FFmpeg and ffprobe |
| `ghcr.io/uniffy-io/uniffy-frontend` | Browser app |

FFmpeg belongs to the media image. PDF and Office parsers also stay in the backend image because agents can read documents directly. LiveKit carries live calls separately from these background jobs.

Media scratch needs no persistent volume. Kubernetes can use a disk backed `emptyDir`; Compose uses a disk volume. With default limits, one encode can need 8 GiB for source and output, plus space for concurrent thumbnail work. Set CPU, memory, and ephemeral storage budgets in the Deployment. See [media storage and limits](https://uniffy.io/docs/deployment/video-processing/) before sizing nodes.
