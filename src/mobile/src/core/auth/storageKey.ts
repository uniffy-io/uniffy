import {
  AESEncryptionKey,
  AESSealedData,
  aesDecryptAsync,
  aesEncryptAsync,
  CryptoDigestAlgorithm,
  digest,
} from "expo-crypto";
import * as SecureStore from "expo-secure-store";
import { fromBase64 } from "@core/base64";
import { decodeUtf8, encodeUtf8 } from "lib0/string";
import { authApi } from "@core/auth/authApi";

/**
 * Keys of the encrypted stores on this phone. SecureStore holds each one wrapped by a key derived
 * from a seed the server keeps per user. The seed stays in memory, so a phone whose session was
 * revoked cannot open its stores, and replacing the seed makes them unreadable on every device. Rows
 * of an organization are sealed with a key derived from the store's key and a seed of that
 * membership, which the organization's admins can replace without reaching any other data.
 */

const secureOptions = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };
const WRAPPED_PREFIX = "wrapped:";
const WRAPPING_LABEL = "uniffy-mobile-storage-kek";
const ORGANIZATION_LABEL = "uniffy-mobile-storage-organization";
const TAG_LABEL = "uniffy-mobile-storage-tag";
const SYNC_RETRY_MS = 2_000;
const SYNC_RETRY_MAX_MS = 60_000;

export interface SealedStore {
  /** SecureStore entry that holds the user's key. */
  entry: (userId: string) => string;
  /**
   * Deletes the user's rows. Runs when no key can ever open them again. `replaced` is false when
   * there was no key at all, as on the first start after an update of the app.
   */
  wipe: (userId: string, replaced: boolean) => Promise<void>;
  /** Deletes the rows of one organization. Never waits for the store's turn. */
  wipeOrganization: (userId: string, organizationId: string) => Promise<void>;
  /** In turn with the store's own writes: wipes `organizationIds` and opens the user's key again. */
  reopen: (userId: string, organizationIds: readonly string[]) => Promise<unknown>;
}

interface OrganizationSeed {
  hex: string;
  /** Recognizes the seed. Safe to store, since nobody gets from it to the 32 random bytes. */
  tag: string;
  /** How often an admin of the organization replaced the seed. */
  version: number;
}
type OrganizationSeeds = ReadonlyMap<string, OrganizationSeed>;

interface HeldSeed {
  hex: string;
  wrappingKey: AESEncryptionKey;
}

const stores = new Set<SealedStore>();
const seeds = new Map<string, HeldSeed>();
const organizationSeeds = new Map<string, OrganizationSeeds>();
const missingSeeds = new Set<string>();
const derivedKeys = new WeakMap<AESEncryptionKey, Map<string, Promise<AESEncryptionKey>>>();
const opened = new Map<string, Promise<AESEncryptionKey>>();
let forgets = 0;
let signedInUser: string | null = null;
let syncRetry: ReturnType<typeof setTimeout> | undefined;

let lockTail: Promise<unknown> = Promise.resolve();
/** Every change of a key or the seed runs alone, or a store could meet a new seed with an old key. */
function withKeyLock<T>(work: () => Promise<T>): Promise<T> {
  const run = lockTail.then(work);
  lockTail = run.catch(() => undefined);
  return run;
}

export function registerSealedStore(store: SealedStore): SealedStore {
  stores.add(store);
  return store;
}

const toHex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

async function deriveSeed(userId: string, seed: Uint8Array): Promise<HeldSeed> {
  if (seed.length === 0) throw new Error("Storage seed unavailable");
  const hex = toHex(seed);
  // The seed is 32 random bytes, so one hash separates its uses.
  const material = encodeUtf8(`${WRAPPING_LABEL}|${userId}|${hex}`) as Uint8Array<ArrayBuffer>;
  const wrapping = new Uint8Array(await digest(CryptoDigestAlgorithm.SHA256, material));
  return { hex, wrappingKey: await AESEncryptionKey.import(toHex(wrapping), "hex") };
}

