/**
 * AES-256-GCM encryption for what the browser stores. A server seed derives a wrapping key, and the
 * data key rests only wrapped by it, so rotating the seed makes every stored row unreadable. Rows of
 * an organization are sealed with a key derived from the data key and a seed of that membership,
 * which the organization's admins can replace without reaching any other data.
 */

const HKDF_SALT = new TextEncoder().encode("uniffy-client-storage-kek");
const ORGANIZATION_INFO = "uniffy-client-storage-organization";
const WRAPPED_DEK_KEY = "uniffy_wrapped_dek";
/** Recognizes the seed of each organization that the rows here were stored under. */
const ORGANIZATION_TAGS_KEY = "uniffy_organization_seed_tags";
const ENCRYPTION_CHANNEL_NAME = "uniffy-storage-encryption";
const KEY_LOCK = "uniffy:storage-key";
/** Every tab closes its connection when asked, so a database still there after this long is stuck. */
const DELETE_LIMIT_MS = 5_000;

/** Listed by name, so a wipe also covers a database whose module this tab never loaded. */
const ENCRYPTED_DB_NAMES: string[] = [
  "uniffy-realtime-yjs",
  "uniffy-chat-sends",
  "uniffy-project-tasks",
  "uniffy-uploads",
  "uniffy-sealed-values",
  // Nothing writes it, but browsers that ran an earlier version can still hold one.
  "uniffy-thumbnails",
];
const databaseClosers = new Map<string, () => Promise<void>>();
const organizationPurges = new Map<string, OrganizationPurge>();
/** Deletions under way. The browser finishes one a stuck tab holds up once that tab lets go. */
const deletions = new Map<string, Promise<void>>();

// Module-scoped, so the seed and the unwrapped key never leave memory.
let activeDEK: CryptoKey | null = null;
let held: HeldSeeds | null = null;
let encryptionChannel: BroadcastChannel | null = null;
/** Grows with every teardown, so a key setup under way when one runs stores nothing. */
let teardowns = 0;

/**
 * Stored rows are gone and a new key is in use; what this tab still holds must be written again.
 * `rekeyCovers` tells for which organizations.
 */
export const ENCRYPTION_REKEY_EVENT = "uniffy:encryption:rekey";
export const ENCRYPTION_TEARDOWN_EVENT = "uniffy:encryption:teardown";
/** Another tab wipes the stores and this one has no key until a new one is stored. */
export const ENCRYPTION_WIPING_EVENT = "uniffy:encryption:wiping";
/** Something was stored for an organization whose seed is not here, such as one just joined. */
export const ENCRYPTION_SEED_MISSING_EVENT = "uniffy:encryption:seed-missing";
export const ENCRYPTION_READY_EVENT = "uniffy:encryption:ready";

function dispatch(event: string): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(event));
}

class RekeyEvent extends Event {
  /** Null when every row is gone. */
  constructor(readonly organizationIds: readonly string[] | null) {
    super(ENCRYPTION_REKEY_EVENT);
  }
}

function dispatchRekey(organizationIds: readonly string[] | null): void {
  if (typeof window !== "undefined") window.dispatchEvent(new RekeyEvent(organizationIds));
}

/** Whether an `ENCRYPTION_REKEY_EVENT` concerns the rows of this organization. */
export function rekeyCovers(event: Event, organizationId: string): boolean {
  const organizationIds = event instanceof RekeyEvent ? event.organizationIds : null;
  return organizationIds === null || organizationIds.includes(organizationId);
}

/** Deletes what one organization has in a database, without giving up what the tab still holds. */
type OrganizationPurge = (userId: string, organizationId: string) => Promise<void>;

export interface OrganizationSeed {
  organizationId: string;
  seed: Uint8Array;
  /** How often an admin of the organization replaced the seed. */
  version: number;
}

interface HeldSeeds {
  seed: Uint8Array;
  userId: string;
  organizations: readonly OrganizationSeed[];
}

/** What the server says about the user's seeds. */
export interface StorageSeeds {
  current: Uint8Array;
  /**
   * The seed this session replaced when it signed the others out; empty after any other change.
   * What rests here under that one is kept, everything older is wiped.
   */
  replaced: Uint8Array;
  /** Null from a server that has no seeds per organization, such as during an update of it. */
  organizations: readonly OrganizationSeed[] | null;
}

