/**
 * Uploads and recording parts that survive a reload. Plain columns serve queries and ownership
 * checks only; what describes a file and its bytes rest encrypted.
 */

import { openDB, type IDBPDatabase, type IDBPObjectStore } from "idb";
import { getUploadScope, sameUploadScope } from "@/features/files/upload/uploadScope";
import type { UploadRecord, UploadScope } from "@/features/files/upload/uploadTypes";
import {
  decryptBytesFromStorage,
  decryptFromStorage,
  encryptBytesForStorage,
  encryptForStorage,
  isStorageEncryptionReady,
  registerEncryptedDatabase,
} from "@/shared/crypto/storageEncryption";

const DB_NAME = "uniffy-uploads";
const DB_VERSION = 3;
const RECORDS_STORE = "records";
const BLOBS_STORE = "blobs";
const CHUNKS_STORE = "chunks";

const TERMINAL_STATUSES: ReadonlySet<UploadRecord["status"]> = new Set([
  "completed",
  "failed",
  "cancelled",
]);

/** Owner stamp on every stored row. A row without a userId is never resumed. */
export interface StoredRowOwner {
  userId?: string;
  organizationId?: string;
}

type UploadOwner = Pick<UploadRecord, "id" | "userId" | "organizationId">;

/** What a stored upload tells without the key. */
export type StoredUpload = UploadOwner &
  Pick<UploadRecord, "ownerTabId" | "status" | "createdAt" | "uploadId">;

type UploadDetails = Omit<UploadRecord, keyof StoredUpload>;

interface RecordRow extends StoredUpload {
  /** The sealed `UploadDetails`, bound to the owner and id like the file bytes. */
  data: ArrayBuffer;
}

interface BlobRow extends UploadOwner {
  /** [12-byte IV | AES-GCM ciphertext] bound to the owner and id. */
  data: ArrayBuffer;
}

const uploadAdditionalData = (kind: "upload" | "upload-record", owner: UploadOwner) =>
  new TextEncoder().encode(`uniffy-${kind}-v1|${owner.userId}|${owner.organizationId}|${owner.id}`);

/** An interrupted recording has no other copy, so its encrypted parts stay, without extra columns. */
async function keepSealedChunks(
  chunks: IDBPObjectStore<unknown, string[], typeof CHUNKS_STORE, "versionchange">,
): Promise<void> {
  let cursor = await chunks.openCursor();
  while (cursor) {
    const { key, uploadId, userId, organizationId, partNumber, data, createdAt } =
      cursor.value as Partial<ChunkRow>;
    if (data instanceof ArrayBuffer) {
      await cursor.update({ key, uploadId, userId, organizationId, partNumber, data, createdAt });
    } else {
      await cursor.delete();
    }
    cursor = await cursor.continue();
  }
}

let dbPromise: Promise<IDBPDatabase | null> | null = null;

export async function openUploadDatabase(): Promise<IDBPDatabase | null> {
  if (typeof indexedDB === "undefined") return null;
  if (dbPromise) return dbPromise;
  dbPromise = openDB(DB_NAME, DB_VERSION, {
    blocking() {
      void closeUploadDatabase();
    },
    async upgrade(db, _from, _to, tx) {
      // Records and blobs of another version have another shape, so none is carried over.
      for (const name of [RECORDS_STORE, BLOBS_STORE]) {
        if (db.objectStoreNames.contains(name)) db.deleteObjectStore(name);
        db.createObjectStore(name, { keyPath: "id" });
      }
      if (db.objectStoreNames.contains(CHUNKS_STORE)) {
        await keepSealedChunks(tx.objectStore(CHUNKS_STORE));
      } else {
        const chunks = db.createObjectStore(CHUNKS_STORE, { keyPath: "key" });
        chunks.createIndex("uploadId", "uploadId", { unique: false });
      }
    },
  }).catch((err) => {
    // Private browsing / disabled storage. Caller treats `null` as no persistence.
    console.warn("[uploads] IndexedDB unavailable for upload store", err);
    return null;
  });
  return dbPromise;
}

