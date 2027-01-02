import { aesEncryptAsync } from "expo-crypto";
import { deleteDatabaseAsync, openDatabaseAsync, type SQLiteDatabase } from "expo-sqlite";
import { fromBase64 } from "@core/base64";
import { encodeUtf8 } from "lib0/string";
import {
  discardStorageKey,
  openSealed,
  organizationKey,
  registerSealedStore,
  storageKey,
} from "@core/auth/storageKey";
import { clearChunkedDrafts } from "@shared/realtime/chunkedDrafts";

const databases = new Map<string, Promise<SQLiteDatabase>>();
const turns = new Map<string, Promise<unknown>>();

export interface EncryptedDraftRecord {
  id: string;
  generation: string;
  ciphertext: Uint8Array;
}

/** One own update kept until a checkpoint covers it. */
export interface UpdateRecord {
  updateId: string;
  generation: string;
  editedAt: number;
}

export type UpdateRecordWrite =
  | { kind: "put"; record: UpdateRecord; update: Uint8Array }
  | { kind: "delete"; updateId: string };

export function draftUser(key: string): string {
  const user = key.split(".")[1];
  if (!user || !/^[a-zA-Z0-9-]+$/.test(user)) throw new Error("Invalid draft user scope");
  return user;
}

function databaseName(user: string): string {
  if (!/^[a-zA-Z0-9-]+$/.test(user)) throw new Error("Invalid draft user scope");
  return `realtime-${user}.db`;
}

function database(user: string): Promise<SQLiteDatabase> {
  const existing = databases.get(user);
  if (existing) return existing;
  const opening = (async () => {
    const db = await openDatabaseAsync(databaseName(user));
    try {
      await db.execAsync(`
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = FULL;
        CREATE TABLE IF NOT EXISTS drafts (
          document TEXT NOT NULL, id TEXT NOT NULL, generation TEXT NOT NULL,
          ciphertext BLOB NOT NULL, PRIMARY KEY (document, id)
        );
        CREATE TABLE IF NOT EXISTS updates (
          document TEXT NOT NULL, update_id TEXT NOT NULL, generation TEXT NOT NULL,
          edited_at INTEGER NOT NULL, ciphertext BLOB NOT NULL,
          PRIMARY KEY (document, update_id)
        );
      `);
      return db;
    } catch (error) {
      await db.closeAsync();
      throw error;
    }
  })();
  databases.set(user, opening);
  void opening.catch(() => databases.delete(user));
  return opening;
}

/**
 * One write per user at a time, from its encryption to its commit. A wipe takes its turn too, so no
 * row lands under a key that is already gone, and transactions on different docs never collide.
 */
function inTurn<T>(user: string, action: () => Promise<T>): Promise<T> {
  const result = (turns.get(user) ?? Promise.resolve()).catch(() => {}).then(action);
  turns.set(user, result);
  void result
    .finally(() => {
      if (turns.get(user) === result) turns.delete(user);
    })
    .catch(() => {});
  return result;
}

const store = registerSealedStore({
  entry: (user) => `realtime.key.${user}`,
  wipe: async (user, replaced) => {
    const db = await database(user);
    await db.execAsync("DELETE FROM drafts; DELETE FROM updates;");
    // Without a key so far they still wait to be moved under the first one.
    if (replaced) await clearChunkedDrafts(user);
  },
  wipeOrganization: async (user, organizationId) => {
    const db = await database(user);
    const documents = `realtime.${user}.${organizationId}.`;
    for (const table of ["drafts", "updates"])
      await db.runAsync(
        `DELETE FROM ${table} WHERE substr(document, 1, ?) = ?`,
        documents.length,
        documents,
      );
    await clearChunkedDrafts(user, organizationId);
  },
  reopen: (user, organizationIds) =>
    inTurn(user, async () => {
      for (const organizationId of organizationIds)
        await store.wipeOrganization(user, organizationId);
      await storageKey(store, user);
    }),
});

/** Runs inside the caller's turn. */
function sealingKey(key: string) {
  return organizationKey(store, draftUser(key), key.split(".")[2]);
}

function open(key: string, ciphertext: Uint8Array, additionalData: Uint8Array): Promise<string> {
  const user = draftUser(key);
  return inTurn(user, () => openSealed(store, user, key.split(".")[2], ciphertext, additionalData));
}

function additionalData(key: string, record: Pick<EncryptedDraftRecord, "id" | "generation">) {
  return encodeUtf8(JSON.stringify([key, record.id, record.generation]));
}

/**
 * Rejects while the key cannot be opened. A caller that reads rows asks first, or a server that did
 * not answer would look like rows that are damaged.
 */
export async function openDraftKey(key: string): Promise<void> {
  const user = draftUser(key);
  await inTurn(user, () => storageKey(store, user));
}

