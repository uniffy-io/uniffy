import AsyncStorage from "@react-native-async-storage/async-storage";

const STORAGE_KEY = "uniffy:sign-in-notice";

type StoredNotice = { message: string; until: string };

/** The stored notice, unless it is malformed or its moment has passed. */
export function parseStoredNotice(raw: string | null, now: Date): string | null {
  if (!raw) return null;
  try {
    const stored = JSON.parse(raw) as Partial<StoredNotice>;
    if (typeof stored.message !== "string" || typeof stored.until !== "string") return null;
    const until = new Date(stored.until);
    if (Number.isNaN(until.getTime()) || until <= now) return null;
    return stored.message;
  } catch {
    return null;
  }
}

/**
 * A notice set as the session ends must survive the app being closed before the person sees it,
 * as the web app keeps it for a reload.
 */
export async function storeSignInNotice(message: string, until: Date): Promise<void> {
  const stored: StoredNotice = { message, until: until.toISOString() };
  try {
    await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(stored));
  } catch {
    // Storage can fail; the notice then lives in memory only, as before.
  }
}

export async function readSignInNotice(now: Date = new Date()): Promise<string | null> {
  try {
    return parseStoredNotice(await AsyncStorage.getItem(STORAGE_KEY), now);
  } catch {
    return null;
  }
}

export async function clearSignInNotice(): Promise<void> {
  try {
    await AsyncStorage.removeItem(STORAGE_KEY);
  } catch {
    // Nothing to clear when storage is unavailable.
  }
}
