import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { openDB } from "idb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UploadStatus } from "@uniffy/proto/files/v1/files_pb";
import type { UploadRecord, UploadScope } from "@/features/files/upload/uploadTypes";
import { installWebLocks } from "@/features/realtime/__tests__/webLocks";

const mocks = vi.hoisted(() => ({
  uploadChunks: vi.fn(),
  abort: vi.fn(),
  initiate: vi.fn(),
  complete: vi.fn(),
  abortUpload: vi.fn(),
  getUploadStatus: vi.fn(),
}));

vi.mock("@/features/files/workers", () => ({
  fileWorkerManager: {
    isInitialized: () => true,
    init: () => undefined,
    uploadChunks: mocks.uploadChunks,
    abort: mocks.abort,
  },
}));

vi.mock("@/features/files/api/filesApi", () => ({
  filesApi: {
    initiateUpload: mocks.initiate,
    completeUpload: mocks.complete,
    abortUpload: mocks.abortUpload,
    getUploadStatus: mocks.getUploadStatus,
  },
}));

vi.mock("@/config/api", () => ({
  getAccessToken: () => "token",
  refreshAccessToken: async () => "token",
}));

vi.mock("@/config/env", () => ({ env: { apiBaseUrl: "http://test" } }));

const ALICE_ORG_1: UploadScope = { userId: "alice", organizationId: "org-1" };
const ALICE_ORG_2: UploadScope = { userId: "alice", organizationId: "org-2" };
const BOB_ORG_1: UploadScope = { userId: "bob", organizationId: "org-1" };
const DEVICE_SEED = new Uint8Array(32).fill(3);

type Engine = typeof import("@/features/files/upload/uploadService") &
  typeof import("@/features/files/upload/uploadScope") &
  typeof import("@/features/files/upload/uploadStore") &
  typeof import("@/shared/crypto/storageEncryption");

let engine: Engine;
let uninstallWebLocks: () => void = () => undefined;

/** A fresh browser profile signed in as alice, with one module graph so the store and key agree. */
async function loadEngine(): Promise<Engine> {
  vi.resetModules();
  const encryption = await import("@/shared/crypto/storageEncryption");
  await encryption.initStorageEncryption(DEVICE_SEED, "alice");
  const store = await import("@/features/files/upload/uploadStore");
  const scope = await import("@/features/files/upload/uploadScope");
  const service = await import("@/features/files/upload/uploadService");
  return { ...encryption, ...store, ...scope, ...service };
}

function stored(
  scope: UploadScope,
  id: string,
  overrides: Partial<UploadRecord> = {},
): UploadRecord {
  return {
    id,
    filename: `${id}.bin`,
    mimeType: "application/octet-stream",
    context: "files",
    organizationId: scope.organizationId,
    userId: scope.userId,
    ownerTabId: "tab-closed",
    totalSize: 15,
    uploadedBytes: 0,
    progress: 0,
    status: "uploading",
    createdAt: 1,
    uploadId: `srv-${id}`,
    chunkSize: 5,
    totalChunks: 3,
    ...overrides,
  };
}

async function storeUpload(record: UploadRecord): Promise<void> {
  expect(await engine.putRecord(record)).toBe(true);
  expect(await engine.putBlob(record, new Blob([new Uint8Array(15).fill(9)]))).toBe(true);
}

async function rawKeys(store: "records" | "blobs" | "chunks"): Promise<string[]> {
  const db = await openDB("uniffy-uploads");
  const keys = (await db.getAllKeys(store)) as string[];
  db.close();
  return keys.sort();
}

function holdInAnotherTab(id: string): () => void {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  void navigator.locks.request(`uniffy:upload:${id}`, {}, () => held);
  return release;
}

