import * as Y from "yjs";
import { fromBase64, toBase64 } from "@core/base64";

import {
  chunkedDraftKeys,
  type ChunkedRecord,
  clearChunkedDrafts,
  deleteChunkedIndex,
  deleteChunkedManifest,
  isChunked,
  readChunkedRecords,
  readChunks,
  removeChunkedRecords,
} from "@shared/realtime/chunkedDrafts";
import {
  clearEncryptedDrafts,
  decryptDraft,
  decryptUpdate,
  deleteEncryptedDrafts,
  deleteUpdateRecords,
  draftUser,
  encryptedDraftRecords,
  listEncryptedDraftKeys,
  openDraftKey,
  replaceEncryptedDraft,
  updateRecords,
  writeUpdateRecords,
  type EncryptedDraftRecord,
  type UpdateRecordWrite,
} from "@shared/realtime/encryptedDraftStore";
import type {
  RealtimeDocState,
  RetainedUpdate,
  UpdateCoverageEvent,
} from "@shared/realtime/multiplexer";

const writes = new Map<string, Promise<void>>();
// A queued draft write encodes its documents when it runs, once per write; bytes come from callers
// that destroy their document right after saving it.
type DraftSource = { doc: Y.Doc; generation: string } | Uint8Array;
const pendingWrites = new Map<string, { sources: DraftSource[]; promise: Promise<void> }>();
const coverageWrites = new Map<
  string,
  { writes: Map<string, UpdateRecordWrite>; promise: Promise<void> | null }
>();
const signedOut = new Set<string>();
const saveListeners = new Set<(key: string) => void>();
// Recovered-draft id of a generation that only retained updates still hold.
const RETAINED_DRAFT_PREFIX = "retained.";
// Lineage of a document copy kept after view access went; it waits for the user, never a drain.
const RECOVERY_GENERATION_PREFIX = "recovery:";

/** Lineages a drain may replay: neither pre-sync text nor a copy kept after lost access. */
export function isDrainableGeneration(generation: string): boolean {
  return !generation.startsWith("unmerged:") && !generation.startsWith(RECOVERY_GENERATION_PREFIX);
}

export function isDraftStorageActive(userId: string): boolean {
  return !signedOut.has(userId);
}

export function resumeDraftStorage(userId: string): void {
  signedOut.delete(userId);
}

export async function listDraftKeys(userId: string): Promise<string[]> {
  const chunked = await chunkedDraftKeys(userId);
  return [...new Set([...chunked, ...(await listEncryptedDraftKeys(userId))])];
}

/**
 * Moves drafts kept as SecureStore chunks into the encrypted store, one record at a time, so a run
 * that was cut short is finished by the next one.
 */
export async function importChunkedDrafts(userId: string): Promise<void> {
  const keys = await chunkedDraftKeys(userId);
  if (keys.length === 0) return;
  let complete = true;
  for (const key of keys) {
    await queue(key, async () => {
      if (signedOut.has(userId)) return;
      // The first key opens only after a cleared organization lost its rows and chunks.
      await openDraftKey(key);
      let records = await readChunkedRecords(key);
      for (const record of records) {
        // Signing out deletes the chunks, and a row written now would come back with the user.
        if (signedOut.has(userId)) return;
        const encoded = await readChunks(key, record);
        // Without all of its chunks a record can never be read again.
        if (encoded !== null) await replaceEncryptedDraft(key, record, fromBase64(encoded), []);
        await removeChunkedRecords(key, records, [record]);
        records = records.filter((other) => other !== record);
      }
      await deleteChunkedManifest(key);
    }).catch((error) => {
      complete = false;
      console.warn("[realtime] stored draft could not be moved", error);
    });
  }
  if (complete && !signedOut.has(userId)) await deleteChunkedIndex(userId);
}

export async function clearUserDrafts(userId: string): Promise<void> {
  signedOut.add(userId);
  await settleDraftWrites();
  for (const key of coverageWrites.keys())
    if (draftUser(key) === userId) coverageWrites.delete(key);
  try {
    await clearEncryptedDrafts(userId);
  } finally {
    await clearChunkedDrafts(userId);
  }
}

/** Resolves once every queued draft and retained-update write has landed or failed. */
export async function settleDraftWrites(): Promise<void> {
  await Promise.allSettled(writes.values());
}

/** Fires with the document key after each stored draft save. */
export function subscribeDraftSaves(listener: (key: string) => void): () => void {
  saveListeners.add(listener);
  return () => {
    saveListeners.delete(listener);
  };
}