// Encryption must finish in write order, including deletion after upload or cancellation.
const rowWrites = new Map<string, Promise<void>>();

function serializeWrite<T>(rows: string, write: () => Promise<T>): Promise<T> {
  const result = (rowWrites.get(rows) ?? Promise.resolve()).then(write);
  const settled = result.then(
    () => {},
    () => {},
  );
  rowWrites.set(rows, settled);
  void settled.then(() => {
    if (rowWrites.get(rows) === settled) rowWrites.delete(rows);
  });
  return result;
}

const recordWrites = (id: string) => `${RECORDS_STORE}:${id}`;
const blobWrites = (id: string) => `${BLOBS_STORE}:${id}`;
const chunkWrites = (uploadId: string) => `${CHUNKS_STORE}:${uploadId}`;

/** False (no account, no key, db unavailable or quota) means the upload cannot resume. */
export async function putRecord(record: UploadRecord): Promise<boolean> {
  if (!record.userId || !isStorageEncryptionReady()) return false;
  const { id, userId, organizationId, ownerTabId, status, createdAt, uploadId, ...details } =
    record;
  return serializeWrite(recordWrites(id), async () => {
    const db = await openUploadDatabase();
    if (!db || !isStorageEncryptionReady()) return false;
    try {
      const data = await encryptForStorage(
        organizationId,
        details satisfies UploadDetails,
        uploadAdditionalData("upload-record", record),
      );
      const row: RecordRow = {
        id,
        userId,
        organizationId,
        ownerTabId,
        status,
        createdAt,
        uploadId,
        data,
      };
      await db.put(RECORDS_STORE, row);
      return true;
    } catch (err) {
      console.warn("[uploads] IndexedDB put record failed", err);
      return false;
    }
  });
}

// A row that fails authentication (another scope, a rotated key, no ciphertext) reads as missing.
export async function getRecord(id: string): Promise<UploadRecord | undefined> {
  if (!isStorageEncryptionReady()) return undefined;
  const db = await openUploadDatabase();
  if (!db) return undefined;
  try {
    const row: RecordRow | undefined = await db.get(RECORDS_STORE, id);
    if (!row) return undefined;
    const { data, ...columns } = row;
    const details = await decryptFromStorage<UploadDetails>(
      columns.organizationId,
      data,
      uploadAdditionalData("upload-record", columns),
    );
    return { ...details, ...columns };
  } catch (err) {
    console.warn("[uploads] IndexedDB get record failed", err);
    return undefined;
  }
}

// File bytes rest only encrypted; false (no key, db unavailable or quota) means no resume.
export async function putBlob(owner: UploadOwner, blob: Blob): Promise<boolean> {
  if (!owner.userId || !isStorageEncryptionReady()) return false;
  const { id, userId, organizationId } = owner;
  return serializeWrite(blobWrites(id), async () => {
    const db = await openUploadDatabase();
    if (!db) return false;
    try {
      const plaintext = new Uint8Array(await blob.arrayBuffer());
      const data = await encryptBytesForStorage(
        organizationId,
        plaintext,
        uploadAdditionalData("upload", owner),
      );
      await db.put(BLOBS_STORE, { id, userId, organizationId, data } satisfies BlobRow);
      return true;
    } catch (err) {
      console.warn("[uploads] IndexedDB put blob failed", err);
      return false;
    }
  });
}

// A row that fails authentication (another scope, a rotated key, no ciphertext) reads as missing.
export async function getBlob(
  owner: UploadOwner & Pick<UploadRecord, "mimeType">,
): Promise<Blob | undefined> {
  if (!owner.userId || !isStorageEncryptionReady()) return undefined;
  const db = await openUploadDatabase();
  if (!db) return undefined;
  try {
    const row: Partial<BlobRow> | undefined = await db.get(BLOBS_STORE, owner.id);
    if (!(row?.data instanceof ArrayBuffer)) return undefined;
    const bytes = await decryptBytesFromStorage(
      owner.organizationId,
      row.data,
      uploadAdditionalData("upload", owner),
    );
    return new Blob([bytes as Uint8Array<ArrayBuffer>], { type: owner.mimeType });
  } catch (err) {
    console.warn("[uploads] IndexedDB get blob failed", err);
    return undefined;
  }
}

