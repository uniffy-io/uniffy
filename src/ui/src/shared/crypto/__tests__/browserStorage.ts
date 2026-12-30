import { IDBFactory } from "fake-indexeddb";
import { openDB } from "idb";
import { vi } from "vitest";

const DEVICE_SEED = new Uint8Array(32).fill(7);

/** An empty browser profile. Every module graph imported after it is one more tab of it. */
export function installBrowser(): Map<string, string> {
  const values = new Map<string, string>();
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("BroadcastChannel", undefined);
  vi.stubGlobal("localStorage", {
    get length() {
      return values.size;
    },
    key: (index: number) => [...values.keys()][index] ?? null,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  });
  return values;
}

/** Starts a tab without its storage key; `signIn` hands it over, as shortly after sign in. */
export async function openTab() {
  vi.resetModules();
  const tabWindow = new EventTarget();
  vi.stubGlobal("window", tabWindow);
  const encryption = await import("@/shared/crypto/storageEncryption");
  const sealed = await import("@/shared/crypto/sealedValues");
  /** Events of the key reach the listeners of this tab only. */
  const inTab = async (work: () => Promise<void> | void) => {
    vi.stubGlobal("window", tabWindow);
    await work();
  };
  return {
    ...sealed,
    signIn: (userId = "user") => inTab(() => encryption.initStorageEncryption(DEVICE_SEED, userId)),
    tearDown: () => inTab(encryption.teardownStorageEncryption),
    clearDevice: () => inTab(encryption.clearLocalEncryptedStorage),
  };
}

export type Tab = Awaited<ReturnType<typeof openTab>>;

/** Runs `work` as a plain HTTP origin, where the browser offers no Web Crypto. */
export async function withoutWebCrypto(work: () => Promise<void>): Promise<void> {
  const secure = crypto;
  vi.stubGlobal("crypto", { getRandomValues: secure.getRandomValues.bind(secure) });
  try {
    await work();
  } finally {
    vi.stubGlobal("crypto", secure);
  }
}

export async function sealedRows() {
  // Opening a database that does not exist yet would create it without its stores.
  const existing = await indexedDB.databases();
  if (!existing.some(({ name }) => name === "uniffy-sealed-values")) return [];
  const db = await openDB("uniffy-sealed-values");
  const rows = await db.getAll("values");
  db.close();
  return rows;
}

/** Everything stored, ciphertext bytes included. */
export async function visibleOnDevice(): Promise<string> {
  const rows = await sealedRows();
  const bytes = rows.map((row) => new TextDecoder().decode(row.data));
  return JSON.stringify([rows, bytes, Object.fromEntries(localStorageEntries())]);
}

function localStorageEntries(): [string, string | null][] {
  return Array.from({ length: localStorage.length }, (_, index) => {
    const key = localStorage.key(index)!;
    return [key, localStorage.getItem(key)];
  });
}