/** Drops a generation's device copy after a session or drain saw every own edit checkpointed. `isSaved`
 * tells whether that still holds when the queue gets to it. */
export function discardGeneration(
  key: string,
  generation: string,
  isSaved: () => boolean = () => true,
): Promise<void> {
  return queue(key, async () => {
    if (!isSaved()) return;
    // Retained updates still waiting for a checkpoint keep their generation's draft.
    if ((await updateRecords(key)).some((record) => record.generation === generation)) return;
    const records = await readRecords(key);
    const removed = records.filter((item) => item.generation === generation);
    await removeRecords(key, records, removed);
  });
}

/**
 * Persists own updates no checkpoint covers: raw bytes from the first local event, removal once a
 * checkpoint covers them. A receipt changes nothing on the device, since a restart replays every
 * retained update under its id. Writes coalesce while one is in flight; a failed batch rejects and
 * rejoins the next one.
 */
export function recordCoverage(
  key: string,
  generation: RealtimeDocState["generation"],
  events: readonly UpdateCoverageEvent[],
): Promise<void> {
  if (signedOut.has(draftUser(key))) return Promise.resolve();
  let queued = coverageWrites.get(key);
  if (!queued) {
    queued = { writes: new Map(), promise: null };
    coverageWrites.set(key, queued);
  }
  for (const event of events) {
    if (event.coverage === "checkpointed")
      queued.writes.set(event.updateId, { kind: "delete", updateId: event.updateId });
    // Without a generation the update can never replay, exactly like an unsaved draft.
    else if (event.coverage === "local" && generation)
      queued.writes.set(event.updateId, {
        kind: "put",
        record: { updateId: event.updateId, generation, editedAt: event.editedAt },
        update: event.update,
      });
  }
  if (queued.promise) return queued.promise;
  const batch = queued;
  const promise = queue(key, async () => {
    batch.promise = null;
    const pending = batch.writes;
    batch.writes = new Map();
    if (!pending.size || signedOut.has(draftUser(key))) return;
    try {
      await writeUpdateRecords(key, [...pending.values()]);
    } catch (error) {
      for (const [updateId, write] of batch.writes) pending.set(updateId, write);
      batch.writes = pending;
      throw error;
    }
  });
  batch.promise = promise;
  return promise;
}

/**
 * The user can no longer view the document, and the server keeps what it accepted. With every own
 * update known to be accepted the generation's device copy goes; otherwise it moves whole to a
 * recovery lineage that stays a recovered draft. Either way no drain replays it again, and a copy
 * that cannot be read stays where it is.
 */
export function settleLostAccess(
  key: string,
  generation: string,
  keepDraft: boolean,
): Promise<void> {
  if (signedOut.has(draftUser(key))) return Promise.resolve();
  return queue(key, async () => {
    const records = await readRecords(key);
    const lineage = records.filter((record) => record.generation === generation);
    if (keepDraft) {
      const updates: Uint8Array[] = [];
      for (const record of lineage) updates.push(fromBase64(await readRecord(key, record)));
      for (const record of await updateRecords(key))
        if (record.generation === generation) updates.push(await decryptUpdate(key, record));
      if (updates.length) {
        const id = `${RECOVERY_GENERATION_PREFIX}${Date.now()}.${Math.random().toString(36).slice(2)}`;
        await replaceEncryptedDraft(
          key,
          { id, generation: id },
          Y.mergeUpdates(updates),
          lineage.filter((record) => "ciphertext" in record).map((record) => record.id),
        );
        await removeChunkedRecords(key, records, lineage);
        await deleteUpdateRecords(key, generation);
        return;
      }
    }
    await removeRecords(key, records, lineage);
    await deleteUpdateRecords(key, generation);
  });
}

/** Uncheckpointed own updates of one generation in creation order, for replay under their ids. */
export function readRetainedUpdates(key: string, generation: string): Promise<RetainedUpdate[]> {
  return queue(key, async () => {
    const retained: RetainedUpdate[] = [];
    if ((await updateRecords(key)).length) await openDraftKey(key);
    for (const record of await updateRecords(key)) {
      if (record.generation !== generation) continue;
      try {
        const update = await decryptUpdate(key, record);
        retained.push({ updateId: record.updateId, update, editedAt: record.editedAt });
      } catch (error) {
        console.warn("[realtime] retained update could not be read", error);
      }
    }
    return retained;
  });
}

