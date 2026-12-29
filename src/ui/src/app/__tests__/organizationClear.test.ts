import "fake-indexeddb/auto";
import { openDB } from "idb";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { preparePendingSend } from "@/features/chat/utils/pendingSends";
import { putBlob, putChunk, putRecord } from "@/features/files/upload/uploadStore";
import { storeTaskPage } from "@/features/projects/sync/taskCache";
import {
  ROW_FORMAT_VERSION,
  rowAdditionalData,
} from "@/features/realtime/persistence/encryptedYjsPersistence";
import { writeSealedValue } from "@/shared/crypto/sealedValues";
import {
  encryptBytesForStorage,
  syncStorageKey,
  teardownStorageEncryption,
  type OrganizationSeed,
} from "@/shared/crypto/storageEncryption";

vi.hoisted(() => {
  const events = new EventTarget();
  vi.stubGlobal("addEventListener", events.addEventListener.bind(events));
  vi.stubGlobal("removeEventListener", events.removeEventListener.bind(events));
  vi.stubGlobal("dispatchEvent", events.dispatchEvent.bind(events));
  vi.stubGlobal("window", globalThis);
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  });
});

const ORGANIZATIONS = ["cleared", "kept"];
/** Every database and store that holds rows of an organization, with where a row names it. */
const STORES: [string, string, (row: Record<string, unknown>) => unknown][] = [
  ["uniffy-chat-sends", "sends", (row) => String(row.scope).split(":")[1]],
  ["uniffy-sealed-values", "values", (row) => String(row.organization).split(":")[1]],
  ["uniffy-project-tasks", "sets", (row) => String(row.organization).split(":")[1]],
  ["uniffy-uploads", "records", (row) => row.organizationId],
  ["uniffy-uploads", "blobs", (row) => row.organizationId],
  ["uniffy-uploads", "chunks", (row) => row.organizationId],
  ["uniffy-realtime-yjs", "updates", (row) => row.organizationId],
];

function sync(clearedVersion: number): Promise<void> {
  const seed = (organizationId: string, version: number): OrganizationSeed => ({
    organizationId,
    version,
    seed: new Uint8Array(32).fill(10 + version),
  });
  return syncStorageKey(
    "user",
    async () => ({
      current: new Uint8Array(32).fill(1),
      replaced: new Uint8Array(),
      organizations: [seed("cleared", clearedVersion), seed("kept", 0)],
    }),
    () => true,
  );
}

async function storedFor(): Promise<Record<string, unknown[]>> {
  const found: Record<string, unknown[]> = {};
  for (const [name, store, organizationOf] of STORES) {
    const db = await openDB(name);
    const rows = (await db.getAll(store)) as Record<string, unknown>[];
    db.close();
    found[`${name}/${store}`] = rows.map(organizationOf).sort();
  }
  return found;
}

async function storeSomethingEverywhere(organizationId: string): Promise<void> {
  const scope = { userId: "user", organizationId };
  const owner = { ...scope, id: `upload-${organizationId}` };
  await writeSealedValue("test", scope, "text");
  await storeTaskPage(
    { ...scope, projectId: `project-${organizationId}` },
    { tasks: [], tags: [], removedTaskIds: [], cursor: "c", complete: true } as never,
    { replace: true },
  );
  await putRecord({ ...owner, ownerTabId: "tab", status: "queued", createdAt: 1 } as never);
  await putBlob(owner, new Blob(["bytes"]));
  await putChunk(`recording-${organizationId}`, 1, new Blob(["part"]), scope);
  const key = ["NOTE", organizationId, "G", "epoch:0000000001"];
  const data = await encryptBytesForStorage(
    organizationId,
    new Uint8Array([1]),
    rowAdditionalData(scope, key),
  );
  const db = await openDB("uniffy-realtime-yjs");
  await db.put("updates", { version: ROW_FORMAT_VERSION, organizationId, data }, key);
  db.close();
}

beforeAll(async () => {
  await sync(0);
  // The realtime store creates its database with the first read.
  const { discoverStoredPendingDocs } =
    await import("@/features/realtime/persistence/encryptedYjsPersistence");
  await discoverStoredPendingDocs("user");
});
afterAll(() => {
  teardownStorageEncryption();
  vi.unstubAllGlobals();
});

it("deletes the rows of one organization from every store and keeps the others", async () => {
  for (const organizationId of ORGANIZATIONS) await storeSomethingEverywhere(organizationId);
  // The message stays on screen, so it is stored again. It goes in last to tell the two apart.
  await preparePendingSend("user", "kept", { channelId: "c", content: "text" });
  const before = await storedFor();
  for (const [store, organizations] of Object.entries(before))
    expect(organizations, store).toEqual(
      store === "uniffy-chat-sends/sends" ? ["kept"] : ORGANIZATIONS,
    );

  await sync(1);

  for (const [store, organizations] of Object.entries(await storedFor()))
    expect(organizations, store).toEqual(["kept"]);
});
