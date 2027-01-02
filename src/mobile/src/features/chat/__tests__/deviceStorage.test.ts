import { nativeStorage } from "@shared/realtime/__tests__/storageHarness";
import { toBase64 } from "@core/base64";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";

const SEED = new Uint8Array(32).fill(1);
const NEXT_SEED = new Uint8Array(32).fill(2);
const THIRD_SEED = new Uint8Array(32).fill(3);
const DRAFT = "realtime.alice.org.NOTE.note";
const request = { channelId: "channel", content: "Private pending text" };

/** The app after a cold start: nothing in memory, the phone's storage as it was. */
async function startApp() {
  vi.resetModules();
  const keys = await import("@core/auth/storageKey");
  const drafts = await import("@shared/realtime/draftStorage");
  const sends = await import("@features/chat/pendingSends");
  return {
    ...keys,
    ...drafts,
    ...sends,
    saveNote: (text: string) => drafts.saveTextDraft(DRAFT, text, "base", "typing"),
    noteTexts: async () => (await drafts.readStoredDrafts(DRAFT)).map((draft) => draft.text),
    sendTexts: async (userId = "alice") =>
      (await sends.pendingSends(userId, "org")).map((record) => record.request.content),
  };
}

function encodedDraft(text: string): string {
  const doc = new Y.Doc();
  doc.getText("markdown").insert(0, text);
  return toBase64(Y.encodeStateAsUpdate(doc));
}

/** Drafts still waiting to be moved into the database. */
function storeChunks(keys: string[]): void {
  nativeStorage.secure.set("realtime.index.alice", JSON.stringify(keys));
  for (const key of keys) {
    nativeStorage.secure.set(key, JSON.stringify([{ id: "a", generation: "g", chunks: 1 }]));
    nativeStorage.secure.set(`${key}.a.0`, encodedDraft("chunked"));
  }
}
const chunkEntries = () =>
  [...nativeStorage.secure.keys()].filter((key) => /\.a\.0$|index/.test(key));

