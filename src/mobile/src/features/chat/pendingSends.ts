import { aesEncryptAsync, digestStringAsync, CryptoDigestAlgorithm, randomUUID } from "expo-crypto";
import { openDatabaseAsync, type SQLiteDatabase } from "expo-sqlite";
import { fromBase64 } from "@core/base64";
import { encodeUtf8, decodeUtf8 } from "lib0/string";
import {
  discardStorageKey,
  openSealed,
  organizationKey,
  registerSealedStore,
  storageKey,
  storageSeed,
} from "@core/auth/storageKey";
import { getServerUrl } from "@core/config/serverUrl";
import { draftKey } from "@features/chat/chatSerializer";

export interface SendRequest {
  channelId: string;
  content: string;
  rootId?: string;
  replyToId?: string;
  attachmentFileIds?: string[];
  metadata?: Record<string, string>;
  alsoSendToChannel?: boolean;
  clientMessageId?: string;
}
export interface PendingSend {
  userId: string;
  organizationId: string;
  server: string;
  createdAt: string;
  request: SendRequest & { clientMessageId: string };
}
/**
 * Every unsettled send this run of the app knows, by scope and content. One without a row, because
 * the storage key is not open yet or its rows were wiped, is stored once the key opens.
 */
const held = new Map<string, { record: PendingSend; stored: boolean }>();
/** Message ids confirmed or given up. Work that began before must not store or send one again. */
const settled = new Set<string>();
export function isSendSettled(clientMessageId: string): boolean {
  return settled.has(clientMessageId);
}
/** Whether a message of this phone is on its way to the room or thread with that draft key. */
export function isSendWaiting(organizationId: string, key: string): boolean {
  return [...held.values()].some(
    ({ record: { organizationId: own, request } }) =>
      own === organizationId && draftKey(request.channelId, request.rootId) === key,
  );
}
const signedOut = new Set<string>();
const MAX_PENDING_SENDS = 200;
/** A send, and the text on screen, must not wait for a slow server to hand out the seed. */
const KEY_WAIT_MS = 500;
let database: Promise<SQLiteDatabase> | undefined;
function open(): Promise<SQLiteDatabase> {
  if (database) return database;
  const opening = (async () => {
    const db = await openDatabaseAsync("chat-sends.db");
    try {
      await db.execAsync(`PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;
      CREATE TABLE IF NOT EXISTS sends (key TEXT PRIMARY KEY, user_id TEXT NOT NULL,
      organization_id TEXT NOT NULL, server TEXT NOT NULL, client_id TEXT NOT NULL, ciphertext BLOB NOT NULL);
      CREATE INDEX IF NOT EXISTS sends_scope ON sends(user_id, organization_id, server);`);
      return db;
    } catch (error) {
      await db.closeAsync();
      throw error;
    }
  })();
  database = opening;
  void opening.catch(() => {
    if (database === opening) database = undefined;
  });
  return opening;
}

let turn: Promise<unknown> = Promise.resolve();
/** One change at a time, from its encryption to its row, so none lands after the wipe of its key. */
function inTurn<T>(action: () => Promise<T>): Promise<T> {
  const result = turn.then(action);
  turn = result.catch(() => undefined);
  return result;
}

const store = registerSealedStore({
  entry: (userId) => `chat.pending.${userId}`,
  wipe: async (userId) => {
    await (await open()).runAsync("DELETE FROM sends WHERE user_id = ?", userId);
    for (const send of held.values()) if (send.record.userId === userId) send.stored = false;
  },
  wipeOrganization: async (userId, organizationId) => {
    await (
      await open()
    ).runAsync(
      "DELETE FROM sends WHERE user_id = ? AND organization_id = ?",
      userId,
      organizationId,
    );
    for (const send of held.values())
      if (send.record.userId === userId && send.record.organizationId === organizationId)
        send.stored = false;
  },
  reopen: (userId, organizationIds) =>
    inTurn(async () => {
      for (const organizationId of organizationIds)
        await store.wipeOrganization(userId, organizationId);
      await storageKey(store, userId);
      await storeHeld(userId);
    }),
});

