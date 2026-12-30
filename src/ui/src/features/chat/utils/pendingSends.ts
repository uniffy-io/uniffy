import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import { randomUUID } from "@/shared/utils/uuid";
import {
  decryptFromStorage,
  encryptForStorage,
  fingerprintForStorage,
  isStorageEncryptionReady,
  registerEncryptedDatabase,
  rekeyCovers,
  ENCRYPTION_READY_EVENT,
  ENCRYPTION_TEARDOWN_EVENT,
  ENCRYPTION_REKEY_EVENT,
} from "@/shared/crypto/storageEncryption";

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
  createdAt: string;
  request: SendRequest & { clientMessageId: string };
}
interface PendingDatabase extends DBSchema {
  sends: {
    key: string;
    value: { key: string; scope: string; userId: string; ciphertext: ArrayBuffer };
    indexes: { scope: string; userId: string };
  };
}
interface HeldSend {
  record: PendingSend;
  /** The row that holds it, or null while there is none the current key opens. */
  row: string | null;
}
/**
 * Every unsettled send this tab knows, by scope and content. One without a row, because the key is
 * not here yet or a wipe took the row, is stored when a key arrives. On plain HTTP none does.
 */
const held = new Map<string, HeldSend>();
/** Message ids settled or given up. Work that began before must not bring one back or send it. */
const settled = new Set<string>();
/** True once the message was confirmed or given up, in this tab or another one. */
export function isSendSettled(clientMessageId: string): boolean {
  return settled.has(clientMessageId);
}
const MAX_PENDING_SENDS = 200;
let teardowns = 0;
let rekeys = 0;
if (typeof window !== "undefined") {
  window.addEventListener(ENCRYPTION_TEARDOWN_EVENT, () => {
    teardowns++;
    held.clear();
  });
  window.addEventListener(ENCRYPTION_READY_EVENT, () => void storeHeld());
  window.addEventListener(ENCRYPTION_REKEY_EVENT, (event) => {
    rekeys++;
    // A row this tab wrote just before the key changed can still sit there, unreadable.
    for (const send of held.values()) {
      if (!rekeyCovers(event, send.record.organizationId)) continue;
      if (send.row) void deleteRow(send.row).catch(() => undefined);
      send.row = null;
    }
    void storeHeld();
  });
}
/** Tells the other tabs what was settled or given up here, or one of them would store it again. */
type HeldMessage =
  | { type: "FORGET"; clientMessageId: string }
  | { type: "CLEAR"; userId: string; organizationId?: string };
const channel =
  typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("uniffy-chat-sends");
if (channel) {
  channel.onmessage = ({ data }: MessageEvent<HeldMessage>) => {
    if (data.type === "CLEAR") clearHeld(data.userId, data.organizationId);
    else settle(data.clientMessageId);
  };
}
const generations = new Map<string, number>();
const generation = (userId: string, organizationId: string) =>
  `${generations.get(userId) ?? 0}:${generations.get(`${userId}:${organizationId}`) ?? 0}`;
