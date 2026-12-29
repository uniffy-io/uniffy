import "fake-indexeddb/auto";
import { openDB } from "idb";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearLocalEncryptedStorage,
  encryptForStorage,
  initStorageEncryption,
  teardownStorageEncryption,
} from "@/shared/crypto/storageEncryption";
import {
  preparePendingSend,
  pendingSends,
  pendingSendOrganizations,
  forgetPendingSend,
  clearPendingSends,
  isSendSettled,
} from "@/features/chat/utils/pendingSends";

// The store listens for key changes from the moment it loads.
vi.hoisted(() => {
  const events = new EventTarget();
  vi.stubGlobal("addEventListener", events.addEventListener.bind(events));
  vi.stubGlobal("dispatchEvent", events.dispatchEvent.bind(events));
  vi.stubGlobal("window", globalThis);
});

const SEED = new Uint8Array(32).fill(7);

beforeAll(async () => {
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  });
  await initStorageEncryption(SEED, "user");
});
afterAll(() => {
  teardownStorageEncryption();
  vi.unstubAllGlobals();
});
beforeEach(async () => {
  run += 1;
  request = { ...request, clientMessageId: messageId("first") };
  await clearPendingSends("user");
  await clearPendingSends("other");
});
async function storedRows(): Promise<{ key: string }[]> {
  // The store creates its own database.
  await pendingSendOrganizations("user");
  const db = await openDB("uniffy-chat-sends");
  const rows = await db.getAll("sends");
  db.close();
  return rows;
}
let run = 0;
/** Message ids are never used twice, so every test gets its own. */
const messageId = (name: string) => `${name}-${run}`;
let request = {
  channelId: "channel",
  content: "Private pending text",
  clientMessageId: messageId("first"),
};

describe("encrypted pending sends", () => {
  it("reuses identity after reload and concurrent attempts", async () => {
    const first = await preparePendingSend("user", "org", request);
    const retry = await preparePendingSend("user", "org", {
      ...request,
      clientMessageId: messageId("replacement"),
    });
    expect(retry).toEqual(first);
    const concurrent = await Promise.all(
      Array.from({ length: 8 }, (_, n) =>
        preparePendingSend("user", "org", {
          ...request,
          content: "concurrent",
          clientMessageId: messageId(String(n)),
        }),
      ),
    );
    expect(new Set(concurrent.map((row) => row.request.clientMessageId)).size).toBe(1);
    expect(await pendingSends("user", "org")).toHaveLength(2);
    const reopened = await openDB("uniffy-chat-sends");
    const rows = await reopened.getAll("sends");
    expect(rows).toHaveLength(2);
    expect(JSON.stringify(rows)).not.toContain(request.content);
    expect(new TextDecoder().decode(rows[0].ciphertext)).not.toContain(request.content);
    reopened.close();
  });
  it("separates tenants, users, threads, files and broadcast intent", async () => {
    for (const changed of [
      {},
      { rootId: "root" },
      { attachmentFileIds: ["file"] },
      { alsoSendToChannel: true },
    ])
      await preparePendingSend("user", "org", { ...request, ...changed });
    const elsewhere = { ...request, clientMessageId: messageId("elsewhere") };
    await preparePendingSend("user", "other-org", elsewhere);
    await preparePendingSend("other", "org", elsewhere);
    expect(await pendingSends("user", "org")).toHaveLength(4);
    await clearPendingSends("user", "org");
    expect(await pendingSends("user", "org")).toEqual([]);
    expect(await pendingSends("user", "other-org")).toHaveLength(1);
    expect(await pendingSends("other", "org")).toHaveLength(1);
  });
  it("does not let a late acknowledgement delete a newer identical send", async () => {
    const first = await preparePendingSend("user", "org", request);
    await forgetPendingSend(first);
    const next = await preparePendingSend("user", "org", {
      ...request,
      clientMessageId: messageId("next"),
    });
    await forgetPendingSend(first);
    expect(await pendingSends("user", "org")).toEqual([next]);
  });
  it("blocks a pending write that crosses logout", async () => {
    const writing = preparePendingSend("user", "org", request);
    const rejected = expect(writing).rejects.toThrow("Session changed");
    await clearPendingSends("user");
    await rejected;
    expect(await pendingSends("user", "org")).toEqual([]);
  });
  it("normalizes metadata ordering without merging different payloads", async () => {
    const first = await preparePendingSend("user", "org", {
      ...request,
      metadata: { a: "1", b: "2" },
    });
    const retry = await preparePendingSend("user", "org", {
      ...request,
      metadata: { b: "2", a: "1" },
    });
    expect(retry).toEqual(first);
  });
});