/** Accepts sends again after a sign-out of the same user. */
export function resumePendingSends(userId: string): void {
  signedOut.delete(userId);
}
export function sendFingerprint(request: SendRequest): string {
  return JSON.stringify([
    request.channelId,
    request.rootId ?? null,
    request.replyToId ?? null,
    request.content,
    request.attachmentFileIds ?? [],
    Object.entries(request.metadata ?? {}).sort(([a], [b]) => a.localeCompare(b)),
    request.alsoSendToChannel ?? false,
  ]);
}
type StoredSend = { key: string; ciphertext: Uint8Array };
type SendScope = Pick<PendingSend, "userId" | "organizationId">;

async function decrypt(record: SendScope, row: StoredSend): Promise<PendingSend> {
  const encoded = await openSealed(
    store,
    record.userId,
    record.organizationId,
    row.ciphertext,
    encodeUtf8(row.key),
  );
  return JSON.parse(decodeUtf8(fromBase64(encoded))) as PendingSend;
}

/** False when the user's key does not open soon. */
async function openKey(userId: string): Promise<boolean> {
  const opening = storageKey(store, userId);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), KEY_WAIT_MS);
  });
  const ready = await Promise.race([
    opening.then(
      () => true,
      () => false,
    ),
    late,
  ]);
  clearTimeout(timer);
  if (ready) await storeHeld(userId);
  else void opening.then(() => inTurn(() => openKey(userId))).catch(() => undefined);
  return ready;
}

async function storeHeld(userId: string): Promise<void> {
  for (const send of held.values()) {
    if (send.stored || send.record.userId !== userId) continue;
    try {
      await insertSend(send.record);
      send.stored = true;
    } catch (error) {
      console.warn("[chat] pending message could not be stored", error);
    }
  }
}

function heldKey(record: PendingSend): string {
  const { server, userId, organizationId, request } = record;
  return JSON.stringify([server, userId, organizationId, sendFingerprint(request)]);
}

/** Stores the send, or finds the same one already stored. */
async function insertSend(record: PendingSend): Promise<PendingSend> {
  const { userId, organizationId, server, request } = record;
  const storage = await organizationKey(store, userId, organizationId);
  // Hashed with the storage key, so the row key alone does not confirm a guess of the text.
  const hash = await digestStringAsync(
    CryptoDigestAlgorithm.SHA256,
    `${await storage.encoded("hex")}|${sendFingerprint(request)}`,
  );
  const key = JSON.stringify([server, userId, organizationId, hash]);
  const sealed = await aesEncryptAsync(encodeUtf8(JSON.stringify(record)), storage, {
    additionalData: encodeUtf8(key),
  });
  const db = await open();
  const ciphertext = await sealed.combined();
  if (signedOut.has(userId)) throw new Error("Session changed");
  const { changes } = await db.runAsync(
    "INSERT OR IGNORE INTO sends(key, user_id, organization_id, server, client_id, ciphertext) SELECT ?, ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM sends WHERE user_id = ?) < ?",
    key,
    userId,
    organizationId,
    server,
    request.clientMessageId,
    ciphertext,
    userId,
    MAX_PENDING_SENDS,
  );
  // Not read back: the key can be replaced while this turn ends, and the next one stores it again.
  if (changes > 0) return record;
  const row = await db.getFirstAsync<StoredSend>(
    "SELECT key, ciphertext FROM sends WHERE key = ?",
    key,
  );
  if (!row) throw limitReached();
  return { ...(await decrypt(record, row)), server };
}

