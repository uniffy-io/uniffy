import * as SecureStore from "expo-secure-store";

/**
 * Drafts kept as SecureStore chunks, until `importChunkedDrafts` moves them into the database.
 * Whatever deletes or replaces a key must delete them too.
 */

const options = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };

export interface ChunkedRecord {
  generation: string;
  id: string;
  chunks: number;
}

const indexEntry = (userId: string) => `realtime.index.${userId}`;

/** Document keys that may still have chunks. */
export async function chunkedDraftKeys(userId: string): Promise<string[]> {
  return JSON.parse((await SecureStore.getItemAsync(indexEntry(userId), options)) ?? "[]");
}

export async function deleteChunkedIndex(userId: string): Promise<void> {
  await SecureStore.deleteItemAsync(indexEntry(userId), options);
}

export async function readChunkedRecords(key: string): Promise<ChunkedRecord[]> {
  const raw = await SecureStore.getItemAsync(key, options);
  if (raw === null) return [];
  try {
    const records: unknown = JSON.parse(raw);
    if (
      !Array.isArray(records) ||
      !records.every(
        (record) =>
          record &&
          typeof record.id === "string" &&
          typeof record.generation === "string" &&
          Number.isSafeInteger(record.chunks) &&
          record.chunks > 0 &&
          record.chunks < 100000,
      )
    )
      throw new Error("Invalid draft manifest");
    return records as ChunkedRecord[];
  } catch {
    // Nothing can find the chunks without their manifest, and a copy would outlive a sign-out.
    await SecureStore.deleteItemAsync(key, options);
    return [];
  }
}

/** Null when a chunk is missing. */
export async function readChunks(key: string, record: ChunkedRecord): Promise<string | null> {
  let encoded = "";
  for (let index = 0; index < record.chunks; index++) {
    const chunk = await SecureStore.getItemAsync(`${key}.${record.id}.${index}`, options);
    if (chunk === null) return null;
    encoded += chunk;
  }
  return encoded;
}

export async function deleteChunkedManifest(key: string): Promise<void> {
  await SecureStore.deleteItemAsync(key, options);
}

/** Deletes the chunks of `removed` and keeps the rest of the document's `records`. */
export async function removeChunkedRecords(
  key: string,
  records: readonly object[],
  removed: readonly object[],
): Promise<void> {
  const chunked = removed.filter(isChunked);
  if (!chunked.length) return;
  await SecureStore.setItemAsync(
    key,
    JSON.stringify(records.filter((record) => isChunked(record) && !removed.includes(record))),
    options,
  );
  for (const record of chunked)
    for (let index = 0; index < record.chunks; index++)
      await SecureStore.deleteItemAsync(`${key}.${record.id}.${index}`, options);
}

export function isChunked(record: object): record is ChunkedRecord {
  return "chunks" in record;
}

/** Deletes the drafts of one organization, or without one all of the user's. */
export async function clearChunkedDrafts(userId: string, organizationId?: string): Promise<void> {
  const keys = await chunkedDraftKeys(userId);
  const scope = organizationId ? `realtime.${userId}.${organizationId}.` : "";
  const cleared = keys.filter((key) => key.startsWith(scope));
  for (const key of cleared) {
    const records = await readChunkedRecords(key);
    await removeChunkedRecords(key, records, records);
    await deleteChunkedManifest(key);
  }
  // Last, since without the index nothing finds what a run that was cut short left behind.
  if (cleared.length === keys.length) await deleteChunkedIndex(userId);
  else if (cleared.length > 0)
    await SecureStore.setItemAsync(
      indexEntry(userId),
      JSON.stringify(keys.filter((key) => !cleared.includes(key))),
      options,
    );
}