beforeEach(async () => {
  const app = await startApp();
  nativeStorage.seed = SEED;
  nativeStorage.replacedSeed = new Uint8Array();
  nativeStorage.organizations = null;
  for (const user of ["alice", "bob"]) {
    await app.clearUserDrafts(user);
    await app.clearPendingSends(user);
  }
  nativeStorage.secure.clear();
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

describe("what rests on the phone", () => {
  it("never holds a usable key, the seed or the text", async () => {
    const app = await startApp();
    await app.saveNote("note text");
    await app.preparePendingSend("alice", "org", request);
    const entries = [...nativeStorage.secure.values()];
    expect(entries).toHaveLength(2);
    for (const entry of entries) expect(entry).toMatch(/^wrapped:/);
    const rows = nativeStorage.databases.get("chat-sends.db")!.prepare("SELECT * FROM sends").all();
    expect(JSON.stringify(rows)).not.toContain(request.content);
  });

  it("opens after a restart with the same seed", async () => {
    const before = await startApp();
    await before.saveNote("offline edit");
    await before.preparePendingSend("alice", "org", request);
    const app = await startApp();
    expect(await app.noteTexts()).toEqual(["offline edit"]);
    expect(await app.sendTexts()).toEqual([request.content]);
  });

  it("wraps a key that was not wrapped yet and keeps its rows", async () => {
    const before = await startApp();
    await before.preparePendingSend("alice", "org", request);
    const key = await before.storageKey(
      {
        entry: (user) => `chat.pending.${user}`,
        wipe: vi.fn(),
        wipeOrganization: vi.fn(),
        reopen: vi.fn(),
      },
      "alice",
    );
    nativeStorage.secure.set("chat.pending.alice", await key.encoded("hex"));
    expect(await (await startApp()).sendTexts()).toEqual([request.content]);
    expect(nativeStorage.secure.get("chat.pending.alice")).toMatch(/^wrapped:/);
  });
});

describe("a revoked phone", () => {
  it("cannot open anything without the server, and loses nothing for the same user", async () => {
    const before = await startApp();
    await before.saveNote("offline edit");
    await before.preparePendingSend("alice", "org", request);
    nativeStorage.seed = null;
    const locked = await startApp();
    await expect(locked.noteTexts()).rejects.toThrow("Network unavailable");
    expect(await locked.sendTexts()).toEqual([]);
    nativeStorage.seed = SEED;
    expect(await locked.noteTexts()).toEqual(["offline edit"]);
    expect(await locked.sendTexts()).toEqual([request.content]);
  });

  it("forgets the open keys when the session ends", async () => {
    const app = await startApp();
    await app.saveNote("offline edit");
    app.forgetStorageKeys();
    nativeStorage.seed = null;
    await expect(app.noteTexts()).rejects.toThrow("Network unavailable");
  });

  it("wipes what it stored once the seed was replaced", async () => {
    const before = await startApp();
    await before.saveNote("old");
    await before.preparePendingSend("alice", "org", request);
    nativeStorage.seed = NEXT_SEED;
    const app = await startApp();
    expect(await app.noteTexts()).toEqual([]);
    expect(await app.sendTexts()).toEqual([]);
    await app.saveNote("new");
    expect(await app.noteTexts()).toEqual(["new"]);
  });

  it("wipes a running app too", async () => {
    const app = await startApp();
    await app.saveNote("old");
    await app.preparePendingSend("alice", "org", request);
    nativeStorage.seed = NEXT_SEED;
    const rows = (database: string, table: string) =>
      nativeStorage.databases.get(database)!.prepare(`SELECT ciphertext FROM ${table}`).all();
    const [before] = rows("chat-sends.db", "sends");
    await app.syncStorageSeeds();
    expect(rows("chat-sends.db", "sends")).not.toContainEqual(before);
    expect(rows("realtime-alice.db", "drafts")).toEqual([]);
    await app.saveNote("new");
    expect(await app.noteTexts()).toEqual(["new"]);
  });

  it("checks again until the server answers", async () => {
    const app = await startApp();
    await app.saveNote("old");
    vi.useFakeTimers();
    try {
      nativeStorage.seed = null;
      await app.syncStorageSeeds();
      nativeStorage.seed = NEXT_SEED;
      await vi.advanceTimersByTimeAsync(2_000);
    } finally {
      vi.useRealTimers();
    }
    await vi.waitFor(async () => expect(await app.noteTexts()).toEqual([]));
  });

  it("leaves no row behind that was written while the seed changed", async () => {
    const app = await startApp();
    await app.saveNote("first");
    nativeStorage.seed = NEXT_SEED;
    await Promise.all([
      ...Array.from({ length: 5 }, (_, index) =>
        app.preparePendingSend("alice", "org", { ...request, content: `during ${index}` }),
      ),
      app.syncStorageSeeds(),
    ]);
    await app.preparePendingSend("alice", "org", { ...request, content: "after" });
    const rows = nativeStorage.databases.get("chat-sends.db")!.prepare("SELECT * FROM sends").all();
    expect(await app.sendTexts()).toHaveLength(rows.length);
    expect(await app.sendTexts()).toContain("after");
  });
});

describe("signing all other devices out", () => {
  it("keeps this phone's rows under the new seed", async () => {
    const app = await startApp();
    await app.saveNote("offline edit");
    await app.preparePendingSend("alice", "org", request);
    await app.keepStorageKeys("alice", async () => (nativeStorage.seed = NEXT_SEED));
    await app.syncStorageSeeds();
    expect(await app.noteTexts()).toEqual(["offline edit"]);
    const restarted = await startApp();
    expect(await restarted.noteTexts()).toEqual(["offline edit"]);
    expect(await restarted.sendTexts()).toEqual([request.content]);
  });

  it("keeps the rows with an older server, which does not name the new seed", async () => {
    const app = await startApp();
    await app.saveNote("offline edit");
    await app.keepStorageKeys("alice", async () => {
      nativeStorage.seed = NEXT_SEED;
      return new Uint8Array();
    });
    await app.syncStorageSeeds();
    expect(await app.noteTexts()).toEqual(["offline edit"]);
    expect(await (await startApp()).noteTexts()).toEqual(["offline edit"]);
  });

  /** The server ends the other sessions, but this phone never hears back. */
  const loseAnswer = async (): Promise<Uint8Array> => {
    nativeStorage.replacedSeed = SEED;
    nativeStorage.seed = NEXT_SEED;
    throw new Error("timed out");
  };

  it("succeeds when only the answer of the server got lost", async () => {
    const app = await startApp();
    await app.saveNote("offline edit");
    await app.keepStorageKeys("alice", loseAnswer);
    expect(await app.noteTexts()).toEqual(["offline edit"]);
    expect(await (await startApp()).noteTexts()).toEqual(["offline edit"]);
  });

  it("keeps the rows when the connection goes too and the app is closed", async () => {
    const app = await startApp();
    await app.saveNote("offline edit");
    await app.preparePendingSend("alice", "org", request);
    const goOffline = async (): Promise<Uint8Array> => {
      nativeStorage.seed = null;
      throw new Error("offline");
    };
    await expect(app.keepStorageKeys("alice", goOffline)).rejects.toThrow("offline");
    nativeStorage.replacedSeed = SEED;
    nativeStorage.seed = NEXT_SEED;
    const restarted = await startApp();
    expect(await restarted.noteTexts()).toEqual(["offline edit"]);
    expect(await restarted.sendTexts()).toEqual([request.content]);
  });

  it("does not undo a clear this phone has not heard of", async () => {
    const app = await startApp();
    await app.saveNote("offline edit");
    nativeStorage.seed = NEXT_SEED;
    await app.keepStorageKeys("alice", async () => {
      nativeStorage.replacedSeed = NEXT_SEED;
      return (nativeStorage.seed = THIRD_SEED);
    });
    expect(await app.noteTexts()).toEqual([]);
    expect(await (await startApp()).noteTexts()).toEqual([]);
  });

  it("does not start while the server cannot say which seed is current", async () => {
    nativeStorage.seed = null;
    const app = await startApp();
    const revoke = vi.fn();
    await expect(app.keepStorageKeys("alice", revoke)).rejects.toThrow("Network unavailable");
    expect(revoke).not.toHaveBeenCalled();
  });

  it("changes nothing when the server refuses", async () => {
    const app = await startApp();
    await app.saveNote("offline edit");
    await expect(
      app.keepStorageKeys("alice", async () => {
        throw new Error("offline");
      }),
    ).rejects.toThrow("offline");
    expect(await (await startApp()).noteTexts()).toEqual(["offline edit"]);
  });
});

it("loads the seed at sign-in and tries again until the server answers", async () => {
  nativeStorage.seed = null;
  const app = await startApp();
  vi.useFakeTimers();
  try {
    await app.openStorageSeed("alice");
    nativeStorage.seed = SEED;
    await vi.advanceTimersByTimeAsync(2_000);
  } finally {
    vi.useRealTimers();
  }
  await vi.waitFor(() => app.storageSeed("alice"));
  nativeStorage.seed = null;
  await app.saveNote("stored offline");
  expect(await app.noteTexts()).toEqual(["stored offline"]);
});

describe("an organization admin's clear", () => {
  const organizations = (version: number, seed = 100 + version) => [
    { organizationId: "org", version, seed: new Uint8Array(32).fill(seed) },
    { organizationId: "other", version: 0, seed: new Uint8Array(32).fill(200) },
  ];
  const OTHER_DRAFT = "realtime.alice.other.NOTE.note";
  const elsewhere = { ...request, content: "kept" };
  const texts = async (app: Awaited<ReturnType<typeof startApp>>, organizationId: string) =>
    (await app.pendingSends("alice", organizationId)).map((record) => record.request.content);
  const otherNotes = async (app: Awaited<ReturnType<typeof startApp>>) =>
    (await app.readStoredDrafts(OTHER_DRAFT)).map((draft) => draft.text);

  const storedDocuments = () =>
    nativeStorage.databases
      .get("realtime-alice.db")!
      .prepare("SELECT document FROM drafts")
      .all()
      .map(({ document }) => document);

  async function phoneWithTwoOrganizations() {
    nativeStorage.organizations = organizations(0);
    const app = await startApp();
    await app.saveNote("cleared");
    await app.saveTextDraft(OTHER_DRAFT, "kept", "base", "typing");
    await app.preparePendingSend("alice", "org", request);
    await app.preparePendingSend("alice", "other", elsewhere);
    return app;
  }

  it("reaches a closed phone and leaves the other organization alone", async () => {
    await phoneWithTwoOrganizations();
    nativeStorage.organizations = organizations(1);
    const app = await startApp();
    expect(await app.noteTexts()).toEqual([]);
    expect(await texts(app, "org")).toEqual([]);
    expect(await otherNotes(app)).toEqual(["kept"]);
    expect(await texts(app, "other")).toEqual(["kept"]);
    await app.saveNote("new");
    expect(await (await startApp()).noteTexts()).toEqual(["new"]);
  });

  it("reaches a running app, which stores again what is still on screen", async () => {
    const app = await phoneWithTwoOrganizations();
    nativeStorage.organizations = organizations(1);
    await app.syncStorageSeeds();
    expect(await app.noteTexts()).toEqual([]);
    expect(await otherNotes(app)).toEqual(["kept"]);
    const restarted = await startApp();
    expect(await restarted.noteTexts()).toEqual([]);
    expect(await texts(restarted, "org")).toEqual([request.content]);
    expect(await texts(restarted, "other")).toEqual(["kept"]);
  });

  it("makes a row it could not delete unreadable, and tries again", async () => {
    const app = await phoneWithTwoOrganizations();
    nativeStorage.organizations = organizations(1);
    nativeStorage.failDelete = true;
    vi.useFakeTimers();
    try {
      await app.syncStorageSeeds();
      expect(await app.noteTexts()).toEqual([]);
      nativeStorage.failDelete = false;
      await vi.advanceTimersByTimeAsync(2_000);
    } finally {
      nativeStorage.failDelete = false;
      vi.useRealTimers();
    }
    await vi.waitFor(() => expect(storedDocuments()).toEqual([OTHER_DRAFT]));
  });

  it("is noticed when a restored database hands out the same version again", async () => {
    await phoneWithTwoOrganizations();
    nativeStorage.organizations = organizations(0, 150);
    const app = await startApp();
    expect(await app.noteTexts()).toEqual([]);
    expect(storedDocuments()).toEqual([OTHER_DRAFT]);
  });

  it("waits for a server that knows the seeds of the organizations", async () => {
    const running = await phoneWithTwoOrganizations();
    nativeStorage.organizations = null;
    await running.syncStorageSeeds();
    expect(await running.noteTexts()).toEqual(["cleared"]);
    const app = await startApp();
    await expect(app.readStoredDrafts(OTHER_DRAFT)).rejects.toThrow("did not name");
    nativeStorage.organizations = organizations(0);
    expect(await app.noteTexts()).toEqual(["cleared"]);
    expect(await texts(app, "org")).toEqual([request.content]);
  });

  it("takes along drafts still kept as chunks", async () => {
    nativeStorage.organizations = organizations(1);
    storeChunks([DRAFT, OTHER_DRAFT]);
    const app = await startApp();
    await app.importChunkedDrafts("alice");
    expect(await app.noteTexts()).toEqual([]);
    expect(await otherNotes(app)).toEqual(["chunked"]);
    expect(chunkEntries()).toEqual([]);
  });

  it("keeps rows stored before the organization had a seed", async () => {
    const before = await startApp();
    await before.saveNote("early");
    await before.preparePendingSend("alice", "org", request);
    nativeStorage.organizations = organizations(0);
    const app = await startApp();
    expect(await app.noteTexts()).toEqual(["early"]);
    expect(await texts(app, "org")).toEqual([request.content]);
  });
});

it("moves chunks under the first key, but deletes them once all devices were cleared", async () => {
  storeChunks([DRAFT]);
  const app = await startApp();
  await app.importChunkedDrafts("alice");
  expect(await app.noteTexts()).toEqual(["chunked"]);

  storeChunks([DRAFT]);
  nativeStorage.seed = NEXT_SEED;
  const cleared = await startApp();
  await cleared.importChunkedDrafts("alice");
  expect(await cleared.noteTexts()).toEqual([]);
  expect(chunkEntries()).toEqual([]);
});

describe("clearing all devices from this phone", () => {
  it("still starts over when the discarded messages cannot be deleted", async () => {
    const app = await startApp();
    await app.saveNote("old");
    await app.clearStorageKeys(
      "alice",
      async () => (nativeStorage.seed = NEXT_SEED),
      () => Promise.reject(new Error("Disk failure")),
    );
    expect(await app.noteTexts()).toEqual([]);
  });

  it("starts over without asking the server again, and gives up what the user discarded", async () => {
    const app = await startApp();
    await app.saveNote("old");
    await app.preparePendingSend("alice", "org", request);
    await app.clearStorageKeys(
      "alice",
      async () => {
        nativeStorage.seed = null;
        return NEXT_SEED;
      },
      async () => {
        await app.clearPendingSends("alice");
        app.resumePendingSends("alice");
      },
    );
    expect(await app.noteTexts()).toEqual([]);
    expect(await app.sendTexts()).toEqual([]);
    await app.saveNote("new");
    nativeStorage.seed = NEXT_SEED;
    expect(await (await startApp()).noteTexts()).toEqual(["new"]);
  });
});

describe("unsent messages", () => {
  it("are refused once they were given up or confirmed", async () => {
    const app = await startApp();
    const discarded = await app.preparePendingSend("alice", "org", request);
    await app.forgetPendingSend(discarded);
    const cleared = await app.preparePendingSend("alice", "org", { ...request, content: "second" });
    await app.clearPendingSends("alice");
    app.resumePendingSends("alice");
    for (const record of [discarded, cleared]) {
      expect(app.isSendSettled(record.request.clientMessageId)).toBe(true);
      await expect(app.preparePendingSend("alice", "org", record.request)).rejects.toThrow(
        "already sent or given up",
      );
    }
    expect(await app.sendTexts()).toEqual([]);
  });

  it("join the new key when the seed changes while one is being stored", async () => {
    const app = await startApp();
    await app.preparePendingSend("alice", "org", request);
    nativeStorage.seed = NEXT_SEED;
    const storing = app.preparePendingSend("alice", "org", { ...request, content: "second" });
    await Promise.all([app.syncStorageSeeds(), app.pendingSends("alice", "org"), storing]);
    expect((await app.sendTexts()).sort()).toEqual([request.content, "second"].sort());
    expect((await (await startApp()).sendTexts()).sort()).toEqual(
      [request.content, "second"].sort(),
    );
  });

  it("do not come back when one is confirmed while the list is read", async () => {
    const app = await startApp();
    const sent = await app.preparePendingSend("alice", "org", request);
    const reading = app.pendingSends("alice", "org");
    const settled = app.forgetPendingSend(sent);
    await Promise.all([reading, settled]);
    const next = await app.preparePendingSend("alice", "org", request);
    expect(next.request.clientMessageId).not.toBe(sent.request.clientMessageId);
  });

  it("still go out while the storage key cannot be opened", async () => {
    nativeStorage.seed = null;
    const app = await startApp();
    const first = await app.preparePendingSend("alice", "org", request);
    expect(await app.preparePendingSend("alice", "org", request)).toEqual(first);
    expect(await app.sendTexts()).toEqual([request.content]);
    expect(await app.pendingSendOrganizations("alice")).toEqual(["org"]);
    await app.forgetPendingSend(first);
    expect(await app.sendTexts()).toEqual([]);
  });

  it("do not wait for a slow server, and are stored once the key opens", async () => {
    const app = await startApp();
    let answer = () => {};
    nativeStorage.seedDelay = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const sent = await app.preparePendingSend("alice", "org", request);
    expect(nativeStorage.secure.has("chat.pending.alice")).toBe(false);
    nativeStorage.seedDelay = null;
    answer();
    const rows = () =>
      nativeStorage.databases.get("chat-sends.db")!.prepare("SELECT client_id FROM sends").all();
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
    expect(await (await startApp()).sendTexts()).toEqual([request.content]);
    await app.forgetPendingSend(sent);
    expect(rows()).toEqual([]);
  });

  it("are found after a restart while a slow check of the seed holds the key", async () => {
    await (await startApp()).preparePendingSend("alice", "org", request);
    const app = await startApp();
    await app.storageSeed("alice");
    nativeStorage.seedDelay = new Promise((resolve) => setTimeout(resolve, 700));
    const found = app.sendTexts();
    void app.openStorageSeed("alice");
    expect(await found).toEqual([request.content]);
    nativeStorage.seedDelay = null;
  });

  it("on screen stay retryable after the phone was cleared", async () => {
    const before = await startApp();
    await before.preparePendingSend("alice", "org", request);
    const app = await startApp();
    expect(await app.sendTexts()).toEqual([request.content]);
    nativeStorage.seed = NEXT_SEED;
    await app.syncStorageSeeds();
    expect(await app.sendTexts()).toEqual([request.content]);
    expect(await (await startApp()).sendTexts()).toEqual([request.content]);
  });

  it("does not let a resend bring a discarded message back after sign-out", async () => {
    const app = await startApp();
    await app.preparePendingSend("alice", "org", request);
    await app.clearPendingSends("alice");
    await expect(app.preparePendingSend("alice", "org", request)).rejects.toThrow(
      "Session changed",
    );
    expect(nativeStorage.secure.has("chat.pending.alice")).toBe(false);
    app.resumePendingSends("alice");
    expect(await app.sendTexts()).toEqual([]);
  });

  it("keeps users apart and skips a damaged row", async () => {
    const app = await startApp();
    await app.preparePendingSend("alice", "org", request);
    await app.preparePendingSend("bob", "org", { ...request, content: "from bob" });
    nativeStorage.databases
      .get("chat-sends.db")!
      .prepare(
        "INSERT INTO sends SELECT 'damaged', user_id, organization_id, server, 'x', x'00' FROM sends WHERE user_id = 'alice'",
      )
      .run();
    expect(await app.sendTexts("alice")).toEqual([request.content]);
    expect(await app.sendTexts("bob")).toEqual(["from bob"]);
  });
});