export function preparePendingSend(
  userId: string,
  organizationId: string,
  request: SendRequest,
): Promise<PendingSend> {
  const created: PendingSend = {
    userId,
    organizationId,
    server: getServerUrl(),
    createdAt: new Date().toISOString(),
    request: { ...request, clientMessageId: request.clientMessageId ?? randomUUID() },
  };
  const key = heldKey(created);
  return inTurn(async () => {
    if (signedOut.has(userId)) throw new Error("Session changed");
    if (settled.has(created.request.clientMessageId))
      throw new Error("This message was already sent or given up");
    const known = held.get(key);
    if (known) return known.record;
    const ready = await openKey(userId);
    if (signedOut.has(userId)) throw new Error("Session changed");
    if (!ready && held.size >= MAX_PENDING_SENDS) throw limitReached();
    const record = ready ? await insertSend(created) : created;
    held.set(key, { record, stored: ready });
    return record;
  });
}
function limitReached(): Error {
  return new Error("Pending message limit reached. Retry or discard pending sends first.");
}
/** Null while the user's key is not open. */
function storedSends(
  userId: string,
  organizationId: string,
  server: string,
): Promise<PendingSend[] | null> {
  return inTurn(async () => {
    if (!(await openKey(userId))) return null;
    const rows = await (
      await open()
    ).getAllAsync<StoredSend>(
      "SELECT key, ciphertext FROM sends WHERE user_id = ? AND organization_id = ? AND server = ? ORDER BY rowid",
      userId,
      organizationId,
      server,
    );
    // One damaged row must not hide the others.
    const read = await Promise.all(
      rows.map((row) => decrypt({ userId, organizationId }, row).catch(() => null)),
    );
    const records = read
      .filter((record) => record !== null)
      .map((record) => ({ ...record, server }));
    if (signedOut.has(userId)) return [];
    const unsettled = records.filter((record) => !settled.has(record.request.clientMessageId));
    for (const record of unsettled) held.set(heldKey(record), { record, stored: true });
    return unsettled;
  });
}

export async function pendingSends(userId: string, organizationId: string): Promise<PendingSend[]> {
  const server = getServerUrl();
  // Waited for outside the turn, so a message sent meanwhile does not wait for the server too. The
  // key itself opens only in a turn, since that can wipe the rows a send is about to join.
  const seedIsHere = () =>
    storageSeed(userId).then(
      () => true,
      () => false,
    );
  const loaded = await seedIsHere();
  let stored = await storedSends(userId, organizationId, server);
  // Another check of the seed can hold the key for longer than a turn waits.
  if (!stored && loaded && (await seedIsHere()))
    stored = await storedSends(userId, organizationId, server);
  const waiting = [...held.values()]
    .filter(
      ({ record, stored: hasRow }) =>
        !hasRow && record.userId === userId && record.organizationId === organizationId,
    )
    .map(({ record }) => record);
  return [...(stored ?? []), ...waiting];
}
export async function forgetPendingSend(record: PendingSend): Promise<void> {
  const { userId, organizationId, request } = record;
  settled.add(request.clientMessageId);
  dropHeld((other) => other.request.clientMessageId === request.clientMessageId);
  await inTurn(async () => {
    // By message id, not by row key: the key an earlier version gave the same send differs.
    await (
      await open()
    ).runAsync(
      "DELETE FROM sends WHERE user_id = ? AND organization_id = ? AND client_id = ?",
      userId,
      organizationId,
      request.clientMessageId,
    );
  });
}
function dropHeld(covers: (record: PendingSend) => boolean): void {
  for (const [key, { record }] of held) {
    if (!covers(record)) continue;
    settled.add(record.request.clientMessageId);
    held.delete(key);
  }
}
/** Without an organization this is a sign-out: nothing is accepted until the user is back. */
export async function clearPendingSends(userId: string, organizationId?: string): Promise<void> {
  if (!organizationId) signedOut.add(userId);
  const server = getServerUrl();
  await inTurn(async () => {
    dropHeld(
      (record) =>
        record.userId === userId && (!organizationId || record.organizationId === organizationId),
    );
    if (organizationId) {
      await (
        await open()
      ).runAsync(
        "DELETE FROM sends WHERE user_id = ? AND organization_id = ? AND server = ?",
        userId,
        organizationId,
        server,
      );
      return;
    }
    await discardStorageKey(store, userId);
    await store.wipe(userId, true);
  });
}

export async function pendingSendOrganizations(userId: string): Promise<string[]> {
  const rows = await (
    await open()
  ).getAllAsync<{ organization_id: string }>(
    "SELECT DISTINCT organization_id FROM sends WHERE user_id = ? AND server = ?",
    userId,
    getServerUrl(),
  );
  const waiting = [...held.values()].filter(
    ({ record, stored }) => !stored && record.userId === userId,
  );
  return [
    ...new Set([
      ...rows.map((row) => row.organization_id),
      ...waiting.map(({ record }) => record.organizationId),
    ]),
  ];
}
