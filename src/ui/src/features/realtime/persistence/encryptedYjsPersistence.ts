import * as Y from "yjs";
import { getStoreRef } from "@/app/storeRef";
import { openDB, type IDBPDatabase, type IDBPObjectStore } from "idb";
import { docNameFor } from "@/features/realtime/docNames";
import { docGeneration } from "@/features/realtime/docGeneration";
import { claimDocumentRows } from "@/features/realtime/documentLocks";
import {
  MARKDOWN_MIRROR_FIELD,
  MARKDOWN_TEXT_FIELD,
  MIRROR_ACTIVE_KEY,
  PROSEMIRROR_FRAGMENT_FIELD,
  changedUnprojectedRoots,
  contentProjection,
} from "@/features/realtime/docContent";
import type { RetainedUpdate, UpdateCoverageEvent } from "@/features/realtime/multiplexer";
import type { ReceiptIdentity } from "@/features/realtime/updateCoverage";
import { randomUUID } from "@/shared/utils/uuid";
import {
  handOffPendingDoc,
  isPendingDoc,
  recordPendingDoc,
  type PendingDoc,
} from "@/features/realtime/pendingDocs";
import {
  ENCRYPTION_READY_EVENT,
  ENCRYPTION_REKEY_EVENT,
  ENCRYPTION_TEARDOWN_EVENT,
  decryptBytesFromStorage,
  encryptBytesForStorage,
  isStorageEncryptionReady,
  isStorageEncryptionSupported,
  registerEncryptedDatabase,
  rekeyCovers,
} from "@/shared/crypto/storageEncryption";

const DB_NAME = "uniffy-realtime-yjs";
const DB_VERSION = 4;
const UPDATES_STORE = "updates";
// While edits continue, at most one full snapshot per interval; each batch already lands as a
// pending row. Page hide, a hidden tab, flush, close and compaction write one at once.
export const SNAPSHOT_INTERVAL_MS = 2000;
const RECOVERY_GENERATION_PREFIX = "recovery:";
const PENDING_SEQ_PREFIX = "pending:";
type UpdateKey = [string, string, string, string];
type WriteStore = IDBPObjectStore<
  unknown,
  [typeof UPDATES_STORE],
  typeof UPDATES_STORE,
  "readwrite"
>;

export const persistenceRecoveryStats = { generationMismatchRows: 0 };

const allPendingWrites = new Set<Promise<void>>();

registerEncryptedDatabase(
  DB_NAME,
  async () => {
    await Promise.allSettled([...allPendingWrites, ...pendingDisposals.values()]);
    const pending = dbPromise;
    dbPromise = null;
    (await pending?.catch(() => null))?.close();
  },
  deleteOrganizationRows,
);

let dbPromise: Promise<IDBPDatabase> | null = null;
const pendingDisposals = new Map<string, Promise<void>>();
export const RECOVERY_AVAILABLE_EVENT = "uniffy:realtime:recovery";
const memoryRecovery = new Map<string, Map<string, RecoveredDraft>>();
const discardedRecovery = new WeakMap<Y.Doc, Set<string>>();
const recoveryKeys = new WeakMap<
  Y.Doc,
  { contentType: string; contentId: string; owner: string; binding: RowBinding }
>();
// Organizations whose grant this tab saw end. Their sessions close without leaving a cache.
const lostOrganizations = new Set<string>();

export interface RecoveredDraft {
  /** Draft lineage: a replaced generation or a `recovery:` copy. */
  generation: string;
  text: string;
  update: string;
  hasFragment?: boolean;
}

/** Full document state from one session. `dirty` marks own edits no checkpoint is known to hold. */
interface SnapshotHeader {
  kind: "snapshot";
  dirty: boolean;
  scope?: PendingDoc;
}

/** One own update the server has not checkpointed, kept under its update id until it is. */
interface PendingHeader {
  authored: boolean;
  kind: "pending";
  scope?: PendingDoc;
  updateId: string;
  editedAt: number;
  receipt: ReceiptIdentity | null;
}

const HEADER_LENGTH_BYTES = 4;

// A row of format 2 is stored as an envelope naming its organization, its ciphertext bound to
// user, organization, document and key through AES-GCM additional data, so it authenticates only
// where it was written. A row of format 1 is bare ciphertext without additional data; it stays
// readable and is rewritten bound when this device next stores it.
export const ROW_FORMAT_VERSION = 2;
export const ROW_AAD_PREFIX = "uniffy-rt-v1";

/** The account and organization a row is written for. */
export interface RowBinding {
  userId: string;
  organizationId: string;
}

interface RowEnvelope {
  version: typeof ROW_FORMAT_VERSION;
  organizationId: string;
  data: ArrayBuffer;
}

/** `uniffy-rt-v1|userId|orgId|contentType|contentId|generation|rowKey`, the row key being the
 * snapshot seq or `pending:<updateId>`. */
export function rowAdditionalData(binding: RowBinding, key: readonly string[]): Uint8Array {
  return new TextEncoder().encode(
    [ROW_AAD_PREFIX, binding.userId, binding.organizationId, ...key].join("|"),
  );
}

function isRowEnvelope(value: unknown): value is RowEnvelope {
  if (!value || typeof value !== "object") return false;
  const envelope = value as Record<string, unknown>;
  return (
    envelope.version === ROW_FORMAT_VERSION &&
    typeof envelope.organizationId === "string" &&
    envelope.data !== null &&
    typeof envelope.data === "object"
  );
}

async function sealRow(binding: RowBinding, key: UpdateKey, row: Uint8Array): Promise<RowEnvelope> {
  return {
    version: ROW_FORMAT_VERSION,
    organizationId: binding.organizationId,
    data: await encryptBytesForStorage(
      binding.organizationId || null,
      row,
      rowAdditionalData(binding, key),
    ),
  };
}

function sameScope(scope: PendingDoc, binding: RowBinding): boolean {
  return scope.userId === binding.userId && scope.organizationId === binding.organizationId;
}

/** [4-byte header length | JSON header | update bytes], so the update needs no text encoding. */
function encodeRow(header: SnapshotHeader | PendingHeader, update: Uint8Array): Uint8Array {
  const encoded = new TextEncoder().encode(JSON.stringify(header));
  const row = new Uint8Array(HEADER_LENGTH_BYTES + encoded.length + update.length);
  new DataView(row.buffer).setUint32(0, encoded.length);
  row.set(encoded, HEADER_LENGTH_BYTES);
  row.set(update, HEADER_LENGTH_BYTES + encoded.length);
  return row;
}

function splitRow(row: Uint8Array): { header: unknown; update: Uint8Array } | null {
  if (row.length < HEADER_LENGTH_BYTES) return null;
  const length = new DataView(row.buffer, row.byteOffset, row.byteLength).getUint32(0);
  const end = HEADER_LENGTH_BYTES + length;
  if (end > row.length) return null;
  try {
    const header: unknown = JSON.parse(
      new TextDecoder().decode(row.subarray(HEADER_LENGTH_BYTES, end)),
    );
    return { header, update: row.subarray(end) };
  } catch {
    return null;
  }
}

type StoredRow =
  | { kind: "snapshot"; update: Uint8Array; dirty: boolean; scope?: PendingDoc }
  | { kind: "pending"; update: Uint8Array; scope?: PendingDoc; retained: RetainedUpdate };

function isReceipt(value: unknown): value is ReceiptIdentity | null {
  if (value === null) return true;
  if (!value || typeof value !== "object") return false;
  const receipt = value as Record<string, unknown>;
  return (
    typeof receipt.generation === "string" &&
    typeof receipt.epoch === "string" &&
    Number.isSafeInteger(receipt.sequence) &&
    (receipt.sequence as number) >= 1
  );
}