/** Resolves once the rows are gone, behind any write of them that is under way. */
export async function deleteRecords(ids: Iterable<string>): Promise<void> {
  const remove = (rows: string, store: string, id: string) =>
    serializeWrite(rows, async () => {
      const db = await openUploadDatabase();
      if (!db) return;
      try {
        await db.delete(store, id);
      } catch (err) {
        console.warn("[uploads] IndexedDB delete failed", err);
      }
    });
  await Promise.all(
    Array.from(ids).flatMap((id) => [
      remove(recordWrites(id), RECORDS_STORE, id),
      remove(blobWrites(id), BLOBS_STORE, id),
    ]),
  );
}

export async function listIncompleteFor(scope: UploadScope): Promise<StoredUpload[]> {
  const db = await openUploadDatabase();
  if (!db) return [];
  try {
    const rows: RecordRow[] = await db.getAll(RECORDS_STORE);
    return rows
      .filter((row) => !TERMINAL_STATUSES.has(row.status) && sameUploadScope(row, scope))
      .map(({ data: _data, ...columns }) => columns);
  } catch (err) {
    console.warn("[uploads] IndexedDB list failed", err);
    return [];
  }
}

/** Deletes every record, blob and recording chunk whose owner stamp `match` accepts. */
export async function deleteRowsMatching(match: (owner: StoredRowOwner) => boolean): Promise<void> {
  await Promise.all(rowWrites.values());
  const db = await openUploadDatabase();
  if (!db) return;
  try {
    const tx = db.transaction([RECORDS_STORE, BLOBS_STORE, CHUNKS_STORE], "readwrite");
    const sweeps = [RECORDS_STORE, BLOBS_STORE, CHUNKS_STORE].map(async (name) => {
      let cursor = await tx.objectStore(name).openCursor();
      while (cursor) {
        const row = cursor.value as StoredRowOwner;
        if (match({ userId: row.userId, organizationId: row.organizationId })) {
          await cursor.delete();
        }
        cursor = await cursor.continue();
      }
    });
    await Promise.all([...sweeps, tx.done]);
  } catch (err) {
    console.warn("[uploads] IndexedDB purge failed", err);
  }
}

interface ChunkRow extends StoredRowOwner {
  key: string;
  uploadId: string;
  partNumber: number;
  data: ArrayBuffer;
  createdAt: number;
}

export interface PersistedChunk {
  uploadId: string;
  partNumber: number;
  blob: Blob;
  size: number;
  createdAt: number;
}

// Keyed so lexical order matches numeric part order.
function chunkKey(uploadId: string, partNumber: number): string {
  return `${uploadId}:${partNumber.toString().padStart(8, "0")}`;
}

const chunkAdditionalData = (scope: UploadScope, uploadId: string, partNumber: number) =>
  new TextEncoder().encode(
    `uniffy-recording-v1|${scope.userId}|${scope.organizationId}|${uploadId}|${partNumber}`,
  );

async function closeUploadDatabase(): Promise<void> {
  await Promise.all(rowWrites.values());
  (await dbPromise)?.close();
  dbPromise = null;
}

/** Behind every write under way, so none lands after its organization was cleared. */
async function deleteOrganization(userId: string, organizationId: string): Promise<void> {
  await Promise.all(rowWrites.values());
  const db = await openUploadDatabase();
  if (!db) return;
  const tx = db.transaction([RECORDS_STORE, BLOBS_STORE, CHUNKS_STORE], "readwrite");
  for (const name of [RECORDS_STORE, BLOBS_STORE, CHUNKS_STORE]) {
    let cursor = await tx.objectStore(name).openCursor();
    while (cursor) {
      if (sameUploadScope(cursor.value as UploadScope, { userId, organizationId }))
        await cursor.delete();
      cursor = await cursor.continue();
    }
  }
  await tx.done;
}

registerEncryptedDatabase(DB_NAME, closeUploadDatabase, deleteOrganization);

