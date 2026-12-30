/**
 * Small JSON values that name a person's content, kept in the browser as ciphertext only. Over
 * plain HTTP there is no Web Crypto and nothing is stored, so callers keep the value for the tab.
 */

import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import {
  decryptFromStorage,
  encryptForStorage,
  ENCRYPTION_READY_EVENT,
  ENCRYPTION_REKEY_EVENT,
  ENCRYPTION_TEARDOWN_EVENT,
  isStorageEncryptionReady,
  registerEncryptedDatabase,
  rekeyCovers,
} from "@/shared/crypto/storageEncryption";
import { randomUUID } from "@/shared/utils/uuid";

export interface SealedScope {
  userId: string;
  organizationId: string;
}

interface SealedRow {
  key: string;
  organization: string;
  userId: string;
  /** Changes with every write, so a tab notices that another one wrote after it read. */
  revision: string;
  data: ArrayBuffer;
}

interface SealedDatabase extends DBSchema {
  values: {
    key: string;
    value: SealedRow;
    indexes: { organization: string; userId: string };
  };
}

/** A store that holds sealed values in memory follows what happens to the ones on the device. */
export interface SealedCopy {
  /** The key arrived, so what waited for it can be read and stored. */
  onKey(): void;
  /**
   * The device lost the values of the scopes `covers` accepts. A copy stores again what must not get
   * lost and drops the rest.
   */
  onWipe?(covers: (scope: SealedScope) => boolean): void;
  /** Values of the scopes `covers` accepts leave memory too. */
  onForget(covers: (scope: SealedScope) => boolean): void;
}

const DATABASE = "uniffy-sealed-values";

const queues = new Map<string, Promise<unknown>>();
const clears = new Map<string, number>();
const copies = new Set<SealedCopy>();
let database: Promise<IDBPDatabase<SealedDatabase>> | undefined;
let wipes = 0;

export const sealedScopeKey = ({ userId, organizationId }: SealedScope): string =>
  `${userId}:${organizationId}`;
const rowKey = (name: string, scope: SealedScope) => `${sealedScopeKey(scope)}:${name}`;
/** Binds a value to its name, user and organization; a row copied elsewhere fails to decrypt. */
const additionalData = (key: string) => new TextEncoder().encode(`uniffy-sealed-values|${key}`);

/** Runs before the database is deleted, here or by another tab, so a write under way is dropped. */
async function closeDatabase(): Promise<void> {
  const open = database;
  database = undefined;
  wipes += 1;
  (await open?.catch(() => undefined))?.close();
}

registerEncryptedDatabase(DATABASE, closeDatabase, deleteRows);

function openDatabase(): Promise<IDBPDatabase<SealedDatabase>> {
  database ??= openDB<SealedDatabase>(DATABASE, 1, {
    upgrade(db) {
      const values = db.createObjectStore("values", { keyPath: "key" });
      values.createIndex("organization", "organization");
      values.createIndex("userId", "userId");
    },
    blocking() {
      void closeDatabase();
    },
    terminated() {
      database = undefined;
    },
  }).catch((error: unknown) => {
    database = undefined;
    throw error;
  });
  return database;
}

function isSupported(): boolean {
  return typeof indexedDB !== "undefined" && Boolean(globalThis.crypto?.subtle);
}

/** Counts what removed the values of a scope, so a write that was under way when one ran is dropped. */
function clearCount(scope: SealedScope): string {
  return [wipes, clears.get(scope.userId) ?? 0, clears.get(sealedScopeKey(scope)) ?? 0].join(":");
}

/** One task at a time per value, in the order asked for. */
function inOrder<T>(key: string, work: () => Promise<T>): Promise<T> {
  const next = (queues.get(key) ?? Promise.resolve()).then(work);
  const settled = next.catch(() => undefined);
  queues.set(key, settled);
  void settled.then(() => {
    if (queues.get(key) === settled) queues.delete(key);
  });
  return next;
}

function warn(action: string, error: unknown): void {
  console.warn(`[storage] sealed value ${action} failed`, error);
}

/** Null for a row that fails to decrypt: under another key or scope it is as good as missing. */
async function unseal<T>(
  row: SealedRow | undefined,
  key: string,
  { organizationId }: SealedScope,
): Promise<T | null> {
  if (!row) return null;
  try {
    return await decryptFromStorage<T>(organizationId, row.data, additionalData(key));
  } catch {
    return null;
  }
}

