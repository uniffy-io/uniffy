import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { openDB } from "idb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Tab = typeof import("@/shared/crypto/storageEncryption");
type OrganizationSeed = import("@/shared/crypto/storageEncryption").OrganizationSeed;

const ORG = "org-1";
const OTHER = "org-2";

const SEED = new Uint8Array(32).fill(3);
const NEXT_SEED = new Uint8Array(32).fill(4);
const STORED_KEY = "uniffy_wrapped_dek";
const DATABASE = "uniffy-project-tasks";

let stored: Map<string, string>;
let tabs: Tab[];

/** Another tab of the same browser: its own memory over the shared storage and channel. */
async function openTab(): Promise<Tab> {
  vi.resetModules();
  const tab = await import("@/shared/crypto/storageEncryption");
  tabs.push(tab);
  return tab;
}

async function signedInTab(seed = SEED, userId = "alice"): Promise<Tab> {
  const tab = await openTab();
  await tab.initStorageEncryption(seed, userId);
  return tab;
}

/** What the server answers. */
const seeds = (
  current: Uint8Array,
  replaced = new Uint8Array(),
  organizations: OrganizationSeed[] | null = [],
) => ({ current, replaced, organizations });
const organizationSeed = (
  organizationId: string,
  version = 0,
  seed = 100 + version,
): OrganizationSeed => ({
  organizationId,
  version,
  seed: new Uint8Array(32).fill(seed),
});
/** "Sign out all others" in a browser that already holds the key of `seed`. */
const keep = (tab: Tab, seed: Uint8Array, changeSeed: () => Promise<Uint8Array>) =>
  tab.keepStorageKey(
    "alice",
    async () => seeds(seed),
    changeSeed,
    () => true,
  );

const encode = (text: string) => new TextEncoder().encode(text);
const read = (tab: Tab, sealed: ArrayBuffer) =>
  tab.decryptFromStorage<string>(ORG, sealed).catch(() => "unreadable");
/** Channel messages arrive in a later task. */
const delivered = () => new Promise((resolve) => setTimeout(resolve, 30));

async function putRow(): Promise<void> {
  const db = await openDB(DATABASE, 1, {
    upgrade: (opened) => void opened.createObjectStore("rows"),
  });
  await db.put("rows", "ciphertext", "row");
  db.close();
}
const databases = async () => (await indexedDB.databases()).map(({ name }) => name);

function refuseDeletion() {
  return vi.spyOn(indexedDB, "deleteDatabase").mockImplementation(() => {
    const request: Record<string, unknown> = { error: new Error("delete failed") };
    queueMicrotask(() => (request.onerror as (() => void) | undefined)?.());
    return request as unknown as IDBOpenDBRequest;
  });
}

beforeEach(() => {
  stored = new Map();
  tabs = [];
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
    removeItem: (key: string) => void stored.delete(key),
  });
});