// A row without a known kind carries no coverage identity, so nothing says what the server holds
// of it: it is never replayed, offered as a draft or drained.
function decodeRow(bytes: Uint8Array): StoredRow | null {
  const split = splitRow(bytes);
  if (!split || !split.header || typeof split.header !== "object") return null;
  const row = split.header as Record<string, unknown>;
  const update = split.update;
  const scope = isPendingDoc(row.scope) ? row.scope : undefined;
  if (row.kind === "snapshot")
    return { kind: "snapshot", update, dirty: Boolean(row.dirty), scope };
  if (
    row.kind !== "pending" ||
    typeof row.updateId !== "string" ||
    typeof row.editedAt !== "number" ||
    !isReceipt(row.receipt)
  )
    return null;
  return {
    kind: "pending",
    update,
    scope,
    retained: {
      updateId: row.updateId,
      update,
      editedAt: row.editedAt,
      receipt: row.receipt,
      authored: row.authored === true,
    },
  };
}

interface OpenedRow {
  row: StoredRow;
  /** The bound organization; for a format 1 row, the one its header names, if any. */
  organizationId: string | null;
  bound: boolean;
}

/** Decrypts one stored value as `userId` would have written it; throws when it does not
 * authenticate. A bound row whose header names another scope is refused. */
async function openRow(value: unknown, key: UpdateKey, userId: string): Promise<OpenedRow | null> {
  if (isRowEnvelope(value)) {
    const binding = { userId, organizationId: value.organizationId };
    const row = decodeRow(
      await decryptBytesFromStorage(
        value.organizationId || null,
        value.data,
        rowAdditionalData(binding, key),
      ),
    );
    if (!row || (row.scope && !sameScope(row.scope, binding))) return null;
    return { row, organizationId: value.organizationId, bound: true };
  }
  const row = decodeRow(await decryptBytesFromStorage(null, value as ArrayBuffer));
  return row && { row, organizationId: row.scope?.organizationId ?? null, bound: false };
}

/** Whether a stored value may be bound to this organization; known without decrypting. */
function mayBelongTo(value: unknown, binding: RowBinding): boolean {
  return !isRowEnvelope(value) || value.organizationId === binding.organizationId;
}

// A format 1 row without a scope names no owner. Replaying it into the session of its document
// keeps the edit, and only the bound copy that replaces it carries the session's scope.
function belongsTo(opened: OpenedRow, binding: RowBinding): boolean {
  if (opened.bound) return opened.organizationId === binding.organizationId;
  return !opened.row.scope || sameScope(opened.row.scope, binding);
}

// The session that wrote a row: the epoch of a snapshot row, the ydoc guid that begins the update
// id of a pending row. Adopted rows keep their writer, so claims follow the rows.
function rowWriter(key: UpdateKey): string {
  const seq = isPendingKey(key) ? key[3].slice(PENDING_SEQ_PREFIX.length) : key[3];
  const end = seq.indexOf(":");
  return end < 0 ? seq : seq.slice(0, end);
}

function isPendingKey(key: UpdateKey | string[]): boolean {
  return key.length === 4 && key[3].startsWith(PENDING_SEQ_PREFIX);
}

function snapshotSeqs(keys: UpdateKey[], generation: string): string[] {
  return keys
    .filter((key) => key.length === 4 && key[2] === generation && !isPendingKey(key))
    .map((key) => key[3]);
}

interface UserRow {
  key: UpdateKey;
  row: StoredRow;
  /** Empty for a row written without an organization. */
  organizationId: string;
}

/** Rows this user provably wrote: bound rows that authenticate under the user, and format 1 rows
 * whose header names the user. A format 1 row without a scope belongs to nobody here. */
async function readUserRows(userId: string): Promise<UserRow[]> {
  const db = await getDB();
  const tx = db.transaction(UPDATES_STORE, "readonly");
  const store = tx.objectStore(UPDATES_STORE);
  const [keys, blobs] = await Promise.all([store.getAllKeys(), store.getAll(), tx.done]);
  const rows: UserRow[] = [];
  for (let index = 0; index < blobs.length; index++) {
    const key = keys[index] as UpdateKey;
    if (key.length !== 4) continue;
    let opened: OpenedRow | null;
    try {
      opened = await openRow(blobs[index], key, userId);
    } catch {
      // Another user's encrypted rows cannot authorize a replay in this session.
      continue;
    }
    if (!opened || (!opened.bound && opened.row.scope?.userId !== userId)) continue;
    rows.push({ key, row: opened.row, organizationId: opened.organizationId ?? "" });
  }
  return rows;
}

/** Every row of the organization, unsynced work and recovered drafts included. */
async function deleteOrganizationRows(userId: string, organizationId: string): Promise<void> {
  await Promise.allSettled([...allPendingWrites]);
  const db = await getDB();
  const tx = db.transaction(UPDATES_STORE, "readonly");
  const store = tx.objectStore(UPDATES_STORE);
  const [keys, blobs] = await Promise.all([store.getAllKeys(), store.getAll(), tx.done]);
  const doomed: UpdateKey[] = [];
  for (let index = 0; index < blobs.length; index++) {
    const key = keys[index] as UpdateKey;
    // A bound row names its organization; the key to an older one is still here.
    const value = blobs[index] as unknown;
    const owner = isRowEnvelope(value)
      ? value.organizationId
      : (await openRow(value, key, userId).catch(() => null))?.organizationId;
    if (owner === organizationId) doomed.push(key);
  }
  if (doomed.length === 0) return;
  await writeRows((rows, requests) => {
    for (const key of doomed) requests.push(rows.delete(key));
  });
}

function holdsWork(row: StoredRow): boolean {
  return row.kind === "pending" || row.dirty;
}

/** True when stored rows hold work for this user that no checkpoint covers; records drainable docs. */
export async function discoverStoredPendingDocs(userId: string): Promise<boolean> {
  if (!isStorageEncryptionReady()) return false;
  let pending = false;
  for (const { key, row } of await readUserRows(userId)) {
    if (!holdsWork(row)) continue;
    pending = true;
    // A recovered draft waits for the user, never for the drain.
    if (row.scope && !isRecoveryKey(key)) recordPendingDoc(row.scope);
  }
  return pending;
}

/** True while rows rest here that this tab has no key for yet, so nobody can tell what they hold. */
export async function hasLockedRows(): Promise<boolean> {
  if (!isStorageEncryptionSupported() || isStorageEncryptionReady()) return false;
  return (await (await getDB()).count(UPDATES_STORE)) > 0;
}

/** Organizations whose stored rows hold this user's work no checkpoint covers, recovered drafts
 * included. */
export async function listStoredPendingOrganizations(userId: string): Promise<string[]> {
  if (!isStorageEncryptionReady()) return [];
  const organizations = new Set<string>();
  for (const { row, organizationId } of await readUserRows(userId))
    if (organizationId && holdsWork(row)) organizations.add(organizationId);
  return [...organizations];
}

/** The grant to an organization ended: its documents' clean snapshots, copies of what the server
 * holds, leave this device. Pending and dirty rows and recovered drafts stay, since reactivation
 * restores access and only the user discards a draft; so does every snapshot of a document that
 * still holds such work, which offline replay builds on. Resolves with the rows it deleted. */