type EncryptionMessage =
  | { type: "WIPING" }
  | ({ type: "KEY_CHANGED"; wiped: boolean } & HeldSeeds)
  | { type: "TEARDOWN" };

/** False on plain HTTP origins, where the browser offers no Web Crypto and nothing is stored. */
export function isStorageEncryptionSupported(): boolean {
  return Boolean(globalThis.crypto?.subtle);
}

/**
 * Every change of the stored key runs alone across tabs. An RPC that replaces the seed belongs
 * inside, or another tab could read the new seed next to the old key and wipe the rows.
 */
function withKeyLock<T>(work: () => Promise<T>): Promise<T> {
  if (typeof navigator !== "undefined" && navigator.locks) {
    return navigator.locks.request(KEY_LOCK, work) as Promise<T>;
  }
  return work();
}

async function deriveKEK(cacheKeySeed: Uint8Array, userId: string): Promise<CryptoKey> {
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    cacheKeySeed as BufferSource,
    "HKDF",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: HKDF_SALT,
      info: new TextEncoder().encode(userId),
    },
    keyMaterial,
    { name: "AES-KW", length: 256 },
    false,
    ["wrapKey", "unwrapKey"],
  );
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  return btoa(String.fromCharCode(...new Uint8Array(buffer)));
}

function base64ToArrayBuffer(base64: string): ArrayBuffer {
  return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0)).buffer;
}

/** The stored data key, or null when there is none this wrapping key opens. */
async function unwrapStoredKey(kek: CryptoKey): Promise<CryptoKey | null> {
  const stored = localStorage.getItem(WRAPPED_DEK_KEY);
  if (!stored) return null;
  try {
    return await crypto.subtle.unwrapKey(
      "raw",
      base64ToArrayBuffer(stored),
      kek,
      { name: "AES-KW" },
      { name: "AES-GCM", length: 256 },
      true,
      ["encrypt", "decrypt"],
    );
  } catch {
    return null;
  }
}

/** Stores the data key under the seed's wrapping key and holds both, unless a teardown came first. */
async function storeKey(dek: CryptoKey, next: HeldSeeds, startedAt: number): Promise<boolean> {
  const kek = await deriveKEK(next.seed, next.userId);
  const wrapped = await crypto.subtle.wrapKey("raw", dek, kek, { name: "AES-KW" });
  if (teardowns !== startedAt) return false;
  localStorage.setItem(WRAPPED_DEK_KEY, arrayBufferToBase64(wrapped));
  activeDEK = dek;
  held = next;
  return true;
}

async function replaceKey(next: HeldSeeds, startedAt: number): Promise<void> {
  const tags = await tagSeeds(next.organizations);
  const dek = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, [
    "encrypt",
    "decrypt",
  ]);
  if (!(await storeKey(dek, next, startedAt))) return;
  storeTags(tags);
  announceKey(true);
  dispatch(ENCRYPTION_READY_EVENT);
  dispatchRekey(null);
}

type SeedTags = Record<string, string>;

/**
 * A one way hash of 32 random bytes. The version would not do: a restored database can hand it out
 * again with another seed.
 */
async function tagSeeds(organizations: readonly OrganizationSeed[]): Promise<SeedTags> {
  const label = new TextEncoder().encode(`${ORGANIZATION_INFO}|tag|`);
  const tags = organizations.map(async ({ organizationId, seed }) => {
    const digest = await crypto.subtle.digest("SHA-256", new Uint8Array([...label, ...seed]));
    return [organizationId, toHex(new Uint8Array(digest, 0, 8))];
  });
  return Object.fromEntries(await Promise.all(tags)) as SeedTags;
}

function storedTags(): SeedTags {
  try {
    return JSON.parse(localStorage.getItem(ORGANIZATION_TAGS_KEY) ?? "{}") as SeedTags;
  } catch {
    return {};
  }
}

function storeTags(tags: SeedTags): void {
  localStorage.setItem(ORGANIZATION_TAGS_KEY, JSON.stringify(tags));
}

function changedOrganizations(
  before: readonly OrganizationSeed[],
  after: readonly OrganizationSeed[],
): string[] {
  const seeds = new Map(before.map((each) => [each.organizationId, each.seed]));
  return after
    .filter(({ organizationId, seed }) => !sameBytes(seeds.get(organizationId) ?? seed, seed))
    .map(({ organizationId }) => organizationId);
}