beforeEach(async () => {
  vi.stubGlobal(
    "BroadcastChannel",
    class {
      postMessage() {}
      close() {}
    },
  );
  vi.stubGlobal("indexedDB", new IDBFactory());
  const local = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => local.get(key) ?? null,
    setItem: (key: string, value: string) => void local.set(key, String(value)),
    removeItem: (key: string) => void local.delete(key),
  });
  uninstallWebLocks = installWebLocks();
  mocks.uploadChunks.mockReset().mockReturnValue(new Promise<void>(() => undefined));
  mocks.abort.mockReset();
  mocks.abortUpload.mockReset().mockResolvedValue(undefined);
  mocks.initiate
    .mockReset()
    .mockResolvedValue({ uploadId: "srv-new", chunkSize: 1, totalChunks: 1 });
  mocks.complete.mockReset();
  mocks.getUploadStatus.mockReset().mockResolvedValue({
    status: UploadStatus.ACTIVE,
    completedChunks: [],
    totalChunks: 3,
  });
  engine = await loadEngine();
});

afterEach(() => {
  engine.uploadService.resetForScope();
  engine.teardownStorageEncryption();
  uninstallWebLocks();
  vi.unstubAllGlobals();
});

describe("upload recovery scope", () => {
  it("resumes only the tab's own scope and leaves uploads another tab holds", async () => {
    await storeUpload(stored(ALICE_ORG_1, "mine"));
    await storeUpload(stored(ALICE_ORG_2, "other-org"));
    await storeUpload(stored(BOB_ORG_1, "other-user"));
    await storeUpload(stored(ALICE_ORG_1, "other-tab"));
    const release = holdInAnotherTab("other-tab");

    await engine.uploadService.recover(ALICE_ORG_1);

    expect(engine.uploadService.getRecords().map((r) => r.id)).toEqual(["mine"]);
    await vi.waitFor(() => expect(mocks.uploadChunks).toHaveBeenCalledOnce());
    expect(mocks.getUploadStatus.mock.calls.map(([request]) => request.uploadId)).toEqual([
      "srv-mine",
    ]);
    expect(await rawKeys("records")).toEqual(["mine", "other-org", "other-tab", "other-user"]);
    release();
  });

  it("resetForScope forgets this tab's uploads and keeps every other tab's records", async () => {
    await storeUpload(stored(ALICE_ORG_1, "other-tab"));
    const release = holdInAnotherTab("other-tab");
    await engine.uploadService.recover(ALICE_ORG_1);
    const [handle] = engine.uploadService.enqueue([
      {
        file: new Blob([new Uint8Array(10)]),
        filename: "mine.bin",
        mimeType: "application/octet-stream",
        organizationId: "org-1",
        context: "files",
      },
    ]);
    await vi.waitFor(() => expect(mocks.uploadChunks).toHaveBeenCalledOnce());
    await vi.waitFor(async () => expect(await rawKeys("blobs")).toContain(handle.id));

    engine.uploadService.resetForScope();

    await expect(handle.done).rejects.toThrow("Upload cancelled");
    await vi.waitFor(async () => expect(await rawKeys("records")).toEqual(["other-tab"]));
    expect(await rawKeys("blobs")).toEqual(["other-tab"]);
    release();
  });
});

describe("upload purge", () => {
  beforeEach(async () => {
    await storeUpload(stored(ALICE_ORG_1, "alice-1"));
    await storeUpload(stored(ALICE_ORG_2, "alice-2"));
    await storeUpload(stored(BOB_ORG_1, "bob-1"));
    await engine.putChunk("rec-alice-1", 1, new Blob(["a"]), ALICE_ORG_1);
    await engine.putChunk("rec-alice-2", 1, new Blob(["a"]), ALICE_ORG_2);
    await engine.putChunk("rec-bob-1", 1, new Blob(["b"]), BOB_ORG_1);
    // Rows without an owner stamp cannot be told apart from the account's own.
    const db = await openDB("uniffy-uploads");
    await db.put("records", { id: "unowned", organizationId: "org-1", status: "uploading" });
    await db.put("chunks", { key: "rec-unowned:00000001", uploadId: "rec-unowned" });
    db.close();
  });

  it("purgeUser deletes the account's records, blobs and chunks and unowned rows only", async () => {
    await engine.uploadService.purgeUser("alice");

    expect(await rawKeys("records")).toEqual(["bob-1"]);
    expect(await rawKeys("blobs")).toEqual(["bob-1"]);
    expect(await rawKeys("chunks")).toEqual(["rec-bob-1:00000001"]);
  });

  it("purgeOrganization deletes only that organization's rows of the account", async () => {
    await engine.uploadService.purgeOrganization("org-1", "alice");

    expect(await rawKeys("records")).toEqual(["alice-2", "bob-1", "unowned"]);
    expect(await rawKeys("blobs")).toEqual(["alice-2", "bob-1"]);
    expect(await rawKeys("chunks")).toEqual([
      "rec-alice-2:00000001",
      "rec-bob-1:00000001",
      "rec-unowned:00000001",
    ]);
  });

  it("purgeOrganization without an account deletes every account's rows of the organization", async () => {
    await engine.uploadService.purgeOrganization("org-1");

    expect(await rawKeys("records")).toEqual(["alice-2"]);
    expect(await rawKeys("chunks")).toEqual(["rec-alice-2:00000001", "rec-unowned:00000001"]);
  });
});