interface ServerSeeds {
  current: HeldSeed;
  /**
   * The seed this session replaced when it signed the others out, or null after any other change.
   * What rests here under that one is kept, everything older is wiped.
   */
  replaced: HeldSeed | null;
  /** Null from a server that has no seeds per organization, such as during an update of it. */
  organizations: OrganizationSeeds | null;
}

async function fetchSeeds(userId: string): Promise<ServerSeeds> {
  const startedAt = forgets;
  const answer = await authApi.getCacheKeySeed();
  const { cacheKeySeed, replacedCacheKeySeed } = answer;
  const current = await deriveSeed(userId, cacheKeySeed);
  const replaced = replacedCacheKeySeed.length
    ? await deriveSeed(userId, replacedCacheKeySeed)
    : null;
  const keys = answer.organizations?.keys;
  const organizations = keys
    ? await Promise.all(
        keys.map(async ({ organizationId, seed, version }) => {
          const hex = toHex(seed);
          return [organizationId, { hex, version, tag: await seedTag(hex) }] as const;
        }),
      )
    : null;
  if (forgets !== startedAt) throw new Error("Session changed");
  return { current, replaced, organizations: organizations && new Map(organizations) };
}

async function seedTag(hex: string): Promise<string> {
  const material = encodeUtf8(`${TAG_LABEL}|${hex}`) as Uint8Array<ArrayBuffer>;
  return toHex(new Uint8Array(await digest(CryptoDigestAlgorithm.SHA256, material), 0, 8));
}

const tagsEntry = (userId: string) => `storage.tags.${userId}`;

/** The seed of each organization that the rows on this phone were stored under. */
async function storedTags(userId: string): Promise<Record<string, string>> {
  const stored = await SecureStore.getItemAsync(tagsEntry(userId), secureOptions);
  return stored === null ? {} : (JSON.parse(stored) as Record<string, string>);
}

/** Call once nothing rests here under an older seed. */
async function storeTags(userId: string): Promise<void> {
  const organizations = organizationSeeds.get(userId);
  if (!organizations) return;
  const next = JSON.stringify(
    Object.fromEntries([...organizations].map(([id, own]) => [id, own.tag])),
  );
  const entry = tagsEntry(userId);
  if ((await SecureStore.getItemAsync(entry, secureOptions)) !== next)
    await SecureStore.setItemAsync(entry, next, secureOptions);
}

/** For a sign-out, which leaves no row the tags could speak of. */
export async function discardSeedTags(userId: string): Promise<void> {
  await SecureStore.deleteItemAsync(tagsEntry(userId), secureOptions);
}

/** Organizations whose rows rest under a replaced seed, or that the server no longer names. */
function outdatedOrganizations(
  stored: Record<string, string>,
  organizations: OrganizationSeeds,
): string[] {
  return [
    ...[...organizations].filter(([id, { tag, version }]) =>
      // Rows older than any tag are from before the first replaced seed, or cannot be told apart.
      id in stored ? stored[id] !== tag : version > 0,
    ),
    ...Object.entries(stored).filter(([id]) => !organizations.has(id)),
  ].map(([id]) => id);
}

interface Alignment {
  seeds: ServerSeeds;
  /** The stores this phone has open must start over. */
  cleared: boolean;
  /** Organizations whose rows the stores must delete in their turn. */
  outdated: string[];
}