type DraftRecord = EncryptedDraftRecord | ChunkedRecord;
export interface MobileRecoveredDraft {
  id: string;
  generation: string;
  base: string | null;
  text: string;
  update: string;
}

async function readRecords(key: string): Promise<DraftRecord[]> {
  return [...(await readChunkedRecords(key)), ...(await encryptedDraftRecords(key))];
}

async function readRecord(key: string, record: DraftRecord): Promise<string> {
  if (!isChunked(record)) return decryptDraft(key, record);
  await openDraftKey(key);
  const encoded = await readChunks(key, record);
  if (encoded === null) throw new Error("Incomplete stored draft");
  return encoded;
}

export function saveTextDraft(
  key: string,
  text: string,
  base: string | null,
  lineage: string,
): Promise<void> {
  const draft = new Y.Doc();
  draft.getMap("doc_meta").set("generation", `unmerged:${lineage}`);
  draft.getMap("draft_meta").set("base", base);
  draft.getText("markdown").insert(0, text);
  const saved = saveDraftNow(key, draft);
  draft.destroy();
  return saved;
}

function docGeneration(doc: Y.Doc): string {
  return String(doc.getMap("doc_meta").get("generation") ?? "");
}

/** Saves the document as it stands when the queued write runs, so typing that keeps saving
 * while a write is in flight costs one encode per write. The caller keeps `doc` alive until the
 * returned promise settles; use {@link saveDraftNow} for a document about to be destroyed. */
export function saveDraft(key: string, doc: Y.Doc): Promise<void> {
  return queueDraft(key, docGeneration(doc), doc.guid, { doc, generation: docGeneration(doc) });
}

/** Encodes now, for a caller that destroys the document right after saving it. */
export function saveDraftNow(key: string, doc: Y.Doc): Promise<void> {
  return queueDraft(key, docGeneration(doc), doc.guid, Y.encodeStateAsUpdate(doc));
}

function encodeSources(sources: readonly DraftSource[]): Uint8Array | null {
  const updates: Uint8Array[] = [];
  for (const source of sources) {
    if (source instanceof Uint8Array) updates.push(source);
    // A document that moved to another generation belongs to that generation's own write.
    else if (docGeneration(source.doc) === source.generation)
      updates.push(Y.encodeStateAsUpdate(source.doc));
  }
  if (updates.length === 0) return null;
  return updates.length === 1 ? updates[0] : Y.mergeUpdates(updates);
}

function queueDraft(
  key: string,
  generation: string,
  guid: string,
  source: DraftSource,
): Promise<void> {
  if (signedOut.has(draftUser(key))) return Promise.resolve();
  if (!generation) return Promise.resolve();
  const pendingKey = `${key}:${generation}`;
  const queued = pendingWrites.get(pendingKey);
  if (queued) {
    // An unmerged lineage keeps only its newest text; a known generation merges every writer.
    if (generation.startsWith("unmerged:")) queued.sources = [source];
    else if (
      source instanceof Uint8Array ||
      !queued.sources.some((each) => !(each instanceof Uint8Array) && each.doc === source.doc)
    )
      queued.sources.push(source);
    return queued.promise;
  }
  const pending: { sources: DraftSource[]; promise: Promise<void> } = {
    sources: [source],
    promise: Promise.resolve(),
  };
  const id = `${guid}.${Date.now()}.${Math.random().toString(36).slice(2)}`;
  const write = (writes.get(key) ?? Promise.resolve())
    .catch(() => {})
    .then(async () => {
      pendingWrites.delete(pendingKey);
      const update = encodeSources(pending.sources);
      if (!update) return;
      const records = await readRecords(key);
      const replaced: DraftRecord[] = [];
      let merged = update;
      for (const record of records.filter((item) => item.generation === generation)) {
        try {
          // Closing before hydration must not replace the only offline copy with server state.
          const previous = fromBase64(await readRecord(key, record));
          if (generation.startsWith("unmerged:")) Y.decodeUpdate(previous);
          else merged = Y.mergeUpdates([merged, previous]);
          replaced.push(record);
        } catch (error) {
          console.warn("[realtime] stored draft retained after read failure", error);
        }
      }
      await replaceEncryptedDraft(
        key,
        { id, generation },
        merged,
        replaced.filter((record) => "ciphertext" in record).map((record) => record.id),
      );
      // Commit the encrypted replacement before retiring any SecureStore source bytes.
      await removeChunkedRecords(key, records, replaced);
    });
  pending.promise = write;
  pendingWrites.set(pendingKey, pending);
  trackWrite(key, write);
  void write.then(
    () => {
      for (const listener of saveListeners) listener(key);
    },
    (error) => console.warn("[realtime] draft storage failed", error),
  );
  return write;
}