it("bounds queued payloads without evicting an unsent message", async () => {
  await Promise.all(
    Array.from({ length: 200 }, (_, n) =>
      preparePendingSend("user", "org", {
        ...request,
        content: String(n),
        clientMessageId: messageId(String(n)),
      }),
    ),
  );
  await expect(preparePendingSend("user", "org", request)).rejects.toThrow(
    "Pending message limit reached",
  );
  expect(
    (await preparePendingSend("user", "org", { ...request, content: "0" })).request.clientMessageId,
  ).toBe(messageId("0"));
  expect(await pendingSends("user", "org")).toHaveLength(200);
});
describe("without a storage key", () => {
  beforeEach(() => teardownStorageEncryption());
  afterEach(() => initStorageEncryption(SEED, "user"));

  it("keeps retries in memory and stores nothing", async () => {
    const first = await preparePendingSend("user", "org", request);
    expect(
      await preparePendingSend("user", "org", {
        ...request,
        clientMessageId: messageId("changed"),
      }),
    ).toEqual(first);
    expect(await pendingSends("user", "org")).toEqual([first]);
    expect(await pendingSendOrganizations("user")).toEqual(["org"]);
    const db = await openDB("uniffy-chat-sends");
    expect(await db.getAll("sends")).toEqual([]);
    db.close();
    await forgetPendingSend(first);
    expect(await pendingSends("user", "org")).toEqual([]);
  });

  it("keeps the identity of a send once the key arrives", async () => {
    const early = await preparePendingSend("user", "org", request);
    await initStorageEncryption(SEED, "user");
    expect(
      await preparePendingSend("user", "org", {
        ...request,
        clientMessageId: messageId("changed"),
      }),
    ).toEqual(early);
    expect(await pendingSends("user", "org")).toEqual([early]);
    await forgetPendingSend(early);
    expect(await pendingSends("user", "org")).toEqual([]);
  });

  it("stores what waited once the key arrives", async () => {
    await preparePendingSend("user", "org", request);
    await initStorageEncryption(SEED, "user");
    await vi.waitFor(async () => expect(await storedRows()).toHaveLength(1));
  });
});

it("keeps an unsettled message retryable and discardable after the stores are wiped", async () => {
  const sent = await preparePendingSend("user", "org", request);
  const [before] = await storedRows();
  await clearLocalEncryptedStorage();
  expect(await pendingSends("user", "org")).toEqual([sent]);
  await vi.waitFor(async () => expect(await storedRows()).toHaveLength(1));
  expect((await storedRows())[0].key).not.toBe(before.key);
  expect(await pendingSends("user", "org")).toEqual([sent]);
  await forgetPendingSend(sent);
  expect(await pendingSends("user", "org")).toEqual([]);
  expect(await storedRows()).toEqual([]);
});

it("does not bring back what another tab settled or gave up", async () => {
  const here = await preparePendingSend("user", "org", request);
  const kept = await preparePendingSend("user", "org", {
    ...request,
    content: "kept",
    clientMessageId: messageId("kept"),
  });
  vi.resetModules();
  const tab = await import("@/features/chat/utils/pendingSends");
  await tab.forgetPendingSend(here);
  await new Promise((resolve) => setTimeout(resolve, 30));
  await clearLocalEncryptedStorage();
  expect(await pendingSends("user", "org")).toEqual([kept]);
  await tab.clearPendingSends("user");
  await new Promise((resolve) => setTimeout(resolve, 30));
  await clearLocalEncryptedStorage();
  expect(await pendingSends("user", "org")).toEqual([]);
});

it("does not reuse the identity of a message another tab settled", async () => {
  const first = await preparePendingSend("user", "org", request);
  for (const { key } of await storedRows()) {
    const db = await openDB("uniffy-chat-sends");
    await db.delete("sends", key);
    db.close();
  }
  const next = await preparePendingSend("user", "org", {
    ...request,
    clientMessageId: messageId("next"),
  });
  expect(first.request.clientMessageId).toBe(request.clientMessageId);
  expect(next.request.clientMessageId).toBe(messageId("next"));
});

it("skips a row whose key is gone instead of hiding the readable ones", async () => {
  const kept = await preparePendingSend("user", "org", request);
  const db = await openDB("uniffy-chat-sends");
  await db.put("sends", {
    key: "user:lost:hash",
    scope: "user:org",
    userId: "user",
    ciphertext: new ArrayBuffer(64),
  });
  db.close();
  expect(await pendingSends("user", "org")).toEqual([kept]);
  expect(await pendingSendOrganizations("user")).toEqual(["org"]);
});

it("forgets a send that an earlier version stored under another row key", async () => {
  const legacyKey = "user:org:plain-digest";
  const record = {
    userId: "user",
    organizationId: "org",
    createdAt: new Date(0).toISOString(),
    request,
  };
  await pendingSends("user", "org");
  const db = await openDB("uniffy-chat-sends");
  await db.put("sends", {
    key: legacyKey,
    scope: "user:org",
    userId: "user",
    ciphertext: await encryptForStorage(null, record, new TextEncoder().encode(legacyKey)),
  });
  db.close();
  await forgetPendingSend(await preparePendingSend("user", "org", request));
  expect(await pendingSends("user", "org")).toEqual([]);
});

it("refuses to store or send a message again once it was given up", async () => {
  const sent = await preparePendingSend("user", "org", request);
  await forgetPendingSend(sent);
  expect(isSendSettled(request.clientMessageId)).toBe(true);
  await expect(preparePendingSend("user", "org", sent.request)).rejects.toThrow(
    "already sent or given up",
  );
  const other = await preparePendingSend("user", "org", {
    ...request,
    clientMessageId: messageId("next"),
  });
  await clearPendingSends("user");
  await expect(preparePendingSend("user", "org", other.request)).rejects.toThrow(
    "already sent or given up",
  );
  expect(await pendingSends("user", "org")).toEqual([]);
});
