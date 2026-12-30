/**
 * Encrypted device copy of synced projects, so a project opens from disk and asks only for what
 * changed. The sync works without it: over plain HTTP there is no Web Crypto and nothing is kept.
 *
 * A project is a log of the pages the feed sent, replayed on load. A page costs one small write
 * however large the project is, and the log is folded into plain chunks once it grows long.
 */

import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import { TaskSchema } from "@uniffy/proto/projects/v1/projects_pb";
import type { Task } from "@/features/projects/types/project";
import type { SerializedTag } from "@/features/tags";
import {
  decryptFromStorage,
  encryptForStorage,
  ENCRYPTION_READY_EVENT,
  isStorageEncryptionReady,
  registerEncryptedDatabase,
} from "@/shared/crypto/storageEncryption";
import { nextTask } from "@/shared/utils/nextTask";
import { randomUUID } from "@/shared/utils/uuid";

export interface TaskCacheScope {
  organizationId: string;
  userId: string;
  projectId: string;
}

type OrganizationScope = Omit<TaskCacheScope, "projectId">;

/** What one or more pages of the feed add, and where they end. */
export interface TaskCachePage {
  tasks: Task[];
  tags: SerializedTag[];
  removedTaskIds: string[];
  cursor: string;
  /** Every live task is in the log, as of the cursor. */
  complete: boolean;
}

export type StoredTaskSet = Omit<TaskCachePage, "removedTaskIds">;

interface SetRow {
  key: string;
  organization: string;
  userId: string;
  projectId: string;
  /** Changes with every write. Two tabs can hold one project, and only the one that wrote last may append. */
  revision: string;
  chunks: number;
  /** Chunk count at which the log is folded; zero while the first load runs. */
  foldAt: number;
  format: string;
  savedAt: number;
}

interface ChunkRow {
  key: string;
  seq: number;
  data: ArrayBuffer;
}

interface TaskDatabase extends DBSchema {
  sets: {
    key: string;
    value: SetRow;
    indexes: { organization: string; userId: string; savedAt: number };
  };
  chunks: { key: [string, number]; value: ChunkRow };
}

const DATABASE = "uniffy-project-tasks";
const TASKS_PER_CHUNK = 1000;
const PAGES_BEFORE_FOLD = 200;
/** The server refuses an older cursor, so an older copy is only bytes on the device. */
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const KEY_WAIT_MS = 1500;
/** Decoding stops for input and paint this often. */
const DECODE_SLICE_MS = 30;

/** Raise when the stored shape of a task changes. A contract change is noticed by itself. */
const TASK_SHAPE = 1;
const FORMAT = `${TASK_SHAPE}:${TaskSchema.fields.map((field) => `${field.number}.${field.name}`).join(",")}`;

const revisions = new Map<string, string>();
const queues = new Map<string, Promise<unknown>>();
const clears = new Map<string, number>();
let database: Promise<IDBPDatabase<TaskDatabase>> | undefined;
let expiredDropped = false;

const organizationKey = ({ userId, organizationId }: OrganizationScope) =>
  `${userId}:${organizationId}`;
const setKey = (scope: TaskCacheScope) => `${organizationKey(scope)}:${scope.projectId}`;
const chunkRange = (key: string) => IDBKeyRange.bound([key, -Infinity], [key, Infinity]);
/** Binds a chunk to its user, organization and project; a row copied elsewhere fails to decrypt. */
const additionalData = (key: string) => new TextEncoder().encode(`uniffy-project-tasks|${key}`);

/** Runs before the database is deleted, here or by another tab, so what this tab knows of it goes. */
async function closeDatabase(): Promise<void> {
  const open = database;
  database = undefined;
  revisions.clear();
  (await open?.catch(() => undefined))?.close();
}