/**
 * Takes the seeds of the organizations over and deletes what rests under a replaced one. An
 * organization the server no longer names has no key any more either, but a server that says
 * nothing about them changes nothing. Resolves with the organizations whose rows must be stored
 * again, and with what kept a deletion from working.
 */
async function adoptOrganizations(
  organizations: StorageSeeds["organizations"],
): Promise<{ rekeyed: string[]; refusal: unknown }> {
  const tags = await tagSeeds(organizations ?? []);
  if (!held || !organizations) return { rekeyed: [], refusal: null };
  const { userId, organizations: before } = held;
  const changed = changedOrganizations(before, organizations);
  held = { ...held, organizations };
  const stored = storedTags();
  const named = new Set(organizations.map(({ organizationId }) => organizationId));
  const outdated = [
    ...organizations
      .filter(({ organizationId, version }) =>
        organizationId in stored ? stored[organizationId] !== tags[organizationId] : version > 0,
      )
      .map(({ organizationId }) => organizationId),
    ...Object.keys(stored).filter((organizationId) => !named.has(organizationId)),
  ];
  const purges = await Promise.allSettled(
    outdated.flatMap((organizationId) =>
      [...organizationPurges.values()].map((purge) => purge(userId, organizationId)),
    ),
  );
  if (!held) return { rekeyed: [], refusal: null };
  const refused = purges.find((result) => result.status === "rejected");
  // Without the new tags on record the next sync deletes the rows again.
  if (!refused) storeTags(tags);
  const known = new Set(before.map(({ organizationId }) => organizationId));
  if (changed.length > 0 || outdated.length > 0 || [...named].some((id) => !known.has(id)))
    announceKey(false);
  return { rekeyed: [...new Set([...changed, ...outdated])], refusal: refused?.reason ?? null };
}

function openChannel(): void {
  if (encryptionChannel || typeof BroadcastChannel === "undefined") return;
  encryptionChannel = new BroadcastChannel(ENCRYPTION_CHANNEL_NAME);
  encryptionChannel.onmessage = ({ data }: MessageEvent<EncryptionMessage>) => {
    // The sender removed the stored key. A late message must not remove a newer one.
    if (data.type === "TEARDOWN") dropKey();
    else if (data.type === "WIPING") {
      // A tab that holds no key has nothing to lose and may not even be signed in.
      if (!held) return;
      activeDEK = null;
      dispatch(ENCRYPTION_WIPING_EVENT);
    } else void adoptKey(data);
  };
}

function announceKey(wiped: boolean): void {
  if (!held) return;
  encryptionChannel?.postMessage({
    type: "KEY_CHANGED",
    ...held,
    wiped,
  } satisfies EncryptionMessage);
}

/** Takes over the key another tab stored. */
async function adoptKey({
  seed,
  userId,
  organizations,
  wiped,
}: Extract<EncryptionMessage, { type: "KEY_CHANGED" }>): Promise<void> {
  // A tab that holds no key yet is still setting up and reads the stored one itself.
  if (!held) return;
  if (held.userId !== userId) {
    dropKey();
    return;
  }
  const startedAt = teardowns;
  const kek = await deriveKEK(seed, userId);
  const dek = await unwrapStoredKey(kek);
  if (teardowns !== startedAt) return;
  const wasReady = activeDEK !== null;
  // Null when a later change already replaced the stored key; its own message follows.
  activeDEK = dek;
  if (!dek) return;
  const changed = changedOrganizations(held.organizations, organizations);
  held = { seed, userId, organizations };
  if (!wasReady) dispatch(ENCRYPTION_READY_EVENT);
  if (wiped) dispatchRekey(null);
  else if (changed.length > 0) dispatchRekey(changed);
}

function dropKey(): void {
  teardowns++;
  missingSeeds.clear();
  activeDEK = null;
  held = null;
  dispatch(ENCRYPTION_TEARDOWN_EVENT);
}

