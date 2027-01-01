---
title: Install Uniffy on Kubernetes
description: Install Uniffy on an existing Kubernetes cluster with the Helm chart. Prepare the data stores, create the Secret, configure the Gateway, and verify the result.
sidebar:
  label: Kubernetes
  order: 2
---

The Helm chart installs Uniffy into one namespace of an existing cluster. It does not need a dedicated cluster and works next to other applications.

The chart runs the backend, the workers, the browser app, Valkey and, if you turn on calls, LiveKit. You provide the Gateway and the other data stores. For small installations, the chart can also run the data stores.

## Requirements

- Kubernetes 1.30 or later with a storage class.
- Helm 3.8 or later.
- A Gateway that implements the Kubernetes Gateway API, with an HTTPS listener for your hostname. See [Gateway configuration](#gateway-configuration).
- A DNS record that points your hostname at the Gateway.
- PostgreSQL 18, S3 compatible object storage and Meilisearch. For a small installation, [the chart can run them](#data-stores-of-the-chart).

Object storage can be AWS S3, Cloudflare R2, Backblaze B2, MinIO or RustFS. [CloudNativePG](https://cloudnative-pg.io) can run PostgreSQL inside your cluster.

## 1. Prepare the data stores

### Data stores of the chart

The chart can run PostgreSQL, object storage and Meilisearch itself. This suits tests, labs and small teams, up to about two organizations with 20 people together. All components together need 4 processors, 8 GB of memory and 120 GB of disk space.

Set these values in step 3 instead of the `external` blocks:

```yaml
postgres: { enabled: true }
storage: { enabled: true, persistence: { size: 50Gi } }
search: { enabled: true }
```

The chart creates the database, the bucket, all logins and their rights. You can combine this with your own services, for example with your own object storage.

Each store is one pod with one volume. There is no second copy and no backup, and the app is not available while a store restarts. Set up [backups](/docs/deployment/backups/#kubernetes) before you keep important data there. For more people, use your own services.

If the chart runs all three stores, continue with [step 2](#2-create-the-secret). The Secret then needs only `UNIFFY_MASTER_KEY` and `UNIFFY_JWT_SECRET_KEY`, and the passwords of optional features.

### Your own data stores

Each Uniffy process uses its own login, so that a compromised process cannot use the access of another one.

#### PostgreSQL

Create four users and one database. The user names are fixed.

```sql
CREATE ROLE uniffy_owner  LOGIN PASSWORD '...';
CREATE ROLE uniffy_api    LOGIN PASSWORD '...';
CREATE ROLE uniffy_core   LOGIN PASSWORD '...';
CREATE ROLE uniffy_egress LOGIN PASSWORD '...';
CREATE DATABASE uniffy OWNER uniffy_owner;
```

Make the extensions `pg_trgm`, `uuid-ossp` and `unaccent` available. See [PostgreSQL](/docs/deployment/postgresql/) for the number of connections and tuning.

#### Object storage

Create one bucket and five key pairs with these permissions:

- **API**: read and write objects.
- **Core**: read, list and delete objects. Write objects under `system/`.
- **Egress**: read and write objects.
- **Media**: read objects. Write objects under `media/`.
- **Migrate**: look up the bucket, and create it if it does not exist.

Write access includes multipart uploads. On a bucket with versioning, read access also needs `s3:GetObjectVersion`.

Keep the storage on a private network. Browsers never connect to it, because all files pass through the backend.

#### Meilisearch

Create an API key with limited permissions for the app:

```bash
curl -X POST "$UNIFFY_MEILISEARCH_URL/keys" \
  -H "Authorization: Bearer $UNIFFY_MEILISEARCH_MASTER_KEY" -H 'Content-Type: application/json' \
  -d '{"name": "uniffy", "indexes": ["uniffy"], "expiresAt": null, "actions": ["search",
       "documents.add", "documents.get", "documents.delete", "indexes.get", "settings.get", "tasks.get"]}'
```

Copy the value of `key` from the response. You need it as `UNIFFY_MEILISEARCH_API_KEY` in the next step. Only the setup Job uses the master key.

#### Data stores with a single login

If a service offers only one login, set `external.credentials: shared` for that store in the values file and use the Secret key without the process name, for example `UNIFFY_POSTGRES_PASSWORD`. All processes then have the same access to that store.

## 2. Create the Secret

Create the namespace and a Secret named `uniffy-secret`. Leave out the keys of data stores that the chart runs. Use only letters and digits in the PostgreSQL passwords.

```bash
kubectl create namespace uniffy
kubectl -n uniffy create secret generic uniffy-secret \
  --from-literal=UNIFFY_MASTER_KEY="$(openssl rand -base64 32)" \
  --from-literal=UNIFFY_JWT_SECRET_KEY="$(openssl rand -hex 32)" \
  --from-literal=UNIFFY_POSTGRES_MIGRATION_PASSWORD='password of uniffy_owner' \
  --from-literal=UNIFFY_POSTGRES_PASSWORD_API='...' \
  --from-literal=UNIFFY_POSTGRES_PASSWORD_CORE='...' \
  --from-literal=UNIFFY_POSTGRES_PASSWORD_EGRESS='...' \
  --from-literal=UNIFFY_S3_ACCESS_KEY_API='...'     --from-literal=UNIFFY_S3_SECRET_KEY_API='...' \
  --from-literal=UNIFFY_S3_ACCESS_KEY_CORE='...'    --from-literal=UNIFFY_S3_SECRET_KEY_CORE='...' \
  --from-literal=UNIFFY_S3_ACCESS_KEY_EGRESS='...'  --from-literal=UNIFFY_S3_SECRET_KEY_EGRESS='...' \
  --from-literal=UNIFFY_S3_ACCESS_KEY_MEDIA='...'   --from-literal=UNIFFY_S3_SECRET_KEY_MEDIA='...' \
  --from-literal=UNIFFY_S3_ACCESS_KEY_MIGRATE='...' --from-literal=UNIFFY_S3_SECRET_KEY_MIGRATE='...' \
  --from-literal=UNIFFY_MEILISEARCH_API_KEY='...' \
  --from-literal=UNIFFY_MEILISEARCH_MASTER_KEY='...' \
  --from-literal=UNIFFY_SMTP_PASSWORD='...' \
  --from-literal=UNIFFY_INITIAL_ADMIN_PASSWORD='choose-one'
```

Leave out `UNIFFY_SMTP_PASSWORD` if you do not set `UNIFFY_SMTP_USERNAME` in the next step. Leave out `UNIFFY_INITIAL_ADMIN_PASSWORD` to create the first account on a setup page instead.

:::caution
Back up `UNIFFY_MASTER_KEY` outside the cluster. Stored secrets cannot be decrypted without it.
:::

The chart generates the passwords for everything that it runs itself and keeps them across upgrades. Argo CD renders charts without access to the cluster, so create these Secrets yourself and set `existingSecret` for each component. The [chart README](https://github.com/uniffy-io/charts/tree/main/charts/uniffy#secrets) lists all keys.

## 3. Create the values file

```yaml title="values.yaml"
hostname: uniffy.example.com

gateway:
  parentRef: { name: public, namespace: gateways }

postgres:
  external:
    host: postgres.internal

storage:
  external:
    endpoint: https://s3.eu-central-1.amazonaws.com
    region: eu-central-1
    bucket: acme-uniffy

search:
  external:
    url: http://meilisearch.data.svc:7700

config:
  UNIFFY_ALLOW_PUBLIC_REGISTRATION: "false"
  UNIFFY_ALLOW_ORG_CREATION: "operators_only"
  UNIFFY_TRUSTED_PROXY_HOPS: "1"
  UNIFFY_SMTP_HOST: "smtp.example.com"
  UNIFFY_SMTP_USERNAME: "uniffy"
  UNIFFY_MAIL_FROM_ADDRESS: "no-reply@example.com"
  UNIFFY_INITIAL_ADMIN_EMAIL: "admin@example.com"

networkPolicy:
  gateway:
    peers: [{ namespaceSelector: { matchLabels: { kubernetes.io/metadata.name: gateways } } }]
```

- `gateway.parentRef` names your Gateway and its namespace.
- `config` holds application settings. See [Application settings](#application-settings).
- `networkPolicy.gateway.peers` limits access to the pods to the namespace of your Gateway.

If PostgreSQL or the object storage uses a private certificate authority, create a Secret with the CA certificate and set `postgres.external.tls.caSecret.name` or `storage.external.tls.caSecret.name`.

## 4. Install the chart

```bash
helm upgrade --install uniffy oci://ghcr.io/uniffy-io/charts/uniffy \
  -n uniffy -f values.yaml
```

A Job prepares the database, the search index and the bucket. The backend and the workers start when the Job has finished. To follow it, run `kubectl -n uniffy logs -f -l app.kubernetes.io/component=migrate`.

If a value is wrong or unknown, the installation stops and the message names the value.

## 5. Verify the installation

Check the pods, the public address and the services inside the cluster:

```bash
kubectl -n uniffy get pods
curl -f https://uniffy.example.com/healthz
helm test uniffy -n uniffy
```

Then test the path through your Gateway:

1. Sign in with the first admin account and change its password.
2. Upload a file of about 50 MB. This tests the upload limit.
3. Ask an agent for a long answer. The text must appear continuously, not all at once at the end.
4. Open a note, wait two minutes and type. The change must be saved.

If a step fails, check the [Gateway configuration](#gateway-configuration).

## Gateway configuration

The chart creates an `HTTPRoute` on your Gateway. The Gateway must:

- Use HTTP/2 without TLS to reach the backend. The Service port is marked with `appProtocol: kubernetes.io/h2c`.
- Forward responses without buffering them, because agent answers are streamed.
- Keep idle connections open for several minutes.
- Accept request bodies larger than 50 MB. Uploads are sent in parts of up to 50 MB.
- Present the full certificate chain.

The chart is tested with Envoy Gateway 1.10, Traefik 3.8 and NGINX Gateway Fabric 2.9. Other implementations can work if they meet these requirements.

If a service mesh adds sidecars automatically, exclude the namespace of Uniffy.

### Envoy Gateway

Envoy Gateway needs no additional configuration.

### Traefik on k3s

k3s includes Traefik with Gateway API support turned off. Apply this manifest to turn it on and to create a Gateway:

```yaml
apiVersion: helm.cattle.io/v1
kind: HelmChartConfig
metadata: { name: traefik, namespace: kube-system }
spec:
  valuesContent: |
    providers: { kubernetesGateway: { enabled: true } }
    gateway: { enabled: false }
    service: { spec: { externalTrafficPolicy: Local } }
---
apiVersion: gateway.networking.k8s.io/v1
kind: Gateway
metadata: { name: public, namespace: kube-system }
spec:
  gatewayClassName: traefik
  listeners:
    - name: https
      port: 8443   # Traefik listens here and k3s opens it as 443
      protocol: HTTPS
      hostname: uniffy.example.com
      tls: { certificateRefs: [{ name: uniffy-tls }] }
      allowedRoutes: { namespaces: { from: All } }
```

`externalTrafficPolicy: Local` keeps the client address, which the audit log and rate limits use.

In the values file, set `gateway.parentRef` to `{ name: public, namespace: kube-system }` and use `kube-system` in `networkPolicy.gateway.peers`.

### NGINX Gateway Fabric

By default NGINX limits uploads to 1 MB, buffers responses and closes connections after 60 seconds without data. Apply these policies in the namespace of Uniffy:

```yaml
apiVersion: gateway.nginx.org/v1alpha1
kind: ClientSettingsPolicy
metadata: { name: uniffy, namespace: uniffy }
spec:
  targetRef: { group: gateway.networking.k8s.io, kind: HTTPRoute, name: uniffy }
  body: { maxSize: 100m, timeout: 5m }
---
apiVersion: gateway.nginx.org/v1alpha1
kind: ProxySettingsPolicy
metadata: { name: uniffy, namespace: uniffy }
spec:
  targetRefs: [{ group: gateway.networking.k8s.io, kind: HTTPRoute, name: uniffy }]
  buffering: { disable: true }
  timeout: { read: 24h, send: 24h }
```

### Clusters without the Gateway API

Set `gateway.enabled: false` and create your own routes or Ingress. [Architecture](/docs/deployment/system-architecture/#http-routes) lists the paths and the Services.

## Calls

Calls are off by default. To turn them on, set `calls.enabled: true` and open port 443/udp. [Calls](/docs/deployment/calls/) describes the setup for cloud providers, MetalLB, node ports and networks that block UDP.

## Application settings

The chart sets all connection settings, such as addresses, ports and logins. Set everything else under `config`, with the names from [Environment variables](/docs/deployment/configure/). Values must be strings.

Do not put passwords into the values file. Add them to `uniffy-secret`, or to a Secret of your own that you pass to selected processes:

```yaml
configSecrets:
  - name: proxy-credentials
    keys: [HTTPS_PROXY]
    processes: [egress]
```

A change under `config` restarts the app with the next `helm upgrade`. After you change a Secret, restart the pods yourself:

```bash
kubectl -n uniffy rollout restart deployment,statefulset \
  -l app.kubernetes.io/instance=uniffy
```

Settings that are changed on the Server settings page of the app take precedence over the values file.

### Registration

`UNIFFY_ALLOW_PUBLIC_REGISTRATION: "false"` and `UNIFFY_ALLOW_ORG_CREATION: "operators_only"` are the recommended settings for self hosted deployments. People then join by invitation. See [Initial setup and registration](/docs/deployment/configure/#initial-setup-and-registration).

### Client addresses

`UNIFFY_TRUSTED_PROXY_HOPS` is the number of proxies in front of the backend. Use `"1"` for the Gateway alone, and `"2"` if another proxy such as Cloudflare is in front of it. See [Reverse proxies](/docs/deployment/edges/#client-addresses).

## Scaling

Every workload starts with one replica. Increase them in the values file:

```yaml
backend: { replicas: 3 }
workerCore: { replicas: 2 }
workerEgress: { replicas: 3 }       # agents and integrations
workerMedia: { replicas: 2 }        # video and documents
```

Each workload also accepts `resources`, `nodeSelector`, `tolerations`, `affinity`, `podLabels` and `podAnnotations`. Set `replicas: null` if an autoscaler controls the number of pods.

Each media worker needs 16 GiB of temporary disk space. [Architecture](/docs/deployment/system-architecture/#scaling) explains what limits each component.

## Monitoring

Set `serviceMonitor.enabled: true` to create monitors for the Prometheus Operator.

## Private registries

Each release includes `images.txt` with all image digests and the script `mirror.sh`. The script copies the images and their signatures into your registry:

```bash
./mirror.sh registry.internal/uniffy
```

Then set the registry in the values file:

```yaml
global:
  imageRegistry: registry.internal/uniffy
```

You can also install the chart from a local file. This allows an installation without internet access.

## Next steps

- [Restrict the operator API](/docs/deployment/hardening/) to your private network.
- [Set up backups](/docs/deployment/backups/) for PostgreSQL, object storage and the master key.
- [Check the release signatures](/docs/deployment/verify/).
- [Upgrade](/docs/deployment/upgrades/) to a new release.