registerEncryptedDatabase(DATABASE, closeDatabase, deleteOrganization);
function openDatabase(): Promise<IDBPDatabase<TaskDatabase>> {
  database ??= openDB<TaskDatabase>(DATABASE, 1, {
    upgrade(db) {
      const sets = db.createObjectStore("sets", { keyPath: "key" });
      sets.createIndex("organization", "organization");
      sets.createIndex("userId", "userId");
      sets.createIndex("savedAt", "savedAt");
      db.createObjectStore("chunks", { keyPath: ["key", "seq"] });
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

/** The key arrives shortly after sign in; a project opened before that waits rather than reload. */
function encryptionReady(): Promise<boolean> {
  if (isStorageEncryptionReady()) return Promise.resolve(true);
  return new Promise((resolve) => {
    const settle = () => {
      clearTimeout(timer);
      window.removeEventListener(ENCRYPTION_READY_EVENT, settle);
      resolve(isStorageEncryptionReady());
    };
    const timer = setTimeout(settle, KEY_WAIT_MS);
    window.addEventListener(ENCRYPTION_READY_EVENT, settle);
  });
}

/** Counts the clears that cover a project, so a write that was under way when one ran is dropped. */
function clearCount(scope: TaskCacheScope): string {
  return [scope.userId, organizationKey(scope), setKey(scope)]
    .map((key) => clears.get(key) ?? 0)
    .join(":");
}

function noteClear(key: string): void {
  clears.set(key, (clears.get(key) ?? 0) + 1);
}

/** One task at a time per project, in the order asked for. */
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
  console.warn(`[projects] task cache ${action} failed`, error);
}

async function deleteSets(
  pick: (db: IDBPDatabase<TaskDatabase>) => Promise<string[]>,
): Promise<void> {
  const db = await openDatabase();
  const keys = await pick(db);
  if (keys.length === 0) return;
  for (const key of keys) revisions.delete(key);
  const tx = db.transaction(["sets", "chunks"], "readwrite");
  await Promise.all([
    ...keys.map((key) => tx.objectStore("sets").delete(key)),
    ...keys.map((key) => tx.objectStore("chunks").delete(chunkRange(key))),
    tx.done,
  ]);
}

async function readSet(
  scope: TaskCacheScope,
): Promise<{ stored: StoredTaskSet; row: SetRow } | "unusable" | null> {
  const key = setKey(scope);
  const db = await openDatabase();
  const tx = db.transaction(["sets", "chunks"]);
  const [row, chunks] = await Promise.all([
    tx.objectStore("sets").get(key),
    tx.objectStore("chunks").getAll(chunkRange(key)),
  ]);
  if (!row) return null;
  if (row.format !== FORMAT || row.savedAt < Date.now() - MAX_AGE_MS) return "unusable";

  const tasks = new Map<string, Task>();
  const tags = new Map<string, SerializedTag>();
  let last: TaskCachePage | null = null;
  let sliceEnd = performance.now() + DECODE_SLICE_MS;
  for (const chunk of chunks) {
    if (performance.now() >= sliceEnd) {
      await nextTask();
      sliceEnd = performance.now() + DECODE_SLICE_MS;
    }
    const page = await decryptFromStorage<TaskCachePage>(
      scope.organizationId,
      chunk.data,
      additionalData(key),
    );
    for (const task of page.tasks) tasks.set(task.id, task);
    for (const tag of page.tags) tags.set(tag.id, tag);
    for (const taskId of page.removedTaskIds) tasks.delete(taskId);
    last = page;
  }
  if (!last || chunks.length !== row.chunks) return "unusable";
  const { cursor, complete } = last;
  return {
    stored: { tasks: [...tasks.values()], tags: [...tags.values()], cursor, complete },
    row,
  };
}

function encrypted(scope: TaskCacheScope, pages: readonly TaskCachePage[]): Promise<ArrayBuffer[]> {
  const bound = additionalData(setKey(scope));
  return Promise.all(pages.map((page) => encryptForStorage(scope.organizationId, page, bound)));
}

/** The whole set as plain chunks. The cursor of the last one counts, so the others carry it too. */
function chunksOf({ tasks, tags, cursor, complete }: StoredTaskSet): TaskCachePage[] {
  const pages: TaskCachePage[] = [];
  for (let start = 0; start === 0 || start < tasks.length; start += TASKS_PER_CHUNK) {
    pages.push({
      tasks: tasks.slice(start, start + TASKS_PER_CHUNK),
      tags: start === 0 ? tags : [],
      removedTaskIds: [],
      cursor,
      complete,
    });
  }
  return pages;
}

/**
 * Writes pages behind the log, or in its place. Nothing is written when another tab has written
 * since: this page continues from tasks that the stored log does not end with.
 */
async function writePages(
  scope: TaskCacheScope,
  pages: readonly TaskCachePage[],
  { replace, clearedBefore }: { replace: boolean; clearedBefore: string },
): Promise<SetRow | null> {
  const key = setKey(scope);
  const expected = revisions.get(key);
  if (!replace && expected === undefined) return null;
  const data = await encrypted(scope, pages);
  const db = await openDatabase();
  if (clearCount(scope) !== clearedBefore || !isStorageEncryptionReady()) return null;

  const tx = db.transaction(["sets", "chunks"], "readwrite");
  const sets = tx.objectStore("sets");
  const chunks = tx.objectStore("chunks");
  const held = await sets.get(key);
  if (!replace && held?.revision !== expected) {
    revisions.delete(key);
    await tx.done;
    return null;
  }
  const start = replace || !held ? 0 : held.chunks;
  const count = start + data.length;
  const foldAt = replace || !held ? 0 : held.foldAt;
  const row: SetRow = {
    key,
    organization: organizationKey(scope),
    userId: scope.userId,
    projectId: scope.projectId,
    revision: randomUUID(),
    chunks: count,
    // The pages of the first load are the base of the log, not changes to fold into it.
    foldAt: foldAt || (pages[pages.length - 1].complete ? count + PAGES_BEFORE_FOLD : 0),
    format: FORMAT,
    savedAt: Date.now(),
  };
  await Promise.all([
    replace && chunks.delete(chunkRange(key)),
    ...data.map((bytes, index) => chunks.put({ key, seq: start + index, data: bytes })),
    sets.put(row),
    tx.done,
  ]);
  revisions.set(key, row.revision);
  return row;
}

async function fold(scope: TaskCacheScope): Promise<void> {
  const clearedBefore = clearCount(scope);
  const read = await readSet(scope);
  if (!read || read === "unusable" || read.row.revision !== revisions.get(setKey(scope))) return;
  await writePages(scope, chunksOf(read.stored), { replace: true, clearedBefore });
}

/** The stored copy of a project, or null when there is none this session can use. */
export async function loadStoredTasks(scope: TaskCacheScope): Promise<StoredTaskSet | null> {
  if (!isSupported() || !(await encryptionReady())) return null;
  const key = setKey(scope);
  return inOrder(key, async () => {
    try {
      if (!expiredDropped) {
        expiredDropped = true;
        const oldest = IDBKeyRange.upperBound(Date.now() - MAX_AGE_MS);
        await deleteSets((db) => db.getAllKeysFromIndex("sets", "savedAt", oldest));
      }
      const read = await readSet(scope);
      if (read === null) return null;
      if (read === "unusable") {
        await deleteSets(async () => [key]);
        return null;
      }
      revisions.set(key, read.row.revision);
      return read.stored;
    } catch (error) {
      warn("read", error);
      await deleteSets(async () => [key]).catch(() => undefined);
      return null;
    }
  });
}

/** Adds a page of the feed; `replace` starts the copy over with the first page of a snapshot. */
export async function storeTaskPage(
  scope: TaskCacheScope,
  page: TaskCachePage,
  { replace }: { replace: boolean },
): Promise<void> {
  if (!isSupported() || !isStorageEncryptionReady()) return;
  const clearedBefore = clearCount(scope);
  const key = setKey(scope);
  return inOrder(key, async () => {
    try {
      const row = await writePages(scope, [page], { replace, clearedBefore });
      if (row && row.foldAt > 0 && row.chunks >= row.foldAt) await fold(scope);
    } catch (error) {
      // Usually a full disk. A log with a gap would hide changes, so the copy goes.
      warn("write", error);
      await deleteSets(async () => [key]).catch(() => undefined);
    }
  });
}

async function clear(
  clearedKey: string,
  pick: (db: IDBPDatabase<TaskDatabase>) => Promise<string[]>,
): Promise<void> {
  noteClear(clearedKey);
  if (!isSupported()) return;
  try {
    await deleteSets(pick);
  } catch (error) {
    warn("clear", error);
  }
}

export function dropStoredTasks(scope: TaskCacheScope): Promise<void> {
  const key = setKey(scope);
  return clear(key, async () => [key]);
}

/** Everything the user has on this device, or one organization of it. */
export function clearStoredTasks(userId: string, organizationId?: string): Promise<void> {
  if (!organizationId) {
    return clear(userId, (db) => db.getAllKeysFromIndex("sets", "userId", userId));
  }
  return deleteOrganization(userId, organizationId).catch((error) => warn("clear", error));
}

async function deleteOrganization(userId: string, organizationId: string): Promise<void> {
  const organization = organizationKey({ userId, organizationId });
  noteClear(organization);
  if (!isSupported()) return;
  await deleteSets((db) => db.getAllKeysFromIndex("sets", "organization", organization));
}

/** Drops the copies of projects the person can no longer open. */
export async function keepStoredProjects(
  scope: OrganizationScope,
  projectIds: readonly string[],
): Promise<void> {
  if (!isSupported()) return;
  try {
    const db = await openDatabase();
    const rows = await db.getAllFromIndex("sets", "organization", organizationKey(scope));
    const open = new Set(projectIds);
    const lost = rows.filter((row) => !open.has(row.projectId));
    await Promise.all(lost.map(({ projectId }) => dropStoredTasks({ ...scope, projectId })));
  } catch (error) {
    warn("cleanup", error);
  }
}