/** True when the stored key opened, which `ENCRYPTION_READY_EVENT` then has to tell. */
async function openKey(seeds: StorageSeeds, userId: string): Promise<boolean> {
  const { current: seed, replaced, organizations } = seeds;
  // An ended session can leave the key of another account open in this tab.
  if (held && held.userId !== userId) dropKey();
  const startedAt = teardowns;
  openChannel();
  const kek = await deriveKEK(seed, userId);
  const stored = await unwrapStoredKey(kek);
  if (teardowns !== startedAt) return false;
  // What it held before, so that a change of an organization's seed is noticed.
  const known = held?.organizations ?? organizations ?? [];
  if (stored) {
    activeDEK = stored;
    held = { seed, userId, organizations: known };
    return true;
  }
  if (replaced.length > 0) {
    const kept = await unwrapStoredKey(await deriveKEK(replaced, userId));
    if (kept) {
      const wasReady = activeDEK !== null;
      if (!(await storeKey(kept, { seed, userId, organizations: known }, startedAt))) return false;
      announceKey(false);
      return !wasReady;
    }
  }
  // Without the key that wrote them no stored row can ever be read again.
  await clearAllEncryptedStorage();
  await replaceKey({ seed, userId, organizations: organizations ?? known }, startedAt);
  return false;
}

/** Opens the stored key with the user's seed, or wipes the stores and makes a new one. */
export async function initStorageEncryption(
  cacheKeySeed: Uint8Array,
  userId: string,
): Promise<void> {
  if (!isStorageEncryptionSupported()) return;
  const seeds = { current: cacheKeySeed, replaced: new Uint8Array(), organizations: null };
  await withKeyLock(async () => {
    if (await openKey(seeds, userId)) dispatch(ENCRYPTION_READY_EVENT);
  });
}

/**
 * Brings the key in line with the seed the server holds now. `isCurrent` is asked once the seed is
 * here, since the user may have signed out or changed meanwhile.
 */
export async function syncStorageKey(
  userId: string,
  fetchSeeds: () => Promise<StorageSeeds>,
  isCurrent: () => boolean,
): Promise<void> {
  if (!isStorageEncryptionSupported()) return;
  // Nothing of this user may be written under the key of another one while the seed is on its way.
  if (held && held.userId !== userId) dropKey();
  await withKeyLock(() => bringInLine(userId, fetchSeeds, isCurrent));
}

/** Runs inside the lock. */
async function bringInLine(
  userId: string,
  fetchSeeds: () => Promise<StorageSeeds>,
  isCurrent: () => boolean,
): Promise<StorageSeeds> {
  const seeds = await fetchSeeds();
  const { current, organizations } = seeds;
  if (current.length === 0 || !isCurrent()) return seeds;
  const open = activeDEK !== null && held?.userId === userId;
  // Rows under the key of an organization would look damaged to a store that opens without it.
  if (!open && !organizations && Object.keys(storedTags()).length > 0)
    throw new Error("The server did not name the seeds of the organizations");
  const inLine = open && held && sameBytes(held.seed, current);
  const opened = !inLine && (await openKey(seeds, userId));
  const { rekeyed, refusal } = await adoptOrganizations(organizations);
  if (opened && activeDEK) dispatch(ENCRYPTION_READY_EVENT);
  if (rekeyed.length > 0) dispatchRekey(rekeyed);
  if (refusal) throw new LocalStorageWipeError(refusal);
  return seeds;
}

function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  return left.length === right.length && left.every((byte, index) => byte === right[index]);
}

/** Drops the open key from this tab once its session ended. The stored key waits for the user. */
export function forgetStorageKey(): void {
  if (held) dropKey();
}

/** Clears all in-memory keys and notifies other tabs. */
export function teardownStorageEncryption(): void {
  encryptionChannel?.postMessage({ type: "TEARDOWN" } satisfies EncryptionMessage);
  encryptionChannel?.close();
  encryptionChannel = null;
  localStorage.removeItem(WRAPPED_DEK_KEY);
  localStorage.removeItem(ORGANIZATION_TAGS_KEY);
  dropKey();
}

export function isStorageEncryptionReady(): boolean {
  return activeDEK !== null;
}

// Additional data binds a ciphertext to where it may be read, so a row copied under another
// scope fails authentication instead of decrypting.
function gcmParams(iv: Uint8Array<ArrayBuffer>, additionalData?: Uint8Array): AesGcmParams {
  const params: AesGcmParams = { name: "AES-GCM", iv };
  if (additionalData) params.additionalData = additionalData as Uint8Array<ArrayBuffer>;
  return params;
}

const derivedKeys = new WeakMap<CryptoKey, Map<string, Promise<CryptoKey>>>();

/** One key per use and seed, derived once per data key. */
function derivedKey(
  dek: CryptoKey,
  { organizationId, seed }: Pick<OrganizationSeed, "organizationId" | "seed">,
  use: "seal" | "fingerprint",
): Promise<CryptoKey> {
  const keys = derivedKeys.get(dek) ?? new Map<string, Promise<CryptoKey>>();
  derivedKeys.set(dek, keys);
  const name = [use, organizationId, toHex(seed)].join("|");
  let key = keys.get(name);
  if (!key) {
    key = deriveOrganizationKey(dek, organizationId, seed, use);
    keys.set(name, key);
  }
  return key;
}