afterEach(() => {
  for (const tab of tabs) tab.teardownStorageEncryption();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("ciphertext", () => {
  it("is bound to its additional data", async () => {
    const tab = await signedInTab();
    const sealed = await tab.encryptBytesForStorage(ORG, encode("row"), encode("alice|org-1"));
    expect(
      new TextDecoder().decode(
        await tab.decryptBytesFromStorage(ORG, sealed, encode("alice|org-1")),
      ),
    ).toBe("row");
    await expect(tab.decryptBytesFromStorage(ORG, sealed, encode("alice|org-2"))).rejects.toThrow();
    await expect(tab.decryptBytesFromStorage(ORG, sealed)).rejects.toThrow();
  });

  it("opens after a reload with the same seed only", async () => {
    const sealed = await (await signedInTab()).encryptForStorage(ORG, "note");
    expect(await read(await signedInTab(), sealed)).toBe("note");
    expect(await read(await signedInTab(NEXT_SEED), sealed)).toBe("unreadable");
  });

  it("keys the fingerprint, so equal content matches under one key only", async () => {
    const tab = await signedInTab();
    const print = await tab.fingerprintForStorage(ORG, "yes");
    expect(print).toMatch(/^[0-9a-f]{64}$/);
    expect(await tab.fingerprintForStorage(ORG, "yes")).toBe(print);
    expect(await tab.fingerprintForStorage(ORG, "no")).not.toBe(print);
    await tab.clearLocalEncryptedStorage();
    expect(await tab.fingerprintForStorage(ORG, "yes")).not.toBe(print);
  });
});

describe("key setup", () => {
  it("gives tabs that start at the same moment one key", async () => {
    const first = await openTab();
    const second = await openTab();
    const third = await openTab();
    await Promise.all(tabs.map((tab) => tab.initStorageEncryption(SEED, "alice")));
    const sealed = await first.encryptForStorage(ORG, "shared");
    expect(await read(second, sealed)).toBe("shared");
    expect(await read(third, sealed)).toBe("shared");
  });

  it("wipes rows whose key is gone, also of a database no module registered", async () => {
    await putRow();
    await signedInTab();
    expect(await databases()).not.toContain(DATABASE);
  });

  it("keeps rows while the seed is unchanged", async () => {
    const tab = await signedInTab();
    await putRow();
    await tab.syncStorageKey(
      "alice",
      async () => seeds(SEED.slice()),
      () => true,
    );
    await signedInTab();
    expect(await databases()).toContain(DATABASE);
  });

  it("stores nothing when the user signs out while the seed is on its way", async () => {
    const tab = await openTab();
    let signedIn = true;
    await tab.syncStorageKey(
      "alice",
      async () => {
        signedIn = false;
        return seeds(SEED);
      },
      () => signedIn,
    );
    expect(tab.isStorageEncryptionReady()).toBe(false);
    expect(stored.has(STORED_KEY)).toBe(false);
  });

  it("stores nothing when the sign-out lands during the wipe", async () => {
    const tab = await openTab();
    let release!: () => void;
    tab.registerEncryptedDatabase(DATABASE, () => new Promise((resolve) => (release = resolve)));
    const setup = tab.initStorageEncryption(SEED, "alice");
    await vi.waitFor(() => expect(release).toBeDefined());
    tab.teardownStorageEncryption();
    release();
    await setup;
    expect(tab.isStorageEncryptionReady()).toBe(false);
    expect(stored.has(STORED_KEY)).toBe(false);
  });

  it("never asks for the seed on an origin without Web Crypto", async () => {
    const tab = await openTab();
    vi.stubGlobal("crypto", {});
    const fetchSeed = vi.fn();
    await tab.syncStorageKey("alice", fetchSeed, () => true);
    expect(fetchSeed).not.toHaveBeenCalled();
  });
});

describe("replacing the seed", () => {
  it("wipes, and moves every open tab to the new key", async () => {
    const acting = await signedInTab();
    const other = await signedInTab();
    await putRow();
    const sealed = await acting.encryptForStorage(ORG, "old");
    const rekeyed = vi.fn();
    window.addEventListener(other.ENCRYPTION_REKEY_EVENT, rekeyed);
    await acting.rotateStorageKey("alice", async () => NEXT_SEED);
    await delivered();
    expect(await databases()).not.toContain(DATABASE);
    // Both tabs share this window: one event from the acting tab, one from the other.
    expect(rekeyed).toHaveBeenCalledTimes(2);
    expect(await read(acting, sealed)).toBe("unreadable");
    expect(await read(other, sealed)).toBe("unreadable");
    expect(await read(other, await acting.encryptForStorage(ORG, "new"))).toBe("new");
    expect(
      await read(await signedInTab(NEXT_SEED), await other.encryptForStorage(ORG, "reloaded")),
    ).toBe("reloaded");
  });

  it("reaches a running tab when another device did it", async () => {
    const tab = await signedInTab();
    const sibling = await signedInTab();
    await putRow();
    const sealed = await tab.encryptForStorage(ORG, "old");
    await tab.syncStorageKey(
      "alice",
      async () => seeds(NEXT_SEED),
      () => true,
    );
    await delivered();
    expect(await databases()).not.toContain(DATABASE);
    expect(await read(tab, sealed)).toBe("unreadable");
    expect(await read(sibling, sealed)).toBe("unreadable");
    expect(await read(sibling, await tab.encryptForStorage(ORG, "new"))).toBe("new");
  });

  it("keeps the rows of the browser that shut the others out", async () => {
    const acting = await signedInTab();
    const other = await signedInTab();
    await putRow();
    const sealed = await acting.encryptForStorage(ORG, "unsynced");
    await keep(acting, SEED, async () => NEXT_SEED);
    await delivered();
    expect(await read(other, sealed)).toBe("unsynced");
    expect(await read(await signedInTab(NEXT_SEED), sealed)).toBe("unsynced");
    expect(await databases()).toContain(DATABASE);
    expect(await read(await signedInTab(SEED), sealed)).toBe("unreadable");
  });

  it("keeps the rows with an older server, which does not name the new seed", async () => {
    const tab = await signedInTab();
    await putRow();
    const sealed = await tab.encryptForStorage(ORG, "unsynced");
    let serverSeed = SEED;
    const fetchSeeds = async () => seeds(serverSeed, undefined, null);
    const revoke = async () => {
      serverSeed = NEXT_SEED;
      return new Uint8Array();
    };
    await tab.keepStorageKey("alice", fetchSeeds, revoke, () => true);
    const reloaded = await openTab();
    await reloaded.syncStorageKey("alice", fetchSeeds, () => true);
    expect(await read(reloaded, sealed)).toBe("unsynced");
    expect(await databases()).toContain(DATABASE);
  });

  it("holds back a tab that asks for the seed while it is being replaced", async () => {
    const acting = await signedInTab();
    const sealed = await acting.encryptForStorage(ORG, "unsynced");
    let serverSeed = SEED;
    const keeping = keep(acting, SEED, async () => {
      serverSeed = NEXT_SEED;
      await delivered();
      return serverSeed;
    });
    const opening = await openTab();
    await Promise.all([
      keeping,
      opening.syncStorageKey(
        "alice",
        async () => seeds(serverSeed),
        () => true,
      ),
    ]);
    expect(await read(opening, sealed)).toBe("unsynced");
  });

  it("changes nothing when the server refuses", async () => {
    const tab = await signedInTab();
    await putRow();
    const sealed = await tab.encryptForStorage(ORG, "kept");
    const refuse = async () => {
      throw new Error("offline");
    };
    await expect(tab.rotateStorageKey("alice", refuse)).rejects.toThrow("offline");
    await expect(keep(tab, SEED, refuse)).rejects.toThrow("offline");
    expect(await read(tab, sealed)).toBe("kept");
    expect(await read(await signedInTab(), sealed)).toBe("kept");
    expect(await databases()).toContain(DATABASE);
  });

  it("keeps rows only under the seed the server names as replaced by this session", async () => {
    const sealed = await (await signedInTab()).encryptForStorage(ORG, "unsynced");
    await putRow();
    const other = new Uint8Array(32).fill(9);
    const kept = await openTab();
    await kept.syncStorageKey(
      "alice",
      async () => seeds(NEXT_SEED, SEED),
      () => true,
    );
    expect(await read(kept, sealed)).toBe("unsynced");
    expect(await databases()).toContain(DATABASE);
    const cleared = await openTab();
    await cleared.syncStorageKey(
      "alice",
      async () => seeds(other, SEED),
      () => true,
    );
    expect(await read(cleared, sealed)).toBe("unreadable");
    expect(await databases()).not.toContain(DATABASE);
  });

  it("leaves nothing readable when a database cannot be deleted, and finishes later", async () => {
    const tab = await signedInTab();
    await putRow();
    const sealed = await tab.encryptForStorage(ORG, "old");
    const refusal = refuseDeletion();
    await expect(tab.rotateStorageKey("alice", async () => NEXT_SEED)).rejects.toThrow(
      tab.LocalStorageWipeError,
    );
    expect(tab.isStorageEncryptionReady()).toBe(false);
    expect(await read(await openTab(), sealed)).toBe("unreadable");
    refusal.mockRestore();
    await tab.syncStorageKey(
      "alice",
      async () => seeds(NEXT_SEED),
      () => true,
    );
    expect(await databases()).not.toContain(DATABASE);
    expect(await read(tab, sealed)).toBe("unreadable");
    expect(await read(await signedInTab(NEXT_SEED), await tab.encryptForStorage(ORG, "new"))).toBe(
      "new",
    );
  });
});

describe("an organization admin's clear", () => {
  const names = (version: number) => [organizationSeed(ORG, version), organizationSeed(OTHER)];
  const sync = (
    tab: Tab,
    version: number,
    organizations: OrganizationSeed[] | null = names(version),
  ) =>
    tab.syncStorageKey(
      "alice",
      async () => seeds(SEED, undefined, organizations),
      () => true,
    );
  const readFrom = (tab: Tab, organizationId: string, sealed: ArrayBuffer) =>
    tab.decryptFromStorage<string>(organizationId, sealed).catch(() => "unreadable");

  it("makes the data of that organization unreadable and leaves every other", async () => {
    const tab = await openTab();
    const purge = vi.fn(async () => undefined);
    tab.registerEncryptedDatabase(DATABASE, async () => undefined, purge);
    await sync(tab, 0);
    expect(purge).not.toHaveBeenCalled();
    const cleared = await tab.encryptForStorage(ORG, "cleared");
    const kept = await tab.encryptForStorage(OTHER, "kept");
    const own = await tab.encryptForStorage(null, "own");
    const rekeyed = vi.fn();
    window.addEventListener(tab.ENCRYPTION_REKEY_EVENT, rekeyed);

    await sync(tab, 1);

    expect(purge).toHaveBeenCalledExactlyOnceWith("alice", ORG);
    expect(await readFrom(tab, ORG, cleared)).toBe("unreadable");
    expect(await readFrom(tab, OTHER, kept)).toBe("kept");
    expect(await tab.decryptFromStorage(null, own)).toBe("own");
    const [event] = rekeyed.mock.calls[0];
    expect([ORG, OTHER].map((each) => tab.rekeyCovers(event, each))).toEqual([true, false]);

    const reloaded = await openTab();
    await sync(reloaded, 1);
    expect(await readFrom(reloaded, ORG, cleared)).toBe("unreadable");
    expect(await readFrom(reloaded, OTHER, kept)).toBe("kept");
    expect(await readFrom(reloaded, ORG, await tab.encryptForStorage(ORG, "new"))).toBe("new");
    expect(purge).toHaveBeenCalledOnce();
  });

  it("reaches a browser that was closed, before anything can read the rows", async () => {
    await sync(await openTab(), 0);
    const tab = await openTab();
    const order: string[] = [];
    tab.registerEncryptedDatabase(
      DATABASE,
      async () => undefined,
      async (_userId, organizationId) => void order.push(organizationId),
    );
    window.addEventListener(tab.ENCRYPTION_READY_EVENT, () => order.push("ready"));
    await sync(tab, 2);
    expect(order).toEqual([ORG, "ready"]);
  });

  it("reaches the other tabs of the browser", async () => {
    const acting = await openTab();
    const sibling = await openTab();
    await sync(acting, 0);
    await sync(sibling, 0);
    const sealed = await sibling.encryptForStorage(ORG, "cleared");
    await sync(acting, 1);
    await delivered();
    expect(await readFrom(sibling, ORG, sealed)).toBe("unreadable");
    expect(await readFrom(sibling, ORG, await acting.encryptForStorage(ORG, "new"))).toBe("new");
  });

  it("is repeated until the rows could be deleted", async () => {
    const tab = await openTab();
    await sync(tab, 0);
    const purge = vi.fn().mockRejectedValueOnce(new Error("disk")).mockResolvedValue(undefined);
    tab.registerEncryptedDatabase(DATABASE, async () => undefined, purge);
    const sealed = await tab.encryptForStorage(ORG, "cleared");
    await expect(sync(tab, 1)).rejects.toThrow(tab.LocalStorageWipeError);
    expect(await readFrom(tab, ORG, sealed)).toBe("unreadable");
    await sync(tab, 1);
    await sync(tab, 1);
    expect(purge).toHaveBeenCalledTimes(2);
  });

  it("also covers an organization that no longer exists", async () => {
    const tab = await openTab();
    await sync(tab, 0);
    const purge = vi.fn(async () => undefined);
    tab.registerEncryptedDatabase(DATABASE, async () => undefined, purge);
    await sync(tab, 0, [organizationSeed(OTHER)]);
    expect(purge).toHaveBeenCalledExactlyOnceWith("alice", ORG);
    await sync(tab, 0, []);
    expect(purge).toHaveBeenLastCalledWith("alice", OTHER);
  });

  it("is noticed when a restored database hands out the same version again", async () => {
    const tab = await openTab();
    await sync(tab, 0);
    const purge = vi.fn(async () => undefined);
    tab.registerEncryptedDatabase(DATABASE, async () => undefined, purge);
    const sealed = await tab.encryptForStorage(ORG, "cleared");
    await sync(tab, 0, [organizationSeed(ORG, 0, 150), organizationSeed(OTHER)]);
    expect(purge).toHaveBeenCalledExactlyOnceWith("alice", ORG);
    expect(await readFrom(tab, ORG, sealed)).toBe("unreadable");
  });

  it("deletes nothing on the word of a server that has no seeds per organization", async () => {
    const running = await openTab();
    await sync(running, 1);
    const purge = vi.fn(async () => undefined);
    running.registerEncryptedDatabase(DATABASE, async () => undefined, purge);
    const sealed = await running.encryptForStorage(ORG, "kept");
    await sync(running, 1, null);
    expect(await readFrom(running, ORG, sealed)).toBe("kept");

    const reloaded = await openTab();
    await expect(sync(reloaded, 1, null)).rejects.toThrow("did not name");
    expect(reloaded.isStorageEncryptionReady()).toBe(false);
    await sync(reloaded, 1);
    expect(await readFrom(reloaded, ORG, sealed)).toBe("kept");
    expect(purge).not.toHaveBeenCalled();
  });

  it("keeps rows of an earlier version, and those written before a new seed was here", async () => {
    const before = await signedInTab();
    const asked = vi.fn();
    window.addEventListener(before.ENCRYPTION_SEED_MISSING_EVENT, asked);
    const sealed = await before.encryptForStorage(ORG, "early");
    await before.encryptForStorage(ORG, "again");
    expect(asked).toHaveBeenCalledOnce();
    const tab = await openTab();
    await sync(tab, 0);
    expect(await readFrom(tab, ORG, sealed)).toBe("early");
  });
});

describe("clearing this browser", () => {
  it("waits for the connections of this tab, then deletes and starts a new key", async () => {
    const tab = await signedInTab();
    const sibling = await signedInTab();
    await putRow();
    const sealed = await tab.encryptForStorage(ORG, "old");
    let release!: () => void;
    tab.registerEncryptedDatabase(DATABASE, () => new Promise((resolve) => (release = resolve)));
    const clearing = tab.clearLocalEncryptedStorage();
    await vi.waitFor(() => expect(release).toBeDefined());
    expect(await databases()).toContain(DATABASE);
    expect(tab.isStorageEncryptionReady()).toBe(false);
    release();
    await clearing;
    await delivered();
    expect(await databases()).not.toContain(DATABASE);
    expect(await read(tab, sealed)).toBe("unreadable");
    expect(await read(sibling, await tab.encryptForStorage(ORG, "new"))).toBe("new");
  });

  it("gives up on a database another tab holds, and starts over once that tab lets go", async () => {
    const tab = await signedInTab();
    const sibling = await signedInTab();
    await putRow();
    const sealed = await tab.encryptForStorage(ORG, "old");
    const stuck = await openDB(DATABASE, 1);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    for (const attempt of [1, 2]) {
      const refused = expect(
        tab.clearLocalEncryptedStorage(),
        `attempt ${attempt}`,
      ).rejects.toThrow(tab.LocalStorageWipeError);
      await vi.advanceTimersByTimeAsync(5_000);
      await refused;
    }
    vi.useRealTimers();
    expect(stored.has(STORED_KEY)).toBe(false);
    await delivered();
    expect(await read(tab, sealed)).toBe("unreadable");
    expect(await read(sibling, sealed)).toBe("unreadable");
    stuck.close();
    await tab.clearLocalEncryptedStorage();
    await delivered();
    expect(await databases()).not.toContain(DATABASE);
    expect(await read(sibling, await tab.encryptForStorage(ORG, "new"))).toBe("new");
  });
});

describe("a tab another one leaves without a key", () => {
  it("hears that the wipe began", async () => {
    const acting = await signedInTab();
    const other = await signedInTab();
    const wiping = vi.fn();
    window.addEventListener(other.ENCRYPTION_WIPING_EVENT, wiping);
    let release!: () => void;
    acting.registerEncryptedDatabase(DATABASE, () => new Promise((resolve) => (release = resolve)));
    const clearing = acting.clearLocalEncryptedStorage();
    await delivered();
    expect(wiping).toHaveBeenCalledOnce();
    expect(other.isStorageEncryptionReady()).toBe(false);
    release();
    await clearing;
  });
});

describe("sign-out", () => {
  it("takes the key from every tab and from storage", async () => {
    const acting = await signedInTab();
    const other = await signedInTab();
    acting.teardownStorageEncryption();
    await delivered();
    expect(acting.isStorageEncryptionReady()).toBe(false);
    expect(other.isStorageEncryptionReady()).toBe(false);
    expect(stored.has(STORED_KEY)).toBe(false);
  });

  it("leaves a newer key alone when the message arrives late", async () => {
    const acting = await signedInTab();
    await signedInTab();
    acting.teardownStorageEncryption();
    await acting.initStorageEncryption(SEED, "alice");
    const key = stored.get(STORED_KEY);
    await delivered();
    expect(key).toBeDefined();
    expect(stored.get(STORED_KEY)).toBe(key);
  });

  it("drops the key of the previous user once another account signs in", async () => {
    const alice = await signedInTab();
    await signedInTab(NEXT_SEED, "bob");
    await delivered();
    expect(alice.isStorageEncryptionReady()).toBe(false);
  });
});