/** Asks the server for the seeds and takes them over. Runs inside the lock. */
async function bringInLine(userId: string): Promise<Alignment> {
  const before = seeds.get(userId);
  const answer = await fetchSeeds(userId);
  const { organizations } = answer;
  const stored = await storedTags(userId);
  // Rows under the key of an organization would look damaged to a store that opens without it.
  if (!before && !organizations && Object.keys(stored).length > 0)
    throw new Error("The server did not name the seeds of the organizations");
  let outdated = organizations ? outdatedOrganizations(stored, organizations) : [];
  // Before the first key opens no write is under way, so the rows go before anybody reads them.
  if (!before && outdated.length > 0) {
    await wipeOrganizations(userId, outdated);
    outdated = [];
  }
  if (organizations) {
    organizationSeeds.set(userId, organizations);
    if (outdated.length === 0) await storeTags(userId);
  }
  if (before?.hex === answer.current.hex) return { seeds: answer, cleared: false, outdated };
  // Also after a restart: the app may have been closed before it learned what its request did.
  if (answer.replaced) await rewrapKeys(userId, answer.replaced, answer.current);
  seeds.set(userId, answer.current);
  const cleared = before !== undefined && before.hex !== answer.replaced?.hex;
  if (cleared) for (const store of stores) opened.delete(store.entry(userId));
  return { seeds: answer, cleared, outdated };
}

async function wipeOrganizations(userId: string, organizationIds: string[]): Promise<void> {
  for (const store of stores)
    for (const organizationId of organizationIds)
      await store.wipeOrganization(userId, organizationId);
}

async function heldSeed(userId: string): Promise<HeldSeed> {
  return seeds.get(userId) ?? (await bringInLine(userId)).seeds.current;
}

/** Resolves once the seed is here. Unlike opening a key this never wipes a store. */
export async function storageSeed(userId: string): Promise<void> {
  await withKeyLock(() => heldSeed(userId));
}

async function wrapKey(entry: string, key: AESEncryptionKey, seed: HeldSeed): Promise<void> {
  const sealed = await aesEncryptAsync(encodeUtf8(await key.encoded("hex")), seed.wrappingKey, {
    additionalData: encodeUtf8(entry),
  });
  await SecureStore.setItemAsync(
    entry,
    WRAPPED_PREFIX + (await sealed.combined("base64")),
    secureOptions,
  );
}

/** The stored key, or null when there is none this seed opens. */
async function readKey(entry: string, seed: HeldSeed): Promise<AESEncryptionKey | null> {
  // A read error is no answer: it rejects here and must never lead to a wipe.
  const stored = await SecureStore.getItemAsync(entry, secureOptions);
  if (stored === null) return null;
  if (!stored.startsWith(WRAPPED_PREFIX)) {
    // Wrapped in place, so the rows under it stay.
    const key = await AESEncryptionKey.import(stored, "hex");
    await wrapKey(entry, key, seed);
    return key;
  }
  // Android takes only bytes here. Outside the try, since a broken call must never lead to a wipe.
  const wrapped = AESSealedData.fromCombined(fromBase64(stored.slice(WRAPPED_PREFIX.length)));
  let encoded: string;
  try {
    encoded = await aesDecryptAsync(wrapped, seed.wrappingKey, {
      output: "base64",
      additionalData: encodeUtf8(entry),
    });
  } catch {
    return null;
  }
  return AESEncryptionKey.import(decodeUtf8(fromBase64(encoded)), "hex");
}

/**
 * The user's key for a store. Rows whose key is gone or wrapped under a replaced seed can never be
 * read again, so they are wiped before a new key is made. Rejects while the seed cannot be loaded,
 * and touches nothing then.
 */
export function storageKey(store: SealedStore, userId: string): Promise<AESEncryptionKey> {
  const entry = store.entry(userId);
  const existing = opened.get(entry);
  if (existing) return existing;
  const opening = withKeyLock(async () => {
    const startedAt = forgets;
    const seed = await heldSeed(userId);
    const stored = await readKey(entry, seed);
    if (stored) return stored;
    const replaced = (await SecureStore.getItemAsync(entry, secureOptions)) !== null;
    await store.wipe(userId, replaced);
    const key = await AESEncryptionKey.generate();
    if (forgets !== startedAt) throw new Error("Session changed");
    await wrapKey(entry, key, seed);
    return key;
  });
  opened.set(entry, opening);
  void opening.catch(() => {
    if (opened.get(entry) === opening) opened.delete(entry);
  });
  return opening;
}