export async function purgeCleanSnapshots(userId: string, organizationId: string): Promise<number> {
  lostOrganizations.add(organizationId);
  if (!isStorageEncryptionReady()) {
    if (!isStorageEncryptionSupported()) return 0;
    // A reload notices the lost grant before the key is here.
    await new Promise((resolve) =>
      window.addEventListener(ENCRYPTION_READY_EVENT, resolve, { once: true }),
    );
    return purgeCleanSnapshots(userId, organizationId);
  }
  const rows = (await readUserRows(userId)).filter((row) => row.organizationId === organizationId);
  const working = new Set(
    rows
      .filter(({ key, row }) => holdsWork(row) || isRecoveryKey(key))
      .map(({ key }) => docNameFor(key[0], key[1])),
  );
  const clean = rows
    .filter(
      ({ key, row }) =>
        row.kind === "snapshot" && !isRecoveryKey(key) && !working.has(docNameFor(key[0], key[1])),
    )
    .map(({ key }) => key);
  if (clean.length === 0) return 0;
  await writeRows((store, requests) => {
    for (const key of clean) requests.push(store.delete(key));
  });
  return clean.length;
}

function isRecoveryKey(key: UpdateKey): boolean {
  return key.length === 4 && key[2].startsWith(RECOVERY_GENERATION_PREFIX);
}

/** Drafts that hold a local user edit and cannot replay into the current generation.
 * Undecryptable rows and text-less documents are never listed. */
export async function readRecoveredDrafts(ydoc: Y.Doc): Promise<RecoveredDraft[]> {
  const key = recoveryKeys.get(ydoc);
  if (!key || docGeneration(ydoc) === null) return [];
  const retained = [
    ...(memoryRecovery
      .get(`${key.owner}:${docNameFor(key.contentType, key.contentId)}`)
      ?.values() ?? []),
  ];
  if (!isStorageEncryptionReady()) return retained;
  const db = await getDB();
  const tx = db.transaction(UPDATES_STORE, "readonly");
  const store = tx.objectStore(UPDATES_STORE);
  const range = rangeFor(key.contentType, key.contentId);
  const [keys, blobs] = await Promise.all([store.getAllKeys(range), store.getAll(range), tx.done]);
  const current = docGeneration(ydoc);
  if (current === null) return [];
  const documents = new Map<string, { doc: Y.Doc; dirty: boolean }>();
  for (let index = 0; index < keys.length; index++) {
    const rowKey = keys[index] as UpdateKey;
    // The live generation replays its rows; a key without a generation predates coverage identity.
    if (rowKey.length !== 4 || rowKey[2] === current) continue;
    if (!mayBelongTo(blobs[index], key.binding)) continue;
    let row: StoredRow;
    try {
      const opened = await openRow(blobs[index], rowKey, key.binding.userId);
      if (!opened || !belongsTo(opened, key.binding)) continue;
      row = opened.row;
    } catch {
      // Retain unreadable rows for later recovery with the matching key.
      continue;
    }
    const lineage = rowKey[2];
    const entry = documents.get(lineage) ?? { doc: new Y.Doc(), dirty: false };
    documents.set(lineage, entry);
    try {
      Y.applyUpdate(entry.doc, row.update);
      entry.dirty ||= row.kind === "pending" || row.dirty;
    } catch {
      // Corrupt bytes contribute nothing to the draft.
    }
  }
  const drafts: RecoveredDraft[] = [];
  for (const [lineage, entry] of documents) {
    const text = entry.doc.getText(MARKDOWN_TEXT_FIELD).toString();
    const hasFragment =
      entry.doc.getMap(MARKDOWN_MIRROR_FIELD).get(MIRROR_ACTIVE_KEY) !== false &&
      entry.doc.getXmlFragment(PROSEMIRROR_FRAGMENT_FIELD).length > 0;
    if (entry.dirty && (text.trim().length > 0 || hasFragment)) {
      drafts.push({
        generation: lineage,
        text,
        hasFragment,
        update: bytesToBase64(Y.encodeStateAsUpdate(entry.doc)),
      });
    }
    entry.doc.destroy();
  }
  return [
    ...drafts,
    ...retained.filter((draft) => !drafts.some((saved) => saved.generation === draft.generation)),
  ];
}

/** Deletes the rows of one draft lineage that the session bound to `ydoc` could list. */
export async function discardRecoveredDraft(ydoc: Y.Doc, lineage: string): Promise<void> {
  const key = recoveryKeys.get(ydoc);
  if (!key) return;
  const discarded = discardedRecovery.get(ydoc) ?? new Set<string>();
  discarded.add(lineage);
  discardedRecovery.set(ydoc, discarded);
  memoryRecovery.get(`${key.owner}:${docNameFor(key.contentType, key.contentId)}`)?.delete(lineage);
  if (!isStorageEncryptionReady()) return;
  const db = await getDB();
  const tx = db.transaction(UPDATES_STORE, "readonly");
  const store = tx.objectStore(UPDATES_STORE);
  const range = rangeFor(key.contentType, key.contentId);
  const [keys, blobs] = await Promise.all([store.getAllKeys(range), store.getAll(range), tx.done]);
  // Rows of another scope, or ones this key cannot read, were never part of the draft shown.
  const owned: UpdateKey[] = [];
  for (let index = 0; index < keys.length; index++) {
    const rowKey = keys[index] as UpdateKey;
    if (rowKey.length !== 4 || rowKey[2] !== lineage) continue;
    if (!mayBelongTo(blobs[index], key.binding)) continue;
    try {
      const opened = await openRow(blobs[index], rowKey, key.binding.userId);
      if (opened && belongsTo(opened, key.binding)) owned.push(rowKey);
    } catch {
      // Unreadable rows stay for a later key that can read them.
    }
  }
  if (owned.length === 0) return;
  await writeRows((writable, requests) => {
    for (const rowKey of owned) requests.push(writable.delete(rowKey));
  });
}

function getDB(): Promise<IDBPDatabase> {
  if (!dbPromise) {
    const opening = openDB(DB_NAME, DB_VERSION, {
      upgrade(db) {
        // Rows of an earlier layout cannot be decoded, so they go instead of lingering unread.
        if (Array.from(db.objectStoreNames).includes(UPDATES_STORE))
          db.deleteObjectStore(UPDATES_STORE);
        db.createObjectStore(UPDATES_STORE);
      },
      blocking() {
        const pending = dbPromise;
        dbPromise = null;
        void pending?.then((db) => db.close());
      },
      terminated() {
        dbPromise = null;
      },
    });
    dbPromise = opening;
    // A failed open, such as a newer schema left by another tab, must not wedge every later read.
    opening.catch(() => {
      if (dbPromise === opening) dbPromise = null;
    });
  }
  return dbPromise;
}

// One readwrite transaction that lands whole or not at all.
async function writeRows(
  build: (store: WriteStore, requests: Promise<unknown>[]) => Promise<void> | void,
): Promise<void> {
  const db = await getDB();
  const tx = db.transaction(UPDATES_STORE, "readwrite");
  const requests: Promise<unknown>[] = [];
  try {
    await build(tx.objectStore(UPDATES_STORE), requests);
    await Promise.all([...requests, tx.done]);
  } catch (error) {
    // A request that throws leaves the earlier ones queued; aborting rolls them back.
    for (const request of [...requests, tx.done]) void request.catch(() => {});
    try {
      tx.abort();
    } catch {
      // The failed request already aborted it.
    }
    throw error;
  }
}

export const HYDRATION_ORIGIN = Symbol("uniffy.realtime.hydration");
export const REMOTE_ORIGIN = Symbol("uniffy.realtime.remote");
// The editor's Y.Text("markdown") mirror re-derives its content from the
// persisted fragment and also fires for remote ySync transactions, so
// persisting it would write peer edits into local IDB.
export const MARKDOWN_MIRROR_ORIGIN = Symbol("uniffy.realtime.markdownMirror");