describe("recording chunk encryption", () => {
  it("stores only ciphertext and authenticates scope, upload and part identity", async () => {
    const blob = new Blob(["private recording"], { type: "video/webm" });
    expect(await engine.putChunk("recording", 1, blob, ALICE_ORG_1)).toBe(true);
    const db = await openDB("uniffy-uploads");
    const row = await db.get("chunks", "recording:00000001");
    expect(row.blob).toBeUndefined();
    expect(row.data).toBeInstanceOf(ArrayBuffer);
    expect(new TextDecoder().decode(row.data)).not.toContain("private recording");
    const [chunk] = await engine.loadPendingChunks("recording", ALICE_ORG_1);
    expect(await chunk.blob.text()).toBe("private recording");
    expect(chunk.size).toBe(blob.size);
    expect(Object.keys(row).sort()).toEqual([
      "createdAt",
      "data",
      "key",
      "organizationId",
      "partNumber",
      "uploadId",
      "userId",
    ]);
    for (const scope of [ALICE_ORG_2, BOB_ORG_1]) {
      await db.put("chunks", { ...row, ...scope });
      await expect(engine.loadPendingChunks("recording", scope)).rejects.toThrow();
    }
    await db.put("chunks", { ...row, partNumber: 2 });
    await expect(engine.loadPendingChunks("recording", ALICE_ORG_1)).rejects.toThrow();
    await db.put("chunks", { ...row, key: "copied:00000001", uploadId: "copied" });
    await expect(engine.loadPendingChunks("copied", ALICE_ORG_1)).rejects.toThrow();
    db.close();
  });

  it("writes no plaintext fallback without a key or scope", async () => {
    await engine.listIncompleteFor(ALICE_ORG_1);
    expect(await engine.putChunk("no-owner", 1, new Blob(["secret"]), null)).toBe(false);
    engine.teardownStorageEncryption();
    expect(await engine.putChunk("no-key", 1, new Blob(["secret"]), ALICE_ORG_1)).toBe(false);
    expect(await rawKeys("chunks")).toEqual([]);
  });

  it("clears recording bytes with the device encryption cache", async () => {
    await engine.putChunk("private", 1, new Blob(["secret"]), ALICE_ORG_1);
    await engine.clearLocalEncryptedStorage();
    expect(await engine.loadPendingChunks("private", ALICE_ORG_1)).toEqual([]);
  });

  it.each(["part", "upload", "scope"])(
    "waits for encryption before %s cleanup",
    async (cleanup) => {
      let release!: (value: ArrayBuffer) => void;
      const blob = new Blob(["buffered"]);
      const bytes = await blob.arrayBuffer();
      vi.spyOn(blob, "arrayBuffer").mockReturnValue(
        new Promise((resolve) => {
          release = resolve;
        }),
      );
      const write = engine.putChunk("pending", 1, blob, ALICE_ORG_1);
      await vi.waitFor(() => expect(blob.arrayBuffer).toHaveBeenCalledOnce());
      const clear =
        cleanup === "part"
          ? engine.deleteChunk("pending", 1)
          : cleanup === "upload"
            ? engine.clearUploadChunks("pending")
            : engine.deleteRowsMatching((owner) => owner.userId === "alice");
      release(bytes);
      await Promise.all([write, clear]);
      expect(await rawKeys("chunks")).toEqual([]);
    },
  );
});