/** The stored value, or null when there is none this session can read. */
export async function readSealedValue<T>(name: string, scope: SealedScope): Promise<T | null> {
  if (!isSupported() || !isStorageEncryptionReady()) return null;
  const key = rowKey(name, scope);
  return inOrder(key, async () => {
    try {
      const db = await openDatabase();
      return await unseal<T>(await db.get("values", key), key, scope);
    } catch (error) {
      warn("read", error);
      return null;
    }
  });
}

/**
 * Replaces a value with what `change` makes of the stored one, so tabs that write the same value
 * build on each other. `change` can run again when another tab wrote first. Null removes the value,
 * and the stored one handed back leaves it alone. Resolves with what the device holds now, or
 * undefined when nothing could be stored.
 */
export async function updateSealedValue<T>(
  name: string,
  scope: SealedScope,
  change: (stored: T | null) => T | null,
): Promise<T | null | undefined> {
  if (!isSupported() || !isStorageEncryptionReady()) return undefined;
  const clearedBefore = clearCount(scope);
  const key = rowKey(name, scope);
  return inOrder(key, async () => {
    try {
      for (;;) {
        const read = await (await openDatabase()).get("values", key);
        const stored = await unseal<T>(read, key, scope);
        const next = change(stored);
        if (next === stored) return stored;
        const data =
          next === null
            ? null
            : await encryptForStorage(scope.organizationId, next, additionalData(key));
        const db = await openDatabase();
        if (clearCount(scope) !== clearedBefore || !isStorageEncryptionReady()) return undefined;

        const tx = db.transaction("values", "readwrite");
        const held = await tx.store.get(key);
        if (held?.revision === read?.revision) {
          const { userId } = scope;
          await Promise.all([
            data
              ? tx.store.put({
                  key,
                  organization: sealedScopeKey(scope),
                  userId,
                  revision: randomUUID(),
                  data,
                })
              : tx.store.delete(key),
            tx.done,
          ]);
          return next;
        }
        await tx.done;
      }
    } catch (error) {
      // A key that went away meanwhile is no fault.
      if (isStorageEncryptionReady()) warn("write", error);
      return undefined;
    }
  });
}

/** False when nothing could be stored, so the caller still holds the only copy. */
export async function writeSealedValue<T>(
  name: string,
  scope: SealedScope,
  value: T,
): Promise<boolean> {
  return (await updateSealedValue<T>(name, scope, () => value)) !== undefined;
}

export async function deleteSealedValue(name: string, scope: SealedScope): Promise<boolean> {
  if (!isSupported()) return false;
  const key = rowKey(name, scope);
  return inOrder(key, async () => {
    try {
      await (await openDatabase()).delete("values", key);
      return true;
    } catch (error) {
      warn("delete", error);
      return false;
    }
  });
}

/** Everything the user has on this device, or one organization of it, in memory as well. */
export async function clearSealedValues(userId: string, organizationId?: string): Promise<void> {
  const covers = (scope: SealedScope) =>
    scope.userId === userId && (!organizationId || scope.organizationId === organizationId);
  for (const copy of copies) copy.onForget(covers);
  if (!isSupported()) return;
  await deleteRows(userId, organizationId).catch((error) => warn("clear", error));
}

async function deleteRows(userId: string, organizationId?: string): Promise<void> {
  const cleared = organizationId ? sealedScopeKey({ userId, organizationId }) : userId;
  clears.set(cleared, (clears.get(cleared) ?? 0) + 1);
  const tx = (await openDatabase()).transaction("values", "readwrite");
  const keys = organizationId
    ? await tx.store.index("organization").getAllKeys(cleared)
    : await tx.store.index("userId").getAllKeys(cleared);
  await Promise.all([...keys.map((key) => tx.store.delete(key)), tx.done]);
}

/** The key arrives shortly after sign in, so a store loads at will and again from `onKey`. */
export function followSealedValues(copy: SealedCopy): void {
  copies.add(copy);
}

if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  window.addEventListener(ENCRYPTION_READY_EVENT, () => {
    for (const copy of copies) copy.onKey();
  });
  window.addEventListener(ENCRYPTION_REKEY_EVENT, (event) => {
    for (const copy of copies)
      copy.onWipe?.(({ organizationId }) => rekeyCovers(event, organizationId));
  });
  window.addEventListener(ENCRYPTION_TEARDOWN_EVENT, () => {
    for (const copy of copies) copy.onForget(() => true);
  });
}
