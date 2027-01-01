---
title: Operate Valkey and live editing
description: Configure Valkey for self hosted Uniffy. Choose persistence and an eviction policy, restart or wipe Valkey safely, and troubleshoot live editing connections.
sidebar:
  label: Valkey and Live Editing
  order: 7
---

Valkey holds job queues, live events, caches and live edits that are not saved yet. Because of these edits, the persistence and the eviction policy of Valkey matter.

The VM install and the Helm chart run Valkey with suitable settings. Read this page if you operate your own Valkey, plan maintenance, or need to find a problem with live editing.

## Sign in to Valkey

Set the address with `UNIFFY_VALKEY_HOST` and `UNIFFY_VALKEY_PORT`, and the password with `UNIFFY_VALKEY_PASSWORD`. If your Valkey has named users, set `UNIFFY_VALKEY_USERNAME` as well. Without it, Uniffy signs in as the default user.

The Helm chart gives each process its own user with limited rights. This requires Valkey 9.1 or later. The [rules of these users](https://github.com/uniffy-io/charts/tree/main/charts/uniffy/files/valkey) are part of the chart, so you can copy them to your own Valkey.

## How live edits are saved

1. A person types in a note, a task description or an event description.
2. The backend checks access and stores the edit in Valkey. Other people in the document see it immediately.
3. About ten seconds after the first unsaved edit, a core worker writes the collected edits of the document to PostgreSQL.

Lists, search and notifications use the saved state, so they update a few seconds later.

The editor shows the state of the last edit:

- **Synced**: the edit is stored in Valkey.
- **Saved**: the edit is stored in PostgreSQL.
- **Saving unavailable**: Valkey cannot be reached or does not accept edits. The edit is kept on the device and sent again later.
- **Not saved on device**: the browser cannot store the edit. Keep the editor open until it is saved.

Every editor keeps its own edits in encrypted storage on the device until PostgreSQL has them. If Valkey loses data, open editors send the missing edits again. Closed editors send them when the person opens Uniffy on that device again.

An edit is lost permanently only if Valkey loses it and the person does not return to that device, signs out and discards it, or uses a browser that cannot store it.

## Eviction policy

The eviction policy must not be an `allkeys-*` policy. With such a policy, Valkey deletes unsaved edits when its memory is full. Use `noeviction`, which is the default, or any `volatile-*` policy.

The backend and the workers check the policy at startup and after each Valkey restart. If they find an `allkeys-*` policy:

- With `UNIFFY_REALTIME_VALKEY_PREFLIGHT=strict`, the default, live edits are not accepted and editors show Saving unavailable. Changes through the API to documents with an active edit buffer fail and can be repeated.
- With `UNIFFY_REALTIME_VALKEY_PREFLIGHT=warn`, live edits are accepted and a warning is logged.

Some managed services do not allow Uniffy to read the policy. In this case Uniffy logs a notice and continues. Check the policy yourself.

The result is available as `realtime_buffer` on `GET /healthz`, with the value `enabled`, `disabled`, `unknown` or `not_run`. The metric `uniffy_realtime_valkey_preflight` and the platform overview show it too.

## Persistence

The persistence of Valkey determines which unsaved edits the server loses when Valkey stops:

| Valkey persistence | Clean restart or upgrade loses | Crash or power cut loses |
|---|---|---|
| AOF with `appendfsync always` | Nothing | Nothing |
| AOF with `appendfsync everysec` | Nothing | Edits accepted in about the last second |
| AOF with `appendfsync no` | Nothing | Edits the operating system had not written to disk yet |
| RDB snapshots only | Nothing, because Valkey writes a snapshot as it shuts down | Edits accepted since the last snapshot that were still waiting for their save |
| No persistence | Every edit waiting for its save | Every edit waiting for its save |

A clean restart is a normal stop, in which Valkey shuts down itself. If the data volume is lost, all unsaved edits on the server are lost.

The Helm chart uses AOF with `appendfsync everysec`. Keep the data volume on reliable storage.

## Memory limit for unsaved edits

`UNIFFY_REALTIME_PENDING_BUDGET_BYTES` limits how much memory unsaved edits can use. By default this is a quarter of `maxmemory`, but not more than 512 MiB. If `maxmemory` is not set, it is 256 MiB.

The limit is divided evenly between 16 groups of documents. One document can use a quarter of its group, up to 16 MiB and 4096 edits. One organization can use half of a group.

If a limit is reached, new edits stay on the device until earlier edits are saved. The metric `uniffy_realtime_buffer_pending_bytes` shows the current use.

## Encryption

Unsaved edits are encrypted with the key of the organization, in memory and on disk. Valkey does not have this key.

Queues, caches and messages between backends are not encrypted. Valkey can also see which documents change, when, and who changes them. Protect Valkey and its files in the same way as PostgreSQL.

## Restart Valkey

If persistence is on and the data volume is kept, you can restart or upgrade Valkey at any time. People can continue to type during the restart. Their editors show Saving unavailable and send the edits when Valkey is available again.

After a restart, Uniffy detects a new Valkey instance. It saves the edits that are still in Valkey and starts a new buffer for each document. No command is needed.

Each backend and worker logs `Valkey instance changed`. The metric `uniffy_realtime_buffer_epoch_resets_total` counts new buffers by reason:

- `uninitialized`: a document is opened for the first time, after an hour without edits, or after its content was replaced. This is normal.
- `identity_changed`: Valkey was restarted.
- `missing_control`, `stale_tail` and `gap`: data disappeared or was replaced while Valkey was running.

## Delete the data of Valkey

Save all edits to PostgreSQL before you delete the data or replace the instance:

1. Stop the backend pods, so that no new edits arrive. Keep the core workers running.

2. Run this command in a core worker pod:

   ```bash
   kubectl exec -n uniffy deploy/uniffy-worker-core \
     -- python -m uniffy realtime checkpoint
   ```

3. Check the result. The exit status is 0 if all edits are saved. Otherwise the output lists each buffer that is not saved, with one of the reasons below.

4. Check that the core worker metric `uniffy_realtime_buffer_oldest_pending_seconds` is 0.

5. Delete the data and start the backend pods again.

Reasons for buffers that are not saved:

- `pending`: edits arrived while the command was running. Make sure that all backend pods are stopped and run it again.
- `gap`, `stale`, `stale_tail`, `missing_control`, `identity_changed`: the buffer is incomplete. The complete part is saved. The rest is kept for investigation and removed seven days after its newest edit.
- `malformed`, `undecodable`: an edit cannot be read. It stays in Valkey, and saving is tried again.
- Any other reason: the document could not be processed. Run the command again.

Do not use the metric `uniffy_realtime_buffer_pending_records` for this check. It also counts edits that are kept for investigation.

If you delete the data while buffers are listed, the server loses these edits. Editors that still have them send them again.

Never delete or restore single keys in a running Valkey. Uniffy starts a new buffer for the affected documents, and edits that existed only in these keys are lost.

## Restore Valkey from a file backup

A file backup of Valkey is optional. Edits are saved within seconds, so a backup rarely contains edits that PostgreSQL does not have.

If you restore one, stop Valkey, replace its files and start it again. Do not load keys into a running instance. Uniffy saves the restored edits that continue the state in PostgreSQL. It keeps the others for investigation and removes them seven days after the newest edit.

The restored files also contain the old job queue, so jobs can run a second time.

## Monitoring

- `uniffy_realtime_buffer_oldest_pending_seconds`: age of the oldest unsaved edit. It stays near 10 seconds in normal operation. If it stays above 15 seconds, add core worker pods.
- `uniffy_realtime_buffer_pending_bytes`: memory that unsaved edits use.
- `uniffy_realtime_auth_failures_total`: refused live editing connections by reason. The two cases with code 1013 are not included.

The **Realtime edit buffer** card on the platform overview shows the persistence, the memory limit and the number of unsaved edits.

## Close codes

If the backend refuses a live editing connection, it closes the WebSocket with a code. You can see the code in the developer tools of the browser on the request `/api/realtime`.

| Code | Reason | Cause | What the editor does |
|---|---|---|---|
| 4401 | `invalid token`, `wrong token type` | The access token did not verify, has expired, or is not an access token | Refreshes its sign in and reconnects. After five failed tries in a row it stops until the network comes back, the user retries, or the mobile app returns to the foreground |
| 4403 | `origin not allowed`, `org mismatch`, `not a member` | The page's origin is missing from `UNIFFY_CORS_ORIGINS`, the token belongs to another organization, or the membership is no longer active | Stops, shows Access lost and keeps edits on the device until the user signs in again, refreshes or switches organization |
| 4410 | `credentials revoked` | The account's tokens or this session were revoked, for example by the reset above | Stops; the app signs the user out on its next request |
| 1013 | `authentication temporarily unavailable`, `too many connections` | PostgreSQL could not answer the revocation check, or the user already holds `UNIFFY_REALTIME_MAX_SOCKETS_PER_USER` connections on that backend process | Reconnects after a pause that grows to fifteen seconds |
| 4426 | `upgrade required` | The app does not speak the server's protocol | The browser shows Reload to keep saving; the mobile app shows Update to keep saving |

An open connection is closed with the same codes if a later check fails.

### HTTP status 403

The status 403 on `/api/realtime` means that the request had no token or no valid `org_id` parameter. The apps always send both, so a proxy usually removed one of them. The browser sends the token in the header `Sec-WebSocket-Protocol`, and the mobile app sends it in `Authorization`. See [Reverse proxies](/docs/deployment/edges/).