/**
 * The key for an organization's rows in a store. Until the seed of the organization is here, and on
 * a server that has none, it is the store's own key.
 */
export async function organizationKey(
  store: SealedStore,
  userId: string,
  organizationId: string,
): Promise<AESEncryptionKey> {
  const key = await storageKey(store, userId);
  const own = organizationSeeds.get(userId)?.get(organizationId);
  if (!own) {
    askForSeed(organizationId);
    return key;
  }
  const derived = derivedKeys.get(key) ?? new Map<string, Promise<AESEncryptionKey>>();
  derivedKeys.set(key, derived);
  const name = `${organizationId}|${own.hex}`;
  const existing = derived.get(name) ?? deriveOrganizationKey(key, organizationId, own.hex);
  derived.set(name, existing);
  return existing;
}

async function deriveOrganizationKey(
  key: AESEncryptionKey,
  organizationId: string,
  seedHex: string,
): Promise<AESEncryptionKey> {
  // Both inputs are 32 random bytes, so one hash separates the organizations.
  const material = encodeUtf8(
    [ORGANIZATION_LABEL, await key.encoded("hex"), organizationId, seedHex].join("|"),
  ) as Uint8Array<ArrayBuffer>;
  const derived = new Uint8Array(await digest(CryptoDigestAlgorithm.SHA256, material));
  return AESEncryptionKey.import(toHex(derived), "hex");
}

/** Such as an organization joined since the last answer. Asked once each. */
function askForSeed(organizationId: string): void {
  if (missingSeeds.has(organizationId)) return;
  missingSeeds.add(organizationId);
  void syncStorageSeeds();
}

/** Opens a row of an organization; resolves with its plaintext in base64. */
export async function openSealed(
  store: SealedStore,
  userId: string,
  organizationId: string,
  ciphertext: Uint8Array,
  additionalData: Uint8Array,
): Promise<string> {
  const own = await organizationKey(store, userId, organizationId);
  const open = (key: AESEncryptionKey) =>
    aesDecryptAsync(AESSealedData.fromCombined(ciphertext), key, {
      output: "base64",
      additionalData,
    });
  try {
    return await open(own);
  } catch (error) {
    // Rows from before the organization had a seed are under the store's own key.
    const key = await storageKey(store, userId);
    if (key === own) throw error;
    return open(key);
  }
}

/** Drops the user's key of a store. Without it the rows are unreadable, so it goes before them. */
export async function discardStorageKey(store: SealedStore, userId: string): Promise<void> {
  const entry = store.entry(userId);
  opened.delete(entry);
  await SecureStore.deleteItemAsync(entry, secureOptions);
}

/** Wraps the user's stored keys, which the seed `before` opens, for the seed `now`. */
async function rewrapKeys(userId: string, before: HeldSeed, now: HeldSeed): Promise<void> {
  for (const store of stores) {
    const entry = store.entry(userId);
    try {
      const key = await readKey(entry, before);
      if (key) await wrapKey(entry, key, now);
    } catch (error) {
      console.warn("[auth] stored data could not be kept", error);
    }
  }
}

/**
 * Asks the server for the seed again. When it was replaced, by the user on another device or by an
 * admin, what this phone stored under the old one is wiped.
 */
async function syncStorageSeed(userId: string): Promise<void> {
  const { cleared, outdated } = await withKeyLock(() => bringInLine(userId));
  if (cleared || outdated.length > 0) await restartStores(userId, outdated);
}

/** Rejects when rows of an outdated organization could not be deleted, so the caller asks again. */
async function restartStores(userId: string, outdated: string[]): Promise<void> {
  const restarted = await reopenStores(userId, outdated);
  if (outdated.length === 0) return;
  if (!restarted) throw new Error("Rows of a cleared organization are still here");
  await withKeyLock(() => storeTags(userId));
}