async function deriveOrganizationKey(
  dek: CryptoKey,
  organizationId: string,
  seed: Uint8Array,
  use: "seal" | "fingerprint",
): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey(
    "raw",
    await crypto.subtle.exportKey("raw", dek),
    "HKDF",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: seed as BufferSource,
      info: new TextEncoder().encode([ORGANIZATION_INFO, use, organizationId].join("|")),
    },
    material,
    use === "seal"
      ? { name: "AES-GCM", length: 256 }
      : { name: "HMAC", hash: "SHA-256", length: 256 },
    false,
    use === "seal" ? ["encrypt", "decrypt"] : ["sign"],
  );
}

const missingSeeds = new Set<string>();

function organizationSeed(organizationId: string | null): OrganizationSeed | undefined {
  const own = held?.organizations.find((each) => each.organizationId === organizationId);
  if (!own && organizationId && !missingSeeds.has(organizationId)) {
    missingSeeds.add(organizationId);
    dispatch(ENCRYPTION_SEED_MISSING_EVENT);
  }
  return own;
}

/**
 * Returns ArrayBuffer of [12-byte IV | AES-GCM ciphertext]. Until the organization's seed is here
 * the data key seals the row itself, as it does for a row of no organization.
 */
export async function encryptBytesForStorage(
  organizationId: string | null,
  plaintext: Uint8Array,
  additionalData?: Uint8Array,
): Promise<ArrayBuffer> {
  const dek = activeDEK;
  if (!dek) throw new Error("Storage encryption not initialized");
  const own = organizationSeed(organizationId);
  const key = own ? await derivedKey(dek, own, "seal") : dek;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    gcmParams(iv, additionalData),
    key,
    plaintext as Uint8Array<ArrayBuffer>,
  );

  const result = new Uint8Array(iv.length + ciphertext.byteLength);
  result.set(iv);
  result.set(new Uint8Array(ciphertext), iv.length);
  return result.buffer;
}

/** Expects [12-byte IV | AES-GCM ciphertext]; `additionalData` must equal what encryption bound. */
export async function decryptBytesFromStorage(
  organizationId: string | null,
  buffer: ArrayBuffer,
  additionalData?: Uint8Array,
): Promise<Uint8Array> {
  const dek = activeDEK;
  if (!dek) throw new Error("Storage encryption not initialized");
  const data = new Uint8Array(buffer);
  const params = gcmParams(data.slice(0, 12), additionalData);
  const open = (key: CryptoKey) => crypto.subtle.decrypt(params, key, data.slice(12));
  const own = organizationSeed(organizationId);
  if (!own) return new Uint8Array(await open(dek));
  const key = await derivedKey(dek, own, "seal");
  // Rows from before the organization had a seed are under the data key itself.
  return new Uint8Array(await open(key).catch(() => open(dek)));
}

export async function encryptForStorage(
  organizationId: string | null,
  data: unknown,
  additionalData?: Uint8Array,
): Promise<ArrayBuffer> {
  const plaintext = new TextEncoder().encode(JSON.stringify(data));
  return encryptBytesForStorage(organizationId, plaintext, additionalData);
}

export async function decryptFromStorage<T = unknown>(
  organizationId: string | null,
  buffer: ArrayBuffer,
  additionalData?: Uint8Array,
): Promise<T> {
  const plaintext = await decryptBytesFromStorage(organizationId, buffer, additionalData);
  return JSON.parse(new TextDecoder().decode(plaintext)) as T;
}

/**
 * Hex digest for a row key that must be equal for equal content, keyed per organization.
 */
export async function fingerprintForStorage(organizationId: string, text: string): Promise<string> {
  const dek = activeDEK;
  if (!dek) throw new Error("Storage encryption not initialized");
  const own = organizationSeed(organizationId) ?? { organizationId, seed: HKDF_SALT };
  const key = await derivedKey(dek, own, "fingerprint");
  const digest = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(text));
  return toHex(new Uint8Array(digest));
}

/**
 * A database outlived the wipe. The key to it is gone, so nothing in it can be read, and
 * `syncStorageKey` deletes it once no other tab holds it up. Until then nothing is stored.
 */