export async function encryptedDraftRecords(key: string): Promise<EncryptedDraftRecord[]> {
  const db = await database(draftUser(key));
  return db.getAllAsync<EncryptedDraftRecord>(
    "SELECT id, generation, ciphertext FROM drafts WHERE document = ? ORDER BY rowid",
    key,
  );
}

export async function decryptDraft(key: string, record: EncryptedDraftRecord): Promise<string> {
  return open(key, record.ciphertext, additionalData(key, record));
}

/** Runs inside the caller's turn. */
async function transaction(
  user: string,
  action: (db: SQLiteDatabase) => Promise<void>,
): Promise<void> {
  await (await database(user)).withExclusiveTransactionAsync(action);
}

export async function replaceEncryptedDraft(
  key: string,
  record: { id: string; generation: string },
  update: Uint8Array,
  replaced: string[],
): Promise<void> {
  const user = draftUser(key);
  await inTurn(user, async () => {
    const sealed = await aesEncryptAsync(update, await sealingKey(key), {
      additionalData: additionalData(key, record),
    });
    const ciphertext = await sealed.combined();
    await transaction(user, async (db) => {
      await db.runAsync(
        "INSERT OR REPLACE INTO drafts (document, id, generation, ciphertext) VALUES (?, ?, ?, ?)",
        key,
        record.id,
        record.generation,
        ciphertext,
      );
      for (const id of replaced)
        await db.runAsync("DELETE FROM drafts WHERE document = ? AND id = ?", key, id);
    });
  });
}

export async function deleteEncryptedDrafts(key: string, ids: string[]): Promise<void> {
  if (!ids.length) return;
  const user = draftUser(key);
  await inTurn(user, () =>
    transaction(user, async (db) => {
      for (const id of ids)
        await db.runAsync("DELETE FROM drafts WHERE document = ? AND id = ?", key, id);
    }),
  );
}

export async function listEncryptedDraftKeys(user: string): Promise<string[]> {
  const db = await database(user);
  const rows = await db.getAllAsync<{ document: string }>(
    "SELECT document FROM drafts UNION SELECT document FROM updates",
  );
  return rows.map((row) => row.document);
}

// The tag keeps an update ciphertext from authenticating as a draft row, and the reverse.
function updateData(key: string, updateId: string, generation: string) {
  return encodeUtf8(JSON.stringify(["update", key, updateId, generation]));
}

export async function updateRecords(
  key: string,
): Promise<(UpdateRecord & { ciphertext: Uint8Array })[]> {
  const db = await database(draftUser(key));
  return db.getAllAsync<UpdateRecord & { ciphertext: Uint8Array }>(
    `SELECT update_id AS updateId, generation, edited_at AS editedAt, ciphertext
     FROM updates WHERE document = ? ORDER BY edited_at, rowid`,
    key,
  );
}

export async function decryptUpdate(
  key: string,
  record: UpdateRecord & { ciphertext: Uint8Array },
): Promise<Uint8Array> {
  const bound = updateData(key, record.updateId, record.generation);
  return fromBase64(await open(key, record.ciphertext, bound));
}

/** Applies one document's coverage changes atomically; a failed batch changes no row. */
export async function writeUpdateRecords(
  key: string,
  writes: readonly UpdateRecordWrite[],
): Promise<void> {
  const user = draftUser(key);
  await inTurn(user, async () => {
    const sealed = new Map<string, Uint8Array>();
    for (const write of writes) {
      if (write.kind !== "put") continue;
      const { updateId, generation } = write.record;
      const data = await aesEncryptAsync(write.update, await sealingKey(key), {
        additionalData: updateData(key, updateId, generation),
      });
      sealed.set(updateId, await data.combined());
    }
    await transaction(user, async (db) => {
      for (const write of writes) {
        if (write.kind === "delete") {
          await db.runAsync(
            "DELETE FROM updates WHERE document = ? AND update_id = ?",
            key,
            write.updateId,
          );
        } else {
          const { updateId, generation, editedAt } = write.record;
          // The bytes behind an update id never change, so a stored row keeps its ciphertext.
          await db.runAsync(
            `INSERT INTO updates (document, update_id, generation, edited_at, ciphertext)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT (document, update_id) DO NOTHING`,
            key,
            updateId,
            generation,
            editedAt,
            sealed.get(updateId)!,
          );
        }
      }
    });
  });
}

export async function deleteUpdateRecords(key: string, generation: string): Promise<void> {
  const user = draftUser(key);
  await inTurn(user, () =>
    transaction(user, async (db) => {
      await db.runAsync(
        "DELETE FROM updates WHERE document = ? AND generation = ?",
        key,
        generation,
      );
    }),
  );
}

/** The key goes first: a wipe cut short then leaves only rows nobody can read. */
export function clearEncryptedDrafts(user: string): Promise<void> {
  return inTurn(user, async () => {
    await discardStorageKey(store, user);
    const db = await database(user);
    await db.closeAsync();
    databases.delete(user);
    await deleteDatabaseAsync(databaseName(user));
  });
}