/** Loads the seed of the user who just signed in or came back, as `syncStorageSeeds` does. */
export function openStorageSeed(userId: string): Promise<void> {
  signedInUser = userId;
  return syncStorageSeeds();
}

/** Checks the seed of whoever is signed in, and tries again until the server answers. */
export async function syncStorageSeeds(attempt = 0): Promise<void> {
  clearTimeout(syncRetry);
  const startedAt = forgets;
  try {
    const users = new Set(seeds.keys());
    if (signedInUser) users.add(signedInUser);
    for (const userId of users) await syncStorageSeed(userId);
  } catch {
    if (forgets !== startedAt) return;
    clearTimeout(syncRetry);
    syncRetry = setTimeout(
      () => void syncStorageSeeds(attempt + 1),
      Math.min(SYNC_RETRY_MS * 2 ** attempt, SYNC_RETRY_MAX_MS),
    );
  }
}

/**
 * Keeps this phone's stores through `changeSeed`, a request that replaces the seed to shut other
 * devices out and resolves with the new one. The keys are brought in line first, so a clear this
 * phone has not heard of still wipes it.
 */
export async function keepStorageKeys(
  userId: string,
  changeSeed: () => Promise<Uint8Array>,
): Promise<void> {
  const { cleared, outdated } = await withKeyLock(async () => {
    const before = await bringInLine(userId);
    const startedAt = forgets;
    let now: HeldSeed;
    try {
      const answer = await changeSeed();
      // An older server replaces the seed too, but its answer does not say so.
      now =
        answer.length > 0 ? await deriveSeed(userId, answer) : (await fetchSeeds(userId)).current;
    } catch (error) {
      // The answer can get lost after the server did it. Then the server names the replaced seed.
      const after = await bringInLine(userId).catch(() => null);
      if (after?.seeds.replaced?.hex !== before.seeds.current.hex) throw error;
      return before;
    }
    await rewrapKeys(userId, before.seeds.current, now);
    if (forgets === startedAt) seeds.set(userId, now);
    return before;
  });
  // The request worked, so rows that could not be deleted are left to the next check.
  if (cleared || outdated.length > 0)
    await restartStores(userId, outdated).catch((error) =>
      console.warn("[auth] a cleared organization is still stored", error),
    );
}

/**
 * Makes what every device of the user stored unreadable, through `rotateSeed`, and starts over.
 * `beforeRestart` runs once the server did it and outside the lock, so it may use the stores.
 */
export async function clearStorageKeys(
  userId: string,
  rotateSeed: () => Promise<Uint8Array>,
  beforeRestart: () => Promise<void>,
): Promise<void> {
  await withKeyLock(async () => {
    const answer = await rotateSeed();
    const startedAt = forgets;
    const now = await deriveSeed(userId, answer);
    for (const store of stores) opened.delete(store.entry(userId));
    if (forgets === startedAt) seeds.set(userId, now);
  });
  // The server did it, so nothing after this can make the clear fail.
  await beforeRestart().catch((error) =>
    console.warn("[auth] discarded data could not be deleted", error),
  );
  await reopenStores(userId, []);
}

/** A store whose key was replaced and that fails here wipes with its next use. */
async function reopenStores(userId: string, outdated: readonly string[]): Promise<boolean> {
  const results = await Promise.allSettled(
    [...stores].map((store) => store.reopen(userId, outdated)),
  );
  for (const result of results)
    if (result.status === "rejected")
      console.warn("[auth] a store could not be started over", result.reason);
  return results.every(({ status }) => status === "fulfilled");
}

/** Forgets the seed and every open key. The stores stay as ciphertext until the user signs in again. */
export function forgetStorageKeys(): void {
  forgets += 1;
  signedInUser = null;
  clearTimeout(syncRetry);
  seeds.clear();
  organizationSeeds.clear();
  missingSeeds.clear();
  opened.clear();
}