export class LocalStorageWipeError extends Error {
  constructor(cause: unknown) {
    super("A stored database could not be deleted yet", { cause });
    this.name = "LocalStorageWipeError";
  }
}

/** Wipes this browser's encrypted stores and starts over with a fresh key; the seed stays. */
export function clearLocalEncryptedStorage(): Promise<void> {
  return withKeyLock(async () => {
    const startedAt = teardowns;
    await clearAllEncryptedStorage();
    if (held) await replaceKey(held, startedAt);
  });
}

/** Replaces the seed through `rotateSeed`, which resolves with the new one, and wipes this browser. */
export function rotateStorageKey(
  userId: string,
  rotateSeed: () => Promise<Uint8Array>,
): Promise<void> {
  return withKeyLock(async () => {
    const startedAt = teardowns;
    const seed = await rotateSeed();
    if (!isStorageEncryptionSupported() || teardowns !== startedAt) return;
    openChannel();
    const organizations = held?.userId === userId ? held.organizations : [];
    held = { seed, userId, organizations };
    await clearAllEncryptedStorage();
    await replaceKey({ seed, userId, organizations }, startedAt);
  });
}

/**
 * Keeps this browser's stores through `changeSeed`, a request that replaces the seed to shut other
 * devices out and resolves with the new one. The key is brought in line first, so a clear this
 * browser has not heard of still wipes it.
 */
export function keepStorageKey(
  userId: string,
  fetchSeeds: () => Promise<StorageSeeds>,
  changeSeed: () => Promise<Uint8Array>,
  isCurrent: () => boolean,
): Promise<void> {
  if (!isStorageEncryptionSupported()) return changeSeed().then(() => undefined);
  return withKeyLock(async () => {
    const before = await bringInLine(userId, fetchSeeds, isCurrent).catch((error) => {
      // Nothing readable is left to keep then, and shutting the others out must go on.
      if (error instanceof LocalStorageWipeError) return null;
      throw error;
    });
    const startedAt = teardowns;
    let seed: Uint8Array;
    try {
      seed = await changeSeed();
      // An older server replaces the seed too, but its answer does not say so.
      if (seed.length === 0) seed = (await fetchSeeds()).current;
    } catch (error) {
      // The answer can get lost after the server did it. Then the server names the replaced seed.
      const now = await bringInLine(userId, fetchSeeds, isCurrent).catch(() => null);
      if (before && now && sameBytes(now.replaced, before.current)) return;
      throw error;
    }
    if (held?.userId !== userId || seed.length === 0) return;
    const next = { ...held, seed };
    if (!activeDEK) held = next;
    else if (await storeKey(activeDEK, next, startedAt)) announceKey(false);
  });
}

async function closeAndDelete(name: string): Promise<void> {
  await databaseClosers.get(name)?.();
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(name);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
}

async function deleteDatabase(name: string): Promise<void> {
  let deletion = deletions.get(name);
  if (!deletion) {
    deletion = closeAndDelete(name).finally(() => deletions.delete(name));
    deletions.set(name, deletion);
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stuck = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Another tab holds ${name}`)), DELETE_LIMIT_MS);
  });
  await Promise.race([deletion, stuck]).finally(() => clearTimeout(timer));
}

/** The key goes first, so what a stuck tab keeps from being deleted is unreadable all the same. */
async function clearAllEncryptedStorage(): Promise<void> {
  activeDEK = null;
  localStorage.removeItem(WRAPPED_DEK_KEY);
  localStorage.removeItem(ORGANIZATION_TAGS_KEY);
  encryptionChannel?.postMessage({ type: "WIPING" } satisfies EncryptionMessage);
  const results = await Promise.allSettled(ENCRYPTED_DB_NAMES.map(deleteDatabase));
  const refused = results.find((result) => result.status === "rejected");
  if (refused) throw new LocalStorageWipeError(refused.reason);
}

/**
 * `close` runs before a wipe deletes the database, so this tab's own connection never blocks it.
 * `purge` runs when an admin replaced the seed of one organization.
 */
export function registerEncryptedDatabase(
  dbName: string,
  close: () => Promise<void>,
  purge?: OrganizationPurge,
): void {
  databaseClosers.set(dbName, close);
  if (purge) organizationPurges.set(dbName, purge);
  if (!ENCRYPTED_DB_NAMES.includes(dbName)) ENCRYPTED_DB_NAMES.push(dbName);
}