describe("upload record encryption", () => {
  const secret = stored(ALICE_ORG_1, "secret", {
    filename: "Merger plan.pdf",
    mimeType: "application/pdf",
    folderId: "folder-legal",
    error: "Merger plan.pdf was refused",
    fileId: "file-1",
  });

  it("stores only what queries need as columns and reads the rest back", async () => {
    await storeUpload(secret);
    const db = await openDB("uniffy-uploads");
    const row = await db.get("records", "secret");
    const blobRow = await db.get("blobs", "secret");
    db.close();
    expect(row).toEqual({
      id: "secret",
      userId: "alice",
      organizationId: "org-1",
      ownerTabId: "tab-closed",
      status: "uploading",
      createdAt: 1,
      uploadId: "srv-secret",
      data: expect.any(ArrayBuffer),
    });
    const text = new TextDecoder().decode(row.data);
    for (const value of ["Merger", "pdf", "folder-legal"]) expect(text).not.toContain(value);
    expect(Object.keys(blobRow).sort()).toEqual(["data", "id", "organizationId", "userId"]);

    expect(await engine.getRecord("secret")).toEqual(secret);
    expect(await engine.listIncompleteFor(ALICE_ORG_1)).toEqual([
      expect.not.objectContaining({ data: expect.anything() }),
    ]);
  });

  it("reads a row moved to another scope or id as missing", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await storeUpload(secret);
    const db = await openDB("uniffy-uploads");
    const row = await db.get("records", "secret");
    await db.put("records", { ...row, organizationId: "org-2" });
    expect(await engine.getRecord("secret")).toBeUndefined();
    await db.put("records", { ...row, id: "copy" });
    expect(await engine.getRecord("copy")).toBeUndefined();
    db.close();

    await engine.uploadService.recover(ALICE_ORG_2);
    expect(engine.uploadService.getRecords()).toEqual([]);
  });

  it("leaves no row behind an upload that ends while its record is written", async () => {
    const writing = engine.putRecord(secret);
    const deleting = engine.deleteRecords(["secret"]);
    expect(await writing).toBe(true);
    await deleting;
    expect(await rawKeys("records")).toEqual([]);
  });

  it("uploads without a key and stores nothing about it", async () => {
    engine.teardownStorageEncryption();
    engine.setUploadScope(ALICE_ORG_1);
    mocks.uploadChunks.mockResolvedValue(undefined);
    mocks.complete.mockResolvedValue({ file: { id: "file-done" } });
    const [handle] = engine.uploadService.enqueue([
      {
        file: new Blob(["bytes"]),
        filename: "Merger plan.pdf",
        mimeType: "application/pdf",
        organizationId: "org-1",
        context: "files",
      },
    ]);
    expect((await handle.done).fileId).toBe("file-done");
    await engine.openUploadDatabase();
    expect(await rawKeys("records")).toEqual([]);
    expect(await rawKeys("blobs")).toEqual([]);
  });

  it("drops records of another version and keeps its recording recoverable", async () => {
    const old = await openDB("uniffy-uploads", 2, {
      upgrade(db) {
        db.createObjectStore("records", { keyPath: "id" });
        db.createObjectStore("blobs", { keyPath: "id" });
        db.createObjectStore("chunks", { keyPath: "key" }).createIndex("uploadId", "uploadId");
      },
    });
    const part = (partNumber: number) => ({
      key: `rec:0000000${partNumber}`,
      uploadId: "rec",
      ...ALICE_ORG_1,
      partNumber,
      type: "video/webm",
      size: 5,
      createdAt: 1,
    });
    await old.put("records", secret);
    await old.put("blobs", { id: "secret", ...ALICE_ORG_1, type: "application/pdf" });
    for (const partNumber of [1, 2]) {
      const data = await engine.encryptBytesForStorage(
        null,
        new TextEncoder().encode(`part${partNumber}`),
        new TextEncoder().encode(`uniffy-recording-v1|alice|org-1|rec|${partNumber}`),
      );
      await old.put("chunks", { ...part(partNumber), data });
    }
    await old.put("chunks", { ...part(3), key: "plain:00000001", uploadId: "plain", blob: "part" });
    old.close();

    await engine.openUploadDatabase();

    expect(await rawKeys("records")).toEqual([]);
    expect(await rawKeys("blobs")).toEqual([]);
    expect(await rawKeys("chunks")).toEqual(["rec:00000001", "rec:00000002"]);
    const db = await openDB("uniffy-uploads");
    expect(Object.keys(await db.get("chunks", "rec:00000001")).sort()).toEqual([
      "createdAt",
      "data",
      "key",
      "organizationId",
      "partNumber",
      "uploadId",
      "userId",
    ]);
    db.close();
    expect(await engine.listOrphanedChunkUploads(60_000, ALICE_ORG_1)).toEqual(["rec"]);
    const chunks = await engine.loadPendingChunks("rec", ALICE_ORG_1);
    expect(await Promise.all(chunks.map(({ blob }) => blob.text()))).toEqual(["part1", "part2"]);

    await storeUpload(secret);
    expect(await engine.getRecord("secret")).toEqual(secret);
  });
});