// The recording uploader writes while its tab holds one scope, so the tab's scope owns the part.
export async function putChunk(
  uploadId: string,
  partNumber: number,
  blob: Blob,
  scope: UploadScope | null = getUploadScope(),
): Promise<boolean> {
  if (!scope || !isStorageEncryptionReady()) return false;
  const createdAt = Date.now();
  return serializeWrite(chunkWrites(uploadId), async () => {
    const db = await openUploadDatabase();
    if (!db || !isStorageEncryptionReady()) return false;
    try {
      const data = await encryptBytesForStorage(
        scope.organizationId,
        new Uint8Array(await blob.arrayBuffer()),
        chunkAdditionalData(scope, uploadId, partNumber),
      );
      const row: ChunkRow = {
        key: chunkKey(uploadId, partNumber),
        uploadId,
        userId: scope.userId,
        organizationId: scope.organizationId,
        partNumber,
        data,
        createdAt,
      };
      await db.put(CHUNKS_STORE, row);
      return true;
    } catch (err) {
      console.warn("[uploads] IndexedDB put chunk failed", err);
      return false;
    }
  });
}

export async function deleteChunk(uploadId: string, partNumber: number): Promise<void> {
  return serializeWrite(chunkWrites(uploadId), async () => {
    const db = await openUploadDatabase();
    if (!db) return;
    try {
      await db.delete(CHUNKS_STORE, chunkKey(uploadId, partNumber));
    } catch (err) {
      console.warn("[uploads] IndexedDB delete chunk failed", err);
    }
  });
}

export async function clearUploadChunks(uploadId: string): Promise<void> {
  return serializeWrite(chunkWrites(uploadId), async () => {
    const db = await openUploadDatabase();
    if (!db) return;
    try {
      const tx = db.transaction(CHUNKS_STORE, "readwrite");
      const index = tx.store.index("uploadId");
      let cursor = await index.openCursor(uploadId);
      while (cursor) {
        await cursor.delete();
        cursor = await cursor.continue();
      }
      await tx.done;
    } catch (err) {
      console.warn("[uploads] IndexedDB clear chunks failed", err);
    }
  });
}

export async function loadPendingChunks(
  uploadId: string,
  scope: UploadScope | null = getUploadScope(),
): Promise<PersistedChunk[]> {
  if (!scope || !isStorageEncryptionReady()) throw new Error("Recording storage is not ready");
  await rowWrites.get(chunkWrites(uploadId));
  const db = await openUploadDatabase();
  if (!db) throw new Error("Recording storage is unavailable");
  const rows: ChunkRow[] = await db.getAllFromIndex(CHUNKS_STORE, "uploadId", uploadId);
  const chunks: PersistedChunk[] = [];
  for (const row of rows) {
    if (!sameUploadScope(row, scope) || !(row.data instanceof ArrayBuffer)) {
      throw new Error("Recording chunk cannot be authenticated");
    }
    const bytes = await decryptBytesFromStorage(
      scope.organizationId,
      row.data,
      chunkAdditionalData(scope, uploadId, row.partNumber),
    );
    chunks.push({
      uploadId: row.uploadId,
      partNumber: row.partNumber,
      blob: new Blob([bytes as Uint8Array<ArrayBuffer>]),
      size: bytes.byteLength,
      createdAt: row.createdAt,
    });
  }
  return chunks.sort((a, b) => a.partNumber - b.partNumber);
}

export async function listOrphanedChunkUploads(
  olderThanMs: number,
  scope: UploadScope,
): Promise<string[]> {
  const db = await openUploadDatabase();
  if (!db) return [];
  try {
    const cutoff = Date.now() - olderThanMs;
    const all: ChunkRow[] = await db.getAll(CHUNKS_STORE);
    const ids = new Set<string>();
    for (const row of all) {
      if (row.createdAt <= cutoff && sameUploadScope(row, scope)) {
        ids.add(row.uploadId);
      }
    }
    return Array.from(ids);
  } catch (err) {
    console.warn("[uploads] IndexedDB list orphaned chunks failed", err);
    return [];
  }
}