function queue<T>(key: string, action: () => Promise<T>): Promise<T> {
  const result = (writes.get(key) ?? Promise.resolve()).catch(() => {}).then(action);
  trackWrite(
    key,
    result.then(
      () => {},
      () => {},
    ),
  );
  return result;
}

function trackWrite(key: string, write: Promise<void>): void {
  writes.set(key, write);
  void write
    .finally(() => {
      if (writes.get(key) === write) writes.delete(key);
    })
    .catch(() => {});
}

export function readStoredDrafts(key: string): Promise<MobileRecoveredDraft[]> {
  return queue(key, () => readDrafts(key));
}

/** Generations the device holds rows of, whether or not their key is open. */
export function storedGenerations(key: string): Promise<string[]> {
  return queue(key, async () => (await storedRows(key)).map((row) => row.generation));
}

async function storedRows(key: string) {
  return [...(await readRecords(key)), ...(await updateRecords(key))];
}

export function discardDraft(key: string, id: string): Promise<void> {
  return queue(key, async () => {
    if (id.startsWith(RETAINED_DRAFT_PREFIX)) {
      await deleteUpdateRecords(key, id.slice(RETAINED_DRAFT_PREFIX.length));
      return;
    }
    const records = await readRecords(key);
    const record = records.find((item) => item.id === id);
    if (!record) return;
    await removeRecords(key, records, [record]);
    // A discarded generation never replays, so its retained updates go with its last draft.
    if (!records.some((item) => item !== record && item.generation === record.generation))
      await deleteUpdateRecords(key, record.generation);
  });
}

async function removeRecords(
  key: string,
  records: DraftRecord[],
  removed: DraftRecord[],
): Promise<void> {
  await deleteEncryptedDrafts(
    key,
    removed.filter((record) => "ciphertext" in record).map((record) => record.id),
  );
  await removeChunkedRecords(key, records, removed);
}

export function restoreDraft(
  key: string,
  doc: Y.Doc,
  origin: unknown,
  isActive: () => boolean = () => true,
): Promise<MobileRecoveredDraft[]> {
  return queue(key, async () => {
    const drafts = await readDrafts(key);
    if (!isActive()) return [];
    const generation = String(doc.getMap("doc_meta").get("generation") ?? "");
    for (const draft of drafts) {
      if (generation && draft.generation === generation) {
        Y.applyUpdate(doc, fromBase64(draft.update), origin);
      }
    }
    return drafts.filter(
      (draft) =>
        draft.generation !== generation && draft.text !== doc.getText("markdown").toString(),
    );
  });
}

async function readDrafts(key: string): Promise<MobileRecoveredDraft[]> {
  if ((await storedRows(key)).length) await openDraftKey(key);
  const records = await readRecords(key);
  const recovered: MobileRecoveredDraft[] = [];
  for (const record of records) {
    if (!record.generation) continue;
    try {
      const draft = describeDraft(await readRecord(key, record));
      recovered.push({ id: record.id, generation: record.generation, ...draft });
    } catch (error) {
      console.warn("[realtime] stored draft could not be read", error);
    }
  }
  // Retained updates are a draft of their own when no readable snapshot holds their generation.
  const retained = new Map<string, Uint8Array[]>();
  for (const record of await updateRecords(key)) {
    if (recovered.some((draft) => draft.generation === record.generation)) continue;
    try {
      const update = await decryptUpdate(key, record);
      retained.set(record.generation, [...(retained.get(record.generation) ?? []), update]);
    } catch (error) {
      console.warn("[realtime] retained update could not be read", error);
    }
  }
  for (const [generation, updates] of retained) {
    const draft = describeDraft(toBase64(Y.mergeUpdates(updates)));
    recovered.push({ id: `${RETAINED_DRAFT_PREFIX}${generation}`, generation, ...draft });
  }
  return recovered;
}

function describeDraft(encoded: string): Omit<MobileRecoveredDraft, "id" | "generation"> {
  const draft = new Y.Doc();
  try {
    Y.applyUpdate(draft, fromBase64(encoded));
    const base = draft.getMap("draft_meta").get("base");
    return {
      base: typeof base === "string" ? base : null,
      text: draft.getText("markdown").toString(),
      update: encoded,
    };
  } finally {
    draft.destroy();
  }
}
