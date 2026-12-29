import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configureStore } from "@reduxjs/toolkit";
import { AUTH_STORAGE_KEY } from "@/features/auth/store/credentialStorage";
import { syncStorageEncryption } from "@/config/api";
import { sessionsReducer, revokeOtherSessions } from "@/features/settings/store/sessionsSlice";
import {
  decryptFromStorage,
  encryptForStorage,
  isStorageEncryptionReady,
  teardownStorageEncryption,
} from "@/shared/crypto/storageEncryption";
import type { RootState } from "@/app/store";

const server = vi.hoisted(() => ({ getCacheKeySeed: vi.fn(), revokeOtherSessions: vi.fn() }));
vi.mock("@connectrpc/connect", async (original) => ({
  ...(await original<typeof import("@connectrpc/connect")>()),
  createClient: () => server,
}));
vi.mock("@connectrpc/connect-web", () => ({ createConnectTransport: () => ({}) }));
vi.mock("@/config/env", () => ({ env: { apiBaseUrl: "http://test" } }));

const SEED = new Uint8Array(32).fill(1);
const NEXT_SEED = new Uint8Array(32).fill(2);
const THIRD_SEED = new Uint8Array(32).fill(3);

/** "Sign out all others" as the user clicks it. */
function signOutOthers(): Promise<number> {
  const store = configureStore({
    reducer: { sessions: sessionsReducer, auth: () => ({ user: { id: "alice" } }) },
  });
  const getState = store.getState as unknown as () => RootState;
  return revokeOtherSessions()(store.dispatch, getState, undefined).unwrap();
}

/** What a page opened with the seeds the server holds now makes of a stored ciphertext. */
async function readAfterReload(sealed: ArrayBuffer): Promise<string> {
  vi.resetModules();
  const page = await import("@/config/api");
  const crypto = await import("@/shared/crypto/storageEncryption");
  await page.syncStorageEncryption("alice");
  const text = await crypto.decryptFromStorage<string>("org", sealed).catch(() => "unreadable");
  crypto.teardownStorageEncryption();
  return text;
}

function signIn(userId: string | null): void {
  localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(userId && { user: { id: userId } }));
}

beforeEach(() => {
  const stored = new Map<string, string>();
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
    removeItem: (key: string) => void stored.delete(key),
  });
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  server.getCacheKeySeed.mockReset().mockResolvedValue({ cacheKeySeed: SEED });
  server.revokeOtherSessions.mockReset();
  signIn("alice");
});