const DATABASE = "uniffy-chat-sends";
let database: Promise<IDBPDatabase<PendingDatabase>> | undefined;
registerEncryptedDatabase(
  DATABASE,
  async () => {
    const opened = database;
    database = undefined;
    (await opened?.catch(() => undefined))?.close();
  },
  deleteRows,
);
function open() {
  if (!database) {
    database = openDB<PendingDatabase>(DATABASE, 1, {
      upgrade(db) {
        const store = db.createObjectStore("sends", { keyPath: "key" });
        store.createIndex("scope", "scope");
        store.createIndex("userId", "userId");
      },
      blocking() {
        void database?.then((db) => db.close());
        database = undefined;
      },
      terminated() {
        database = undefined;
      },
    });
    void database.catch(() => {
      database = undefined;
    });
  }
  return database;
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
function limitReached(): Error {
  return new Error("Pending message limit reached. Retry or discard pending sends first.");
}
function heldKey({ userId, organizationId, request }: PendingSend): string {
  return JSON.stringify([userId, organizationId, sendFingerprint(request)]);
}
function dropHeld(covers: (record: PendingSend) => boolean): void {
  for (const [key, { record }] of held) {
    if (!covers(record)) continue;
    settled.add(record.request.clientMessageId);
    held.delete(key);
  }
}
function settle(clientMessageId: string): void {
  settled.add(clientMessageId);
  dropHeld((record) => record.request.clientMessageId === clientMessageId);
}
function clearHeld(userId: string, organizationId?: string): void {
  dropHeld(
    (record) =>
      record.userId === userId && (!organizationId || record.organizationId === organizationId),
  );
  const scope = organizationId ? `${userId}:${organizationId}` : userId;
  generations.set(scope, (generations.get(scope) ?? 0) + 1);
}
async function deleteRow(key: string): Promise<void> {
  await (await open()).delete("sends", key);
}
/** Tells whether the session a write began in still runs. */
function watchSession(userId: string, organizationId: string): () => boolean {
  const epoch = generation(userId, organizationId);
  const teardownsBefore = teardowns;
  return () => generation(userId, organizationId) === epoch && teardowns === teardownsBefore;
}

/**
 * Stores the send, or finds the same one already stored. Null when the stores were wiped meanwhile,
 * since its ciphertext then belongs to the old key.
 */
async function storeSend(record: PendingSend, isCurrent: () => boolean): Promise<HeldSend | null> {
  const rekeysBefore = rekeys;
  const { userId, organizationId, request } = record;
  const scope = `${userId}:${organizationId}`;
  const key = `${scope}:${await fingerprintForStorage(organizationId, sendFingerprint(request))}`;
  const aad = new TextEncoder().encode(key);
  const ciphertext = await encryptForStorage(organizationId, record, aad);
  const db = await open();
  if (!isCurrent()) throw new Error("Session changed");
  if (rekeys !== rekeysBefore) return null;
  const tx = db.transaction("sends", "readwrite");
  const existing = await tx.store.get(key);
  if (!existing && (await tx.store.index("userId").count(userId)) >= MAX_PENDING_SENDS) {
    await tx.done;
    throw limitReached();
  }
  if (!existing) await tx.store.put({ key, scope, userId, ciphertext });
  await tx.done;
  if (!existing) return { record, row: key };
  return {
    record: await decryptFromStorage<PendingSend>(organizationId, existing.ciphertext, aad),
    row: key,
  };
}

async function storeHeld(): Promise<void> {
  for (const [key, send] of [...held]) {
    if (send.row || !isStorageEncryptionReady()) continue;
    const { userId, organizationId } = send.record;
    try {
      const stored = await storeSend(send.record, watchSession(userId, organizationId));
      if (!stored?.row) continue;
      if (held.get(key) === send) send.row = stored.row;
      // It was settled while its row was on the way.
      else if (!held.has(key)) await deleteRow(stored.row);
    } catch (error) {
      console.warn("[chat] pending message could not be stored", error);
    }
  }
}

export async function preparePendingSend(
  userId: string,
  organizationId: string,
  request: SendRequest,
): Promise<PendingSend> {
  const record: PendingSend = {
    userId,
    organizationId,
    createdAt: new Date().toISOString(),
    request: { ...request, clientMessageId: request.clientMessageId ?? randomUUID() },
  };
  if (settled.has(record.request.clientMessageId))
    throw new Error("This message was already sent or given up");
  const key = heldKey(record);
  const waiting = held.get(key);
  // A stored one is looked up again, since another tab may have settled it.
  if (waiting && !waiting.row) return waiting.record;
  const isCurrent = watchSession(userId, organizationId);
  while (isStorageEncryptionReady()) {
    try {
      const stored = await storeSend(record, isCurrent);
      if (!stored) continue;
      held.set(key, stored);
      return stored.record;
    } catch (error) {
      if (!isCurrent()) throw new Error("Session changed", { cause: error });
      // A wipe took the key away on the way here; the message still goes out.
      if (isStorageEncryptionReady()) throw error;
    }
  }
  if ([...held.values()].filter((send) => !send.row).length >= MAX_PENDING_SENDS)
    throw limitReached();
  held.set(key, { record, row: null });
  return record;
}
type StoredSend = PendingDatabase["sends"]["value"];
/** Rows the current key opens. One that outlived its key can never be sent, so it counts as gone. */
async function readable(rows: StoredSend[]): Promise<{ record: PendingSend; row: string }[]> {
  const opened = await Promise.all(
    rows.map(async (row) => {
      const aad = new TextEncoder().encode(row.key);
      const organizationId = row.scope.slice(row.userId.length + 1);
      const record = await decryptFromStorage<PendingSend>(
        organizationId,
        row.ciphertext,
        aad,
      ).catch(() => null);
      return record && { record, row: row.key };
    }),
  );
  return opened.filter((send) => send !== null);
}
export async function pendingSends(userId: string, organizationId: string): Promise<PendingSend[]> {
  const isCurrent = watchSession(userId, organizationId);
  const stored: PendingSend[] = [];
  if (isStorageEncryptionReady()) {
    const scope = `${userId}:${organizationId}`;
    const rows = await readable(await (await open()).getAllFromIndex("sends", "scope", scope));
    if (!isCurrent()) return [];
    for (const send of rows) {
      if (settled.has(send.record.request.clientMessageId)) continue;
      held.set(heldKey(send.record), send);
      stored.push(send.record);
    }
  }
  const ready = isStorageEncryptionReady();
  const waiting = [...held.values()].filter(
    ({ record, row }) =>
      !(ready && row) &&
      !stored.includes(record) &&
      record.userId === userId &&
      record.organizationId === organizationId,
  );
  return [...stored, ...waiting.map(({ record }) => record)];
}
export async function forgetPendingSend(record: PendingSend): Promise<void> {
  const { clientMessageId } = record.request;
  settle(clientMessageId);
  channel?.postMessage({ type: "FORGET", clientMessageId } satisfies HeldMessage);
  if (!isStorageEncryptionReady()) return;
  const db = await open();
  const scope = `${record.userId}:${record.organizationId}`;
  for (const row of await db.getAllFromIndex("sends", "scope", scope)) {
    // By message id, not by row key: the key an earlier version gave the same send differs.
    const [stored] = await readable([row]);
    if (stored?.record.request.clientMessageId !== clientMessageId) continue;
    const tx = db.transaction("sends", "readwrite");
    const latest = await tx.store.get(row.key);
    const bytes = new Uint8Array(row.ciphertext);
    if (
      latest &&
      latest.ciphertext.byteLength === bytes.byteLength &&
      new Uint8Array(latest.ciphertext).every((value, index) => value === bytes[index])
    )
      await tx.store.delete(row.key);
    await tx.done;
  }
}
export async function clearPendingSends(userId: string, organizationId?: string): Promise<void> {
  clearHeld(userId, organizationId);
  channel?.postMessage({ type: "CLEAR", userId, organizationId } satisfies HeldMessage);
  await deleteRows(userId, organizationId);
}

async function deleteRows(userId: string, organizationId?: string): Promise<void> {
  const db = await open();
  const tx = db.transaction("sends", "readwrite");
  const keys = organizationId
    ? await tx.store.index("scope").getAllKeys(`${userId}:${organizationId}`)
    : await tx.store.index("userId").getAllKeys(userId);
  await Promise.all(keys.map((key) => tx.store.delete(key)));
  await tx.done;
}

export async function pendingSendOrganizations(userId: string): Promise<string[]> {
  const rows = await (await open()).getAllFromIndex("sends", "userId", userId);
  // Before the key is here every row may still be readable, so all of them count.
  const stored = isStorageEncryptionReady()
    ? (await readable(rows)).map(({ record }) => record.organizationId)
    : rows.map((row) => row.scope.slice(userId.length + 1));
  const waiting = [...held.values()]
    .filter(({ record, row }) => !row && record.userId === userId)
    .map(({ record }) => record.organizationId);
  return [...new Set([...stored, ...waiting])];
}