describe("upload blob encryption", () => {
  it("keeps resumable encrypted upload while reload waits for cache key", async () => {
    await storeUpload(stored(ALICE_ORG_1, "pending-reload"));
    expect(await rawKeys("blobs")).toEqual(["pending-reload"]);
    vi.resetModules();
    const encryption = await import("@/shared/crypto/storageEncryption");
    const store = await import("@/features/files/upload/uploadStore");
    const scope = await import("@/features/files/upload/uploadScope");
    const service = await import("@/features/files/upload/uploadService");
    engine = { ...encryption, ...store, ...scope, ...service };
    expect(engine.isStorageEncryptionReady()).toBe(false);
    await engine.uploadService.recover(ALICE_ORG_1);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(await rawKeys("records")).toEqual(["pending-reload"]);
    expect(await rawKeys("blobs")).toEqual(["pending-reload"]);
    await engine.initStorageEncryption(DEVICE_SEED, "alice");
    await engine.uploadService.recover(ALICE_ORG_1);
    await vi.waitFor(() => expect(mocks.uploadChunks).toHaveBeenCalledOnce());
  });

  it("stores ciphertext that reads back only under the scope that wrote it", async () => {
    const owner = stored(ALICE_ORG_1, "secret", { mimeType: "text/plain" });
    const bytes = new TextEncoder().encode("plain file bytes");
    expect(await engine.putBlob(owner, new Blob([bytes]))).toBe(true);

    const db = await openDB("uniffy-uploads");
    const row = await db.get("blobs", "secret");
    db.close();
    expect(row.blob).toBeUndefined();
    expect(new TextDecoder().decode(new Uint8Array(row.data))).not.toContain("plain file bytes");

    const back = await engine.getBlob(owner);
    expect(back?.type).toBe("text/plain");
    expect(new TextDecoder().decode(new Uint8Array(await back!.arrayBuffer()))).toBe(
      "plain file bytes",
    );
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await engine.getBlob({ ...owner, organizationId: "org-2" })).toBeUndefined();
    expect(await engine.getBlob({ ...owner, userId: "bob" })).toBeUndefined();
  });

  it("keeps nothing at rest while storage encryption is not ready", async () => {
    engine.teardownStorageEncryption();
    const owner = stored(ALICE_ORG_1, "unkeyed");
    expect(await engine.putRecord(owner)).toBe(false);
    expect(await engine.putBlob(owner, new Blob(["bytes"]))).toBe(false);
    await engine.openUploadDatabase();
    expect(await rawKeys("records")).toEqual([]);
    expect(await rawKeys("blobs")).toEqual([]);
  });

  it("asks to re-select an upload whose bytes another scope wrote", async () => {
    const record = stored(ALICE_ORG_1, "swapped");
    await engine.putRecord(record);
    await engine.putBlob({ ...record, organizationId: "org-2" }, new Blob(["bytes"]));
    vi.spyOn(console, "warn").mockImplementation(() => {});

    await engine.uploadService.recover(ALICE_ORG_1);

    const recovered = engine.uploadService.getRecords().find((r) => r.id === "swapped");
    expect(recovered?.status).toBe("failed");
    expect(recovered?.error).toMatch(/re-select/i);
    expect(mocks.getUploadStatus).not.toHaveBeenCalled();
  });
});