afterEach(() => {
  teardownStorageEncryption();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("tries again after a failure, at once when the browser comes back online", async () => {
  server.getCacheKeySeed.mockRejectedValueOnce(new Error("offline"));
  const syncing = syncStorageEncryption("alice");
  await vi.waitFor(() => expect(console.warn).toHaveBeenCalled());
  expect(isStorageEncryptionReady()).toBe(false);
  window.dispatchEvent(new Event("online"));
  await syncing;
  expect(isStorageEncryptionReady()).toBe(true);
});

it("stops trying once the user has signed out", async () => {
  server.getCacheKeySeed.mockRejectedValue(new Error("offline"));
  const syncing = syncStorageEncryption("alice");
  await vi.waitFor(() => expect(console.warn).toHaveBeenCalled());
  signIn(null);
  window.dispatchEvent(new Event("online"));
  await syncing;
  expect(server.getCacheKeySeed).toHaveBeenCalledOnce();
  expect(isStorageEncryptionReady()).toBe(false);
});

it("asks once more when the seed changes while an answer is on its way", async () => {
  let answer!: (response: { cacheKeySeed: Uint8Array }) => void;
  server.getCacheKeySeed
    .mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
    .mockResolvedValue({ cacheKeySeed: NEXT_SEED });
  const syncing = syncStorageEncryption("alice");
  await vi.waitFor(() => expect(server.getCacheKeySeed).toHaveBeenCalledOnce());
  void syncStorageEncryption("alice");
  answer({ cacheKeySeed: SEED });
  await syncing;
  const sealed = await encryptForStorage("org", "kept");
  await syncStorageEncryption("alice");
  expect(server.getCacheKeySeed).toHaveBeenCalledTimes(3);
  expect(await decryptFromStorage("org", sealed)).toBe("kept");
});

describe("signing all others out", () => {
  let sealed: ArrayBuffer;
  beforeEach(async () => {
    await syncStorageEncryption("alice");
    sealed = await encryptForStorage("org", "unsynced");
  });

  it("keeps this browser's stored edits", async () => {
    server.revokeOtherSessions.mockResolvedValue({ revokedCount: 2, newCacheKeySeed: NEXT_SEED });
    expect(await signOutOthers()).toBe(2);
    server.getCacheKeySeed.mockResolvedValue({ cacheKeySeed: NEXT_SEED });
    expect(await readAfterReload(sealed)).toBe("unsynced");
  });

  it("succeeds when only the answer got lost", async () => {
    server.revokeOtherSessions.mockImplementation(async () => {
      server.getCacheKeySeed.mockResolvedValue({
        cacheKeySeed: NEXT_SEED,
        replacedCacheKeySeed: SEED,
      });
      throw new Error("connection lost");
    });
    await expect(signOutOthers()).resolves.toBe(0);
    expect(await decryptFromStorage("org", sealed)).toBe("unsynced");
    expect(await readAfterReload(sealed)).toBe("unsynced");
  });

  it("keeps the edits when the connection goes with the answer and the page is closed", async () => {
    server.revokeOtherSessions.mockImplementation(async () => {
      server.getCacheKeySeed.mockRejectedValue(new Error("offline"));
      throw new Error("offline");
    });
    await expect(signOutOthers()).rejects.toThrow("offline");
    server.getCacheKeySeed.mockResolvedValue({
      cacheKeySeed: NEXT_SEED,
      replacedCacheKeySeed: SEED,
    });
    expect(await readAfterReload(sealed)).toBe("unsynced");
  });

  it("does not undo a clear this browser has not heard of", async () => {
    server.getCacheKeySeed.mockResolvedValue({ cacheKeySeed: NEXT_SEED });
    server.revokeOtherSessions.mockResolvedValue({ revokedCount: 1, newCacheKeySeed: THIRD_SEED });
    await signOutOthers();
    server.getCacheKeySeed.mockResolvedValue({
      cacheKeySeed: THIRD_SEED,
      replacedCacheKeySeed: NEXT_SEED,
    });
    expect(await readAfterReload(sealed)).toBe("unreadable");
  });

  it("does not start while the server cannot say which seed is current", async () => {
    server.getCacheKeySeed.mockRejectedValue(new Error("unavailable"));
    await expect(signOutOthers()).rejects.toThrow("unavailable");
    expect(server.revokeOtherSessions).not.toHaveBeenCalled();
    expect(await decryptFromStorage("org", sealed)).toBe("unsynced");
  });
});

it("ends the wait for a retry when the server shows a sign of life", async () => {
  server.getCacheKeySeed.mockRejectedValueOnce(new Error("restarting"));
  const syncing = syncStorageEncryption("alice");
  await vi.waitFor(() => expect(console.warn).toHaveBeenCalled());
  void syncStorageEncryption("alice");
  await syncing;
  expect(isStorageEncryptionReady()).toBe(true);
});

it("writes nothing of the next account under the key of the last one", async () => {
  await syncStorageEncryption("alice");
  signIn("bob");
  server.getCacheKeySeed.mockRejectedValueOnce(new Error("unavailable"));
  const syncing = syncStorageEncryption("bob");
  await vi.waitFor(() => expect(console.warn).toHaveBeenCalled());
  expect(isStorageEncryptionReady()).toBe(false);
  server.getCacheKeySeed.mockResolvedValue({ cacheKeySeed: NEXT_SEED });
  void syncStorageEncryption("bob");
  await syncing;
  expect(isStorageEncryptionReady()).toBe(true);
});
