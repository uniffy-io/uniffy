---
title: Configure PostgreSQL for Uniffy
description: Plan PostgreSQL connections for self hosted Uniffy, tune memory settings, turn on query statistics, and keep personal data out of the database log.
sidebar:
  label: PostgreSQL
  order: 6
---

Uniffy stores all permanent data except files in PostgreSQL. It requires version 18 with the extensions `pg_trgm`, `uuid-ossp` and `unaccent`.

On a virtual machine, CloudNativePG runs PostgreSQL. On Kubernetes, you provide it, or the Helm chart runs a [small one](/docs/deployment/install-kubernetes/#data-stores-of-the-chart).

## Connections

Each backend and worker process has its own connection pool. The maximum for one pod is:

```text
processes * (UNIFFY_POSTGRES_POOL_SIZE + UNIFFY_POSTGRES_POOL_MAX_OVERFLOW)
```

For the backend, the number of processes is `UNIFFY_BACKEND_PROCESSES`. A worker pod has one process. With the default values this is 100 connections. Set `max_connections` in PostgreSQL to at least:

```text
100 * (backend pods + core pods + egress pods + media pods)
+ 3 for account erasure
+ a reserve for administration tools
```

The default of PostgreSQL is 100, which is too low. Unused connections cost little, so choose a generous value.

If your provider limits the number of connections, lower `UNIFFY_POSTGRES_POOL_SIZE` and `UNIFFY_POSTGRES_POOL_MAX_OVERFLOW`. Requests then wait longer under load and fail after `UNIFFY_POSTGRES_POOL_TIMEOUT_SECONDS` seconds.

The core worker opens up to three additional connections while it erases accounts. They appear in `pg_stat_activity` as `uniffy-maintenance`. `UNIFFY_POSTGRES_COMMAND_TIMEOUT_SECONDS` does not apply to them, because some of their statements read whole tables.

## Login for migrations

`python -m uniffy migrate` updates the database schema. It can use its own login, so that the backend and the workers only need to read and write rows.

The Helm chart does this with the user `uniffy_owner`. If one login for everything is enough for you, for example on a managed service, set `postgres.external.credentials: shared`.

Without the chart, set this up before the first start:

1. Create a role that owns the database, and a role for the backend and the workers:

   ```sql
   CREATE ROLE uniffy_owner LOGIN PASSWORD '...';
   CREATE ROLE uniffy LOGIN PASSWORD '...';
   CREATE DATABASE uniffy OWNER uniffy_owner;
   ```

2. Connect to the new database as `uniffy_owner` and allow the second role to use all tables that `migrate` creates:

   ```sql
   ALTER DEFAULT PRIVILEGES GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO uniffy;
   ALTER DEFAULT PRIVILEGES GRANT USAGE, SELECT ON SEQUENCES TO uniffy;
   ```

3. Set `UNIFFY_POSTGRES_USER` and `UNIFFY_POSTGRES_PASSWORD` to the second role for all processes.

4. Set `UNIFFY_POSTGRES_MIGRATION_USER` and `UNIFFY_POSTGRES_MIGRATION_PASSWORD` to `uniffy_owner`, only for the `migrate` command.

If the two variables are empty, `migrate` uses the normal login. This role must then own the database.

The core worker creates the monthly tables of the audit log. Without the right to do this, it logs `audit_partitions failed` once a day. No entry is lost, because they all go to a default table.

## Memory settings

The default settings of PostgreSQL are made for very small servers. Change these parameters first:

| Parameter | Starting value | Why |
|---|---|---|
| `shared_buffers` | 25% of the memory you budget for PostgreSQL | PostgreSQL's own cache for hot tables and indexes. |
| `effective_cache_size` | 75% of that budget | Tells the planner how much the operating system caches as well, so it picks index scans. Allocates nothing. |
| `work_mem` | `16MB` | Memory for each sort or hash step before it spills to disk. One query can use several, so keep it modest when `max_connections` is high. |
| `random_page_cost` | `1.1` on SSD | The stock value of 4 assumes spinning disks and steers the planner away from indexes. |

On a virtual machine, set them under `postgres.parameters` in `/etc/uniffy/values.yaml`. For the smallest server size with 8 GB of RAM, plan about 2 GB for PostgreSQL:

```yaml
postgres:
  parameters:
    shared_buffers: 512MB
    effective_cache_size: 1536MB
```

If the Helm chart runs PostgreSQL, set them under `postgres.config`. The defaults suit a memory limit of 2 GB. Raise `postgres.resources` together with them:

```yaml
postgres:
  enabled: true
  config:
    max_connections: 800
    shared_buffers: 1GB
    effective_cache_size: 3GB
  resources:
    requests: { cpu: 500m, memory: 2Gi }
    limits: { memory: 4Gi }
```

On your own server, set them in `postgresql.conf` or in the parameter group of your provider. A change of `shared_buffers` requires a restart of PostgreSQL.

## Query statistics

The extension `pg_stat_statements` records how often each query runs and how long it takes. Use it to find slow queries. The data stays in your database.

On a virtual machine, add any parameter that starts with `pg_stat_statements.`. CloudNativePG then loads the library and creates the extension.

```yaml
postgres:
  parameters:
    pg_stat_statements.max: "10000"
```

If the Helm chart runs PostgreSQL, load the library in the values file, upgrade the chart and create the extension:

```yaml
postgres:
  config:
    shared_preload_libraries: pg_stat_statements
```

```bash
kubectl -n uniffy exec uniffy-postgres-0 -c postgres -- \
  psql uniffy -c 'CREATE EXTENSION pg_stat_statements'
```

On your own server, add `pg_stat_statements` to `shared_preload_libraries`, restart PostgreSQL and run `CREATE EXTENSION pg_stat_statements;` in the Uniffy database. Most managed services include the extension.

This query shows the statements with the highest total time:

```sql
SELECT calls, round(total_exec_time) AS total_ms, round(mean_exec_time::numeric, 1) AS mean_ms, query
FROM pg_stat_statements
ORDER BY total_exec_time DESC
LIMIT 20;
```

## Personal data in the log

Uniffy does not write email addresses or other user input to its own logs. PostgreSQL does. When it rejects a row, it writes the content of the row to its log. For example, an email address is logged if two people register with it at the same time. The entry remains after the account is erased.

The PostgreSQL of the Helm chart is already set up to prevent this. On other servers, run these statements as a superuser. If all processes share one login, run one statement with its name:

```sql
ALTER ROLE uniffy_owner  SET log_min_messages = 'log';
ALTER ROLE uniffy_api    SET log_min_messages = 'log';
ALTER ROLE uniffy_core   SET log_min_messages = 'log';
ALTER ROLE uniffy_egress SET log_min_messages = 'log';
```

Then restart the backend and the workers, because the setting applies to new connections only. On a virtual machine, open `psql` in the primary PostgreSQL pod to run the statement.

Uniffy still logs unexpected database errors with the statement and the constraint, but without values.

`log_error_verbosity = terse` is not sufficient. It affects only the plain text log. The CSV and JSON logs still contain the row, and CloudNativePG uses CSV.