export function isPersistedOrigin(origin: unknown): boolean {
  return (
    origin !== HYDRATION_ORIGIN && origin !== REMOTE_ORIGIN && origin !== MARKDOWN_MIRROR_ORIGIN
  );
}

// A random epoch per attach keys this session's rows, so a fresh attach or a
// concurrent tab can never overwrite another session's rows.
export function createPersistenceEpoch(): string {
  return randomUUID();
}

// Yjs updates are commutative, so replay order across epochs does not matter;
// zero-padding keeps one epoch's rows in write order anyway.
export function updateRowSeq(epoch: string, counter: number): string {
  return `${epoch}:${String(counter).padStart(10, "0")}`;
}

// A row may be folded into a snapshot only when its content is provably in
// this session's ydoc: rows replayed by hydrate, plus this epoch's own rows up
// to the counter captured when the snapshot was encoded.
export function selectCompactableSeqs(
  seqs: readonly string[],
  epoch: string,
  maxOwnCounter: number,
  hydratedSeqs: ReadonlySet<string>,
): string[] {
  const ownPrefix = `${epoch}:`;
  return seqs.filter((seq) => {
    if (hydratedSeqs.has(seq)) return true;
    if (!seq.startsWith(ownPrefix)) return false;
    return Number(seq.slice(ownPrefix.length)) <= maxOwnCounter;
  });
}

/** What local recovery needs from the realtime transport attached to the same document. */
export interface RecoveryTransport {
  subscribeCoverage(listener: (event: UpdateCoverageEvent) => void): () => void;
  /** Re-registers updates a previous session left unconfirmed, under their original ids. Called on
   * link and once hydration has read this device's rows, even when nothing is left to restore. */
  restorePending(updates: readonly RetainedUpdate[]): void;
  /** Some own edit, buffered ones included, is not in a checkpoint yet. */
  isCheckpointPending(): boolean;
  /** Some own edit has not left the transport batch as an update with an id yet. */
  hasUnsentEdits(): boolean;
}

export type DeviceStorage = "available" | "unavailable" | "failed";

/** What this device holds of a document's own edits. */
export interface DeviceRecoveryState {
  /** `unavailable` without a storage key; `failed` after a write error until a write succeeds. */
  storage: DeviceStorage;
  /** Some own edit is not written to this device yet. */
  unpersisted: boolean;
}

interface RecoverySession {
  link: (transport: RecoveryTransport) => void;
  device: () => DeviceRecoveryState;
  /** This session has read the device's rows for its generation, or has none it could read. */
  hydrated: () => boolean;
  ready: () => boolean;
}

const recoverySessions = new Map<string, Set<RecoverySession>>();
const recoveryTransports = new Map<string, RecoveryTransport>();
const DEVICE_IDLE: DeviceRecoveryState = Object.freeze({
  storage: "available",
  unpersisted: false,
});
const deviceStates = new Map<string, DeviceRecoveryState>();
const deviceListeners = new Map<string, Set<(state: DeviceRecoveryState) => void>>();
const STORAGE_SEVERITY: Record<DeviceStorage, number> = { available: 0, unavailable: 1, failed: 2 };

/** Called when the transport attaches a document: its local recovery follows every coverage
 * transition and hands back what an earlier session left unconfirmed. */
export function linkRecovery(docName: string, transport: RecoveryTransport): () => void {
  recoveryTransports.set(docName, transport);
  for (const session of recoverySessions.get(docName) ?? []) session.link(transport);
  return () => {
    if (recoveryTransports.get(docName) === transport) recoveryTransports.delete(docName);
  };
}

/** False while some local recovery of the document has yet to read what this device holds, so
 * an edit an earlier session left unconfirmed may still be unknown to the transport. */
export function isRecoveryHydrated(docName: string): boolean {
  for (const session of recoverySessions.get(docName) ?? []) if (!session.hydrated()) return false;
  return true;
}

export function isRecoveryReady(docName: string): boolean {
  for (const session of recoverySessions.get(docName) ?? []) if (!session.ready()) return false;
  return true;
}

/** Stable snapshot for `useSyncExternalStore`; a document without local recovery reports idle. */
export function getDeviceRecoveryState(docName: string): DeviceRecoveryState {
  return deviceStates.get(docName) ?? DEVICE_IDLE;
}

export function subscribeDeviceRecovery(
  docName: string,
  listener: (state: DeviceRecoveryState) => void,
): () => void {
  const listeners = deviceListeners.get(docName) ?? new Set();
  deviceListeners.set(docName, listeners);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) deviceListeners.delete(docName);
  };
}

function publishDeviceState(docName: string): void {
  let storage: DeviceStorage = "available";
  let unpersisted = false;
  for (const session of recoverySessions.get(docName) ?? []) {
    const state = session.device();
    if (STORAGE_SEVERITY[state.storage] > STORAGE_SEVERITY[storage]) storage = state.storage;
    unpersisted ||= state.unpersisted;
  }
  const previous = getDeviceRecoveryState(docName);
  if (previous.storage === storage && previous.unpersisted === unpersisted) return;
  const next =
    storage === "available" && !unpersisted ? DEVICE_IDLE : Object.freeze({ storage, unpersisted });
  if (next === DEVICE_IDLE) deviceStates.delete(docName);
  else deviceStates.set(docName, next);
  for (const listener of deviceListeners.get(docName) ?? []) listener(next);
}

function sameReceipt(a: ReceiptIdentity | null, b: ReceiptIdentity | null): boolean {
  if (a === null || b === null) return a === b;
  return a.generation === b.generation && a.epoch === b.epoch && a.sequence === b.sequence;
}

export interface EncryptedPersistenceOptions {
  contentType: string;
  contentId: string;
  ydoc: Y.Doc;
  compactEvery?: number;
  scope?: PendingDoc;
  /** True while a checkpoint covers every local edit; snapshots taken then are a cache, not a draft. */
  isCheckpointed?: () => boolean;
}

export interface EncryptedPersistence {
  markCheckpointed: () => Promise<void>;
  /** Replays this device's rows of the server's generation, or offline of the single lineage the
   * rows hold. Resolves with the lineage it replayed, null when the rows wait for server identity. */
  hydrate: (options?: { serverGeneration: string | null }) => Promise<string | null>;
  compact: () => Promise<void>;
  /** Writes queued edits and coverage now; resolves once they are on this device or failed. */
  flush: () => Promise<void>;
  quarantine: () => Promise<boolean>;
  /** The user can no longer view the document. The server keeps what it accepted, so this
   * session's rows of the live lineage go; with `keepDraft`, or any edit the server never
   * accepted, the document first moves to a recovered draft. Nothing is written for the document
   * afterwards. True when this session had read the device's rows, so none of them still waits. */
  settleLostAccess: (options: { keepDraft: boolean }) => Promise<boolean>;
  /** True once a local user edit changed document content in this session or in a hydrated row. */
  isDirty: () => boolean;
  /** `discard` drops this doc's snapshot rows instead of compacting them; `checkpointed` marks
   * the compacted snapshot as checkpointed so it is never offered as a draft. Updates no
   * checkpoint covers keep their rows either way. */
  destroy: (options?: { discard?: boolean; checkpointed?: boolean }) => Promise<void>;
}

interface TrackedUpdate {
  authored: boolean;
  /** Generation the update's row is stored under. */
  generation: string;
  update: Uint8Array;
  editedAt: number;
  receipt: ReceiptIdentity | null;
}

function rangeFor(contentType: string, contentId: string): IDBKeyRange {
  // The third key component is always a string; an empty array sorts after
  // every string in IndexedDB key order.
  return IDBKeyRange.bound([contentType, contentId], [contentType, contentId, []]);
}

export function attachEncryptedPersistence(
  opts: EncryptedPersistenceOptions,
): EncryptedPersistence {
  const { contentType, contentId, ydoc } = opts;
  const auth = getStoreRef()?.getState().auth;
  const owner = auth?.user?.id ?? "";
  // Rows bind the scope they are written for. A session without one writes for the signed-in
  // account in this tab's organization.
  const binding: RowBinding = {
    userId: opts.scope?.userId ?? owner,
    organizationId: opts.scope?.organizationId ?? auth?.currentOrganizationId ?? "",
  };
  // Opening a document of the organization again means its grant is back.
  lostOrganizations.delete(binding.organizationId);
  recoveryKeys.set(ydoc, { contentType, contentId, owner, binding });
  const recoveryKey = `${owner}:${docNameFor(contentType, contentId)}`;
  const docKey = docNameFor(contentType, contentId);
  const previousDisposal = pendingDisposals.get(docKey);
  const compactEvery = opts.compactEvery ?? 100;

  const epoch = createPersistenceEpoch();
  let counter = 0;
  let localUpdates = 0;
  // How many local updates this device holds: a snapshot or the pending rows of their batches.
  let persistedUpdates = 0;
  // `localUpdates` when a batch left the transport with nothing else unsent; reached once its
  // pending row lands, since that row and the rows of earlier batches hold every one of them.
  const batchMarks = new Map<string, number>();
  let lastSnapshotAt = 0;
  // A flush, close or hidden page wants the snapshot now; an elapsed interval allows the next one.
  let snapshotUrgent = false;
  let intervalElapsed = false;
  let snapshotTimer: ReturnType<typeof setTimeout> | null = null;
  let storageFailed = false;
  let recoveryGeneration: string | null = null;
  const storageGeneration = () => recoveryGeneration ?? docGeneration(ydoc) ?? "";
  let dirty = false;
  let hydratedDirty = false;
  let beforeText: string | null = null;
  let checkpointedClose = false;
  const hydratedSeqs = new Set<string>();
  // Own updates no checkpoint covers yet; their rows go only when a checkpoint covers them.
  const tracked = new Map<string, TrackedUpdate>();
  // Tracked updates whose stored row is format 1; compaction rewrites them bound.
  const unboundRows = new Set<string>();
  // Checkpointed ids whose row deletion has not landed; hydration must not restore them.
  const retiring = new Set<string>();
  const rowChanges = new Map<string, { generation: string; row: TrackedUpdate | null }>();
  let snapshotRequested = false;
  let pendingCompact = false;
  let destroyed = false;
  // Set once view access is gone: the device keeps nothing more of the live lineage.
  let released = false;
  let rowsRead = false;
  let hydrationFailed = false;
  let destroyPromise: Promise<void> | null = null;
  const pendingWrites = new Set<Promise<void>>();
  let writeLoop: Promise<void> | null = null;
  let lastWriteFailed = false;
  let unsubscribeCoverage = () => {};
  // Writers whose rows this session reads, writes or adopts. Another tab's live session keeps its
  // own, so hydration never replays them; they go when this session's close has written its rows.
  const claimedRows = new Map<string, () => Promise<void>>();
  let rowClaimsReleased = false;
  async function claimRows(writer: string): Promise<boolean> {
    if (claimedRows.has(writer)) return true;
    const unclaim = await claimDocumentRows(docKey, writer);
    if (!unclaim) return false;
    if (rowClaimsReleased) {
      void unclaim();
      return false;
    }
    claimedRows.set(writer, unclaim);
    return true;
  }
  async function releaseRows(): Promise<void> {
    rowClaimsReleased = true;
    const unclaims = [...claimedRows.values()];
    claimedRows.clear();
    await Promise.all(unclaims.map((unclaim) => unclaim()));
  }
  // Own rows are claimed before the first of them is written.
  const ownRowsClaimed = Promise.all([claimRows(epoch), claimRows(ydoc.guid)]);

  const transport = () => recoveryTransports.get(docKey);
  const checkpointedNow = () =>
    checkpointedClose ||
    (!destroyed &&
      (opts.isCheckpointed?.() ?? false) &&
      !(transport()?.isCheckpointPending() ?? false));
  const holdsUncheckpointed = () =>
    tracked.size > 0 || ((dirty || hydratedDirty) && !checkpointedNow());
  // Closing now could lose an edit: it is not on this device and no checkpoint holds it.
  const atRisk = () => {
    if (localUpdates <= persistedUpdates) return false;
    const attached = destroyed ? undefined : transport();
    return attached ? attached.isCheckpointPending() : !checkpointedNow();
  };
  const publishDevice = () => publishDeviceState(docKey);

  const onBeforeTransaction = (transaction: Y.Transaction) => {
    if (destroyed || released || dirty || !isPersistedOrigin(transaction.origin)) return;
    beforeText = contentProjection(ydoc);
  };

  const onUpdate = (
    _update: Uint8Array,
    origin: unknown,
    _doc: Y.Doc,
    transaction: Y.Transaction,
  ) => {
    if (destroyed || released) return;
    if (!isPersistedOrigin(origin)) return;
    localUpdates++;
    if (!dirty) {
      dirty =
        (beforeText !== null && contentProjection(ydoc) !== beforeText) ||
        changedUnprojectedRoots(ydoc, transaction);
    }
    beforeText = null;
    snapshotRequested = true;
    requestWrite();
    publishDevice();
  };

  const onCoverage = (event: UpdateCoverageEvent) => {
    if (destroyed || released) return;
    const known = tracked.get(event.updateId);
    if (event.coverage === "local" && !known) {
      // Read once the transport finished: a batch split in two leaves the later half unsent.
      queueMicrotask(() => {
        if (!destroyed && !transport()?.hasUnsentEdits())
          batchMarks.set(event.updateId, localUpdates);
      });
    }
    if (event.coverage === "checkpointed") {
      batchMarks.delete(event.updateId);
      if (!known) return;
      tracked.delete(event.updateId);
      retiring.add(event.updateId);
      rowChanges.set(event.updateId, { generation: known.generation, row: null });
    } else {
      const update = event.coverage === "local" ? event.update : known?.update;
      const receipt = event.coverage === "accepted" ? event.receipt : null;
      if (!update || (known && sameReceipt(known.receipt, receipt))) return;
      const next = {
        generation: known?.generation ?? storageGeneration(),
        update,
        editedAt: event.editedAt,
        authored: event.coverage === "local" ? event.authored === true : known?.authored === true,
        receipt,
      };
      tracked.set(event.updateId, next);
      rowChanges.set(event.updateId, { generation: next.generation, row: next });
    }
    requestWrite();
  };

  const retainedUpdates = (): RetainedUpdate[] =>
    [...tracked].map(([updateId, update]) => ({
      updateId,
      update: update.update,
      editedAt: update.editedAt,
      authored: update.authored,
      receipt: update.receipt,
    }));

  const session: RecoverySession = {
    link: (next) => {
      // A closing session's updates belong to its own generation. Its rows reach the next
      // session through hydration, which replays only the generation the server confirms.
      if (destroyed) return;
      unsubscribeCoverage();
      unsubscribeCoverage = next.subscribeCoverage(onCoverage);
      next.restorePending(retainedUpdates());
    },
    device: () => ({
      storage: !isStorageEncryptionReady() ? "unavailable" : storageFailed ? "failed" : "available",
      unpersisted: localUpdates > persistedUpdates,
    }),
    hydrated: () => rowsRead || destroyed || released,
    ready: () => rowsRead || hydrationFailed || destroyed || released,
  };

  function finishHydration(restored: RetainedUpdate[]): void {
    rowsRead = true;
    transport()?.restorePending(restored);
  }

  function snapshotRow(update: Uint8Array): Uint8Array {
    const header: SnapshotHeader = {
      kind: "snapshot",
      dirty: (dirty || hydratedDirty) && !checkpointedNow(),
      scope: opts.scope,
    };
    return encodeRow(header, update);
  }

  function pendingRow(updateId: string, update: TrackedUpdate): Uint8Array {
    const header: PendingHeader = {
      kind: "pending",
      scope: opts.scope,
      updateId,
      editedAt: update.editedAt,
      authored: update.authored,
      receipt: update.receipt,
    };
    return encodeRow(header, update.update);
  }

  function snapshotDue(): boolean {
    return (
      snapshotRequested &&
      (snapshotUrgent ||
        intervalElapsed ||
        destroyed ||
        Date.now() - lastSnapshotAt >= SNAPSHOT_INTERVAL_MS)
    );
  }

  function scheduleSnapshot(): void {
    if (!snapshotRequested || snapshotTimer !== null || destroyed) return;
    const wait = Math.max(0, lastSnapshotAt + SNAPSHOT_INTERVAL_MS - Date.now());
    snapshotTimer = setTimeout(() => {
      snapshotTimer = null;
      intervalElapsed = true;
      requestWrite();
    }, wait);
  }

  function snapshotStored(): void {
    lastSnapshotAt = Date.now();
    snapshotUrgent = false;
    intervalElapsed = false;
  }

  function pendingKey(generation: string, updateId: string): UpdateKey {
    return [contentType, contentId, generation, `${PENDING_SEQ_PREFIX}${updateId}`];
  }

  function requestWrite(): void {
    if (writeLoop || released || !isStorageEncryptionReady()) return;
    if (!snapshotDue() && rowChanges.size === 0) {
      scheduleSnapshot();
      return;
    }
    const loop = (async () => {
      // Every update listener runs first, so the transport already counts this edit as pending.
      await Promise.resolve();
      await ownRowsClaimed;
      while (snapshotDue() || rowChanges.size > 0) {
        if (!(await writeBatch())) break;
      }
    })();
    writeLoop = loop;
    pendingWrites.add(loop);
    allPendingWrites.add(loop);
    void loop.finally(() => {
      pendingWrites.delete(loop);
      allPendingWrites.delete(loop);
      writeLoop = null;
      publishDevice();
      // Work queued while the loop wound down; a failed write waits for the next trigger.
      if (!lastWriteFailed) requestWrite();
    });
  }

  async function settleWrites(): Promise<void> {
    while (writeLoop) await writeLoop;
  }

  async function writeBatch(): Promise<boolean> {
    const generation = storageGeneration();
    const due = snapshotDue();
    const writeSnapshot = due && !discardedRecovery.get(ydoc)?.has(generation);
    if (due) snapshotRequested = false;
    const changes = [...rowChanges];
    rowChanges.clear();
    const encodedAt = localUpdates;
    // Allocated with the encode, so any own row at or below the counter a compaction captures
    // is inside its snapshot.
    const allocated = writeSnapshot ? ++counter : counter;
    const snapshot = writeSnapshot ? snapshotRow(Y.encodeStateAsUpdate(ydoc)) : null;
    const snapshotKey: UpdateKey = [
      contentType,
      contentId,
      generation,
      updateRowSeq(epoch, allocated),
    ];
    let stored: string[] = [];
    try {
      const snapshotBlob = snapshot && (await sealRow(binding, snapshotKey, snapshot));
      const puts = await Promise.all(
        changes.flatMap(([updateId, change]) => {
          if (!change.row || discardedRecovery.get(ydoc)?.has(change.generation)) return [];
          const key = pendingKey(change.generation, updateId);
          return [
            sealRow(binding, key, pendingRow(updateId, change.row)).then((blob) => ({
              key,
              blob,
            })),
          ];
        }),
      );
      stored = puts.map(({ key }) => key[3].slice(PENDING_SEQ_PREFIX.length));
      await writeRows(async (store, requests) => {
        if (snapshotBlob) {
          const keys = (await store.getAllKeys(rangeFor(contentType, contentId))) as UpdateKey[];
          const prior = selectCompactableSeqs(
            snapshotSeqs(keys, generation),
            epoch,
            allocated,
            new Set(),
          );
          for (const seq of prior)
            requests.push(store.delete([contentType, contentId, generation, seq]));
          requests.push(store.put(snapshotBlob, snapshotKey));
        }
        for (const { key, blob } of puts) requests.push(store.put(blob, key));
        for (const [updateId, change] of changes) {
          if (!change.row) requests.push(store.delete(pendingKey(change.generation, updateId)));
        }
      });
    } catch (err) {
      console.warn("[realtime] encrypted persistence write failed", err);
      if (writeSnapshot) snapshotRequested = true;
      for (const [updateId, change] of changes) {
        if (!rowChanges.has(updateId)) rowChanges.set(updateId, change);
      }
      storageFailed = true;
      lastWriteFailed = true;
      return false;
    }
    storageFailed = false;
    lastWriteFailed = false;
    if (snapshot) {
      persistedUpdates = Math.max(persistedUpdates, encodedAt);
      snapshotStored();
    }
    for (const updateId of stored) {
      unboundRows.delete(updateId);
      const mark = batchMarks.get(updateId);
      if (mark === undefined) continue;
      batchMarks.delete(updateId);
      persistedUpdates = Math.max(persistedUpdates, mark);
    }
    for (const [updateId, change] of changes) if (!change.row) retiring.delete(updateId);
    if (opts.scope && !released && holdsUncheckpointed()) recordPendingDoc(opts.scope);
    if (writeSnapshot && allocated % compactEvery === 0 && !pendingCompact) {
      pendingCompact = true;
      queueMicrotask(() => {
        pendingCompact = false;
        void compact();
      });
    }
    return true;
  }

  let hydration: Promise<string | null> = Promise.resolve(null);
  function hydrate(options?: { serverGeneration: string | null }): Promise<string | null> {
    hydration = hydration.catch(() => null).then(() => hydrateRows(options));
    return hydration;
  }

  async function hydrateRows(options?: {
    serverGeneration: string | null;
  }): Promise<string | null> {
    await previousDisposal;
    await ownRowsClaimed;
    if (destroyed || released) return null;
    rowsRead = false;
    hydrationFailed = false;
    if (!isStorageEncryptionReady()) {
      finishHydration([]);
      return null;
    }
    try {
      const db = await getDB();
      const tx = db.transaction(UPDATES_STORE, "readonly");
      const store = tx.objectStore(UPDATES_STORE);
      const range = rangeFor(contentType, contentId);
      const [keys, blobs] = await Promise.all([
        store.getAllKeys(range),
        store.getAll(range),
        tx.done,
      ]);
      // Rows bound to another organization are never this session's, whatever document they key.
      const inScope = new Set(
        (keys as UpdateKey[]).filter((_, index) => mayBelongTo(blobs[index], binding)),
      );
      if (!options) {
        const generations = new Set(
          [...inScope]
            .filter((key) => key.length === 4 && !key[2].startsWith(RECOVERY_GENERATION_PREFIX))
            .map((key) => key[2]),
        );
        const current = docGeneration(ydoc);
        if (current !== null) options = { serverGeneration: current };
        else if (generations.size === 1) options = { serverGeneration: [...generations][0] };
        else return null;
      }
      // The server value was captured before replay. Reading the merged map
      // here would let a stale local LWW entry decide whether it is current.
      const replayGeneration = options.serverGeneration ?? "";
      const rejected = [...inScope].filter(
        (key) => key.length === 4 && key[2] !== replayGeneration,
      );
      const replayable = (key: UpdateKey) =>
        inScope.has(key) &&
        key.length === 4 &&
        key[2] === replayGeneration &&
        !key[2].startsWith(RECOVERY_GENERATION_PREFIX);
      const writers = [...new Set((keys as UpdateKey[]).filter(replayable).map(rowWriter))];
      const claimed = await Promise.all(writers.map(claimRows));
      const readable = new Set(writers.filter((_, index) => claimed[index]));
      const restored: RetainedUpdate[] = [];
      for (let i = 0; i < blobs.length; i++) {
        const key = keys[i] as UpdateKey;
        if (!replayable(key) || !readable.has(rowWriter(key))) continue;
        try {
          const opened = await openRow(blobs[i], key, binding.userId);
          if (destroyed || released) return null;
          // A row naming another scope is never replayed here, nor stored again under this one.
          if (!opened || !belongsTo(opened, binding)) continue;
          const { row } = opened;
          if (row.update.length > 0) Y.applyUpdate(ydoc, row.update, HYDRATION_ORIGIN);
          if (row.kind === "pending") {
            hydratedDirty = true;
            const { updateId, editedAt, receipt, authored } = row.retained;
            if (tracked.has(updateId) || retiring.has(updateId)) continue;
            tracked.set(updateId, {
              generation: key[2],
              update: row.update,
              editedAt,
              receipt,
              authored: authored === true,
            });
            if (!opened.bound) unboundRows.add(updateId);
            restored.push(row.retained);
          } else {
            hydratedSeqs.add(key[3]);
            hydratedDirty ||= row.dirty;
          }
        } catch {
          // Skip rows that fail to decrypt (rotated DEK, corruption). They
          // also stay out of hydratedSeqs, so compact never deletes content
          // this session has not applied.
        }
      }
      if (rejected.length > 0) {
        persistenceRecoveryStats.generationMismatchRows += rejected.length;
        console.warn("[realtime] retained recovery rows", {
          docKey,
          otherGenerations: rejected.length,
        });
        window.dispatchEvent(new Event(RECOVERY_AVAILABLE_EVENT));
      }
      finishHydration(restored);
      return replayGeneration;
    } catch (err) {
      console.warn("[realtime] encrypted persistence hydrate failed", err);
      hydrationFailed = true;
      storageFailed = true;
      publishDeviceState(docKey);
      // Device failure must not block server saves or claim that unread recovery is covered.
      transport()?.restorePending(retainedUpdates());
      throw err;
    }
  }

  async function quarantine(): Promise<boolean> {
    await hydration.catch(() => null);
    if (released) return false;
    const previousGeneration = storageGeneration();
    const lineage = `${RECOVERY_GENERATION_PREFIX}${randomUUID()}`;
    recoveryGeneration = lineage;
    // The recovery copy holds these updates, so their rows leave the lineage they would replay into.
    const moved = [...tracked.keys()].filter(
      (updateId) => tracked.get(updateId)?.generation === previousGeneration,
    );
    for (const updateId of moved) {
      tracked.delete(updateId);
      rowChanges.delete(updateId);
    }
    const encoded = Y.encodeStateAsUpdate(ydoc);
    const update = bytesToBase64(encoded);
    const retained = memoryRecovery.get(recoveryKey) ?? new Map<string, RecoveredDraft>();
    memoryRecovery.set(recoveryKey, retained);
    retained.set(lineage, {
      generation: lineage,
      update,
      text: ydoc.getText(MARKDOWN_TEXT_FIELD).toString(),
      hasFragment:
        ydoc.getMap(MARKDOWN_MIRROR_FIELD).get(MIRROR_ACTIVE_KEY) !== false &&
        ydoc.getXmlFragment(PROSEMIRROR_FRAGMENT_FIELD).length > 0,
    });
    dirty = true;
    try {
      await settleWrites();
      if (isStorageEncryptionReady()) {
        const target: UpdateKey = [contentType, contentId, lineage, updateRowSeq(epoch, ++counter)];
        // The scope lets discovery attribute the draft to its user and organization.
        const blob = await sealRow(
          binding,
          target,
          encodeRow({ kind: "snapshot", dirty: true, scope: opts.scope }, encoded),
        );
        await writeRows(async (store, requests) => {
          const keys = (await store.getAllKeys(rangeFor(contentType, contentId))) as UpdateKey[];
          const removable = selectCompactableSeqs(
            snapshotSeqs(keys, previousGeneration),
            epoch,
            counter,
            hydratedSeqs,
          );
          for (const seq of removable)
            requests.push(store.delete([contentType, contentId, previousGeneration, seq]));
          for (const updateId of moved)
            requests.push(store.delete(pendingKey(previousGeneration, updateId)));
          requests.push(store.put(blob, target));
        });
        hydratedSeqs.clear();
      }
      window.dispatchEvent(new Event(RECOVERY_AVAILABLE_EVENT));
      return true;
    } catch (error) {
      console.warn("[realtime] could not isolate rejected draft", error);
      window.dispatchEvent(new Event(RECOVERY_AVAILABLE_EVENT));
      return false;
    }
  }

  async function settleLostAccess(options: { keepDraft: boolean }): Promise<boolean> {
    await hydration.catch(() => null);
    if (destroyed || released) return false;
    const read = rowsRead;
    const generation = storageGeneration();
    const unaccepted = [...tracked.values()].some(
      (update) => update.generation === generation && update.receipt === null,
    );
    if (options.keepDraft || unaccepted) {
      // The recovery copy takes this session's rows of the live lineage with it.
      await quarantine();
      release();
      await settleWrites();
      return read;
    }
    release();
    await settleWrites();
    if (!read) return false;
    const accepted = [...tracked]
      .filter(([, update]) => update.generation === generation)
      .map(([updateId]) => updateId);
    for (const updateId of accepted) {
      tracked.delete(updateId);
      rowChanges.delete(updateId);
    }
    if (!isStorageEncryptionReady()) return true;
    try {
      await writeRows(async (store, requests) => {
        const keys = (await store.getAllKeys(rangeFor(contentType, contentId))) as UpdateKey[];
        const snapshots = selectCompactableSeqs(
          snapshotSeqs(keys, generation),
          epoch,
          counter,
          hydratedSeqs,
        );
        for (const seq of snapshots)
          requests.push(store.delete([contentType, contentId, generation, seq]));
        for (const updateId of accepted)
          requests.push(store.delete(pendingKey(generation, updateId)));
      });
      hydratedSeqs.clear();
      return true;
    } catch (err) {
      console.warn("[realtime] could not drop the rows of a document without access", err);
      storageFailed = true;
      publishDevice();
      return false;
    }
  }

  // Edits are on the server or in a recovered draft from here on, so none counts as unsaved.
  function release(): void {
    released = true;
    persistedUpdates = localUpdates;
    batchMarks.clear();
    if (snapshotTimer !== null) clearTimeout(snapshotTimer);
    snapshotTimer = null;
    publishDevice();
  }

  async function compact(): Promise<void> {
    if (released || !isStorageEncryptionReady()) return;
    if (discardedRecovery.get(ydoc)?.has(storageGeneration())) return;
    // Nothing local happened: no edit, no hydrated row. A snapshot would only
    // add a row of server state that later reads as a phantom draft.
    if (localUpdates === 0 && hydratedSeqs.size === 0 && unboundRows.size === 0) return;
    // Captured with the encode: any own row at or below this counter was
    // applied to the ydoc first, so the snapshot subsumes it. Rows outside
    // the selection (another tab's live writes, an own write landing after
    // this transaction, pending updates) stay in place and are re-applied by
    // a later hydrate, which is safe because Yjs updates are idempotent.
    const snapshotCounter = counter;
    const encodedAt = localUpdates;
    const generation = storageGeneration();
    const snapshotKey: UpdateKey = [
      contentType,
      contentId,
      generation,
      updateRowSeq(epoch, ++counter),
    ];
    try {
      const blob = await sealRow(binding, snapshotKey, snapshotRow(Y.encodeStateAsUpdate(ydoc)));
      // Pending rows read as format 1 go bound in the same transaction as the snapshot.
      const rebound = await Promise.all(
        [...unboundRows].flatMap((updateId) => {
          const update = tracked.get(updateId);
          if (!update) return [];
          const key = pendingKey(update.generation, updateId);
          return [
            sealRow(binding, key, pendingRow(updateId, update)).then((sealed) => ({
              updateId,
              update,
              key,
              sealed,
            })),
          ];
        }),
      );
      if (generation !== storageGeneration()) return;
      let removable: string[] = [];
      const written: string[] = [];
      await writeRows(async (store, requests) => {
        const keys = (await store.getAllKeys(rangeFor(contentType, contentId))) as UpdateKey[];
        removable = selectCompactableSeqs(
          snapshotSeqs(keys, generation),
          epoch,
          snapshotCounter,
          hydratedSeqs,
        );
        for (const seq of removable)
          requests.push(store.delete([contentType, contentId, generation, seq]));
        requests.push(store.put(blob, snapshotKey));
        // A checkpoint that retired the update meanwhile already queued its row's deletion.
        for (const row of rebound) {
          if (tracked.get(row.updateId) !== row.update) continue;
          requests.push(store.put(row.sealed, row.key));
          written.push(row.updateId);
        }
      });
      for (const seq of removable) hydratedSeqs.delete(seq);
      for (const updateId of written) unboundRows.delete(updateId);
      storageFailed = false;
      persistedUpdates = Math.max(persistedUpdates, encodedAt);
      snapshotStored();
    } catch (err) {
      console.warn("[realtime] encrypted persistence compact failed", err);
      storageFailed = true;
    }
    publishDevice();
  }

  async function clear(): Promise<void> {
    if (released || !isStorageEncryptionReady()) return;
    try {
      const generation = storageGeneration();
      await writeRows(async (store, requests) => {
        const keys = (await store.getAllKeys(rangeFor(contentType, contentId))) as UpdateKey[];
        const removable = selectCompactableSeqs(
          snapshotSeqs(keys, generation),
          epoch,
          counter,
          hydratedSeqs,
        );
        for (const seq of removable)
          requests.push(store.delete([contentType, contentId, generation, seq]));
      });
      hydratedSeqs.clear();
    } catch (err) {
      console.warn("[realtime] encrypted persistence clear failed", err);
      storageFailed = true;
    }
  }

  async function flush(): Promise<void> {
    if (localUpdates > persistedUpdates) snapshotRequested = true;
    snapshotUrgent = snapshotRequested;
    lastWriteFailed = false;
    requestWrite();
    await settleWrites();
  }

  function destroy(options?: { discard?: boolean; checkpointed?: boolean }): Promise<void> {
    if (destroyPromise) return destroyPromise;
    destroyed = true;
    checkpointedClose = Boolean(options?.checkpointed);
    ydoc.off("beforeTransaction", onBeforeTransaction);
    ydoc.off("update", onUpdate);
    unsubscribeCoverage();
    window.removeEventListener(ENCRYPTION_REKEY_EVENT, handleRekey);
    window.removeEventListener(ENCRYPTION_READY_EVENT, handleReady);
    window.removeEventListener(ENCRYPTION_TEARDOWN_EVENT, publishDevice);
    window.removeEventListener("pagehide", handlePageHide);
    document.removeEventListener("visibilitychange", handleVisibility);
    if (snapshotTimer !== null) clearTimeout(snapshotTimer);
    snapshotTimer = null;
    requestWrite();
    // A document of an organization whose grant ended leaves no cache once nothing of it waits.
    const finish = () =>
      options?.discard || (lostOrganizations.has(binding.organizationId) && !holdsUncheckpointed())
        ? clear()
        : compact();
    const disposal = settleWrites()
      .then(finish)
      .then(() => {
        // Whatever no checkpoint covers stays with the drain until one does.
        if (
          opts.scope &&
          !released &&
          tracked.size > 0 &&
          isStorageEncryptionReady() &&
          !storageFailed
        )
          handOffPendingDoc(opts.scope);
      })
      // Another session may claim this one's rows once its last write has landed.
      .finally(releaseRows);
    pendingDisposals.set(docKey, disposal);
    destroyPromise = disposal.finally(() => {
      if (pendingDisposals.get(docKey) === disposal) pendingDisposals.delete(docKey);
      // The unload guard stays until the final write has landed.
      window.removeEventListener("beforeunload", handleBeforeUnload);
      sessions.delete(session);
      if (sessions.size === 0 && recoverySessions.get(docKey) === sessions)
        recoverySessions.delete(docKey);
      publishDevice();
    });
    return destroyPromise;
  }

  const requeueAll = () => {
    if (released) return;
    if (localUpdates > 0) snapshotRequested = true;
    for (const [updateId, update] of tracked) {
      rowChanges.set(updateId, { generation: update.generation, row: update });
    }
    lastWriteFailed = false;
    requestWrite();
    publishDevice();
  };
  const handleRekey = (event: Event) => {
    if (!rekeyCovers(event, binding.organizationId)) return;
    // The rows of this document are gone, so seqs recorded by hydrate no
    // longer exist; this session's edits and pending updates re-seed it.
    hydratedSeqs.clear();
    requeueAll();
  };
  const handleReady = () => requeueAll();
  const handlePageHide = () => {
    void flush();
  };
  const handleVisibility = () => {
    if (document.visibilityState === "hidden") void flush();
  };
  const handleBeforeUnload = (event: BeforeUnloadEvent) => {
    void flush();
    if (!atRisk()) return;
    event.preventDefault();
    event.returnValue = "";
  };

  ydoc.on("beforeTransaction", onBeforeTransaction);
  ydoc.on("update", onUpdate);
  window.addEventListener(ENCRYPTION_REKEY_EVENT, handleRekey);
  window.addEventListener(ENCRYPTION_READY_EVENT, handleReady);
  window.addEventListener(ENCRYPTION_TEARDOWN_EVENT, publishDevice);
  window.addEventListener("pagehide", handlePageHide);
  document.addEventListener("visibilitychange", handleVisibility);
  window.addEventListener("beforeunload", handleBeforeUnload);
  const sessions = recoverySessions.get(docKey) ?? new Set<RecoverySession>();
  recoverySessions.set(docKey, sessions);
  sessions.add(session);
  const attached = transport();
  if (attached) session.link(attached);
  publishDevice();

  const markCheckpointed = async () => {
    await settleWrites();
    if (!destroyed && checkpointedNow()) await compact();
  };
  return {
    hydrate,
    compact,
    markCheckpointed,
    flush,
    quarantine,
    settleLostAccess,
    isDirty: () => dirty || hydratedDirty,
    destroy,
  };
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i += 8192) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return btoa(binary);
}
