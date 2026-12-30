/** Per-user record of the organizations this browser last saw the user in. Ids and times only. */

const STORAGE_KEY_PREFIX = "uniffy:known-orgs";

function readKnown(key: string): [string, number][] {
  const parsed: unknown = JSON.parse(localStorage.getItem(key) ?? "{}");
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return [];
  return Object.entries(parsed).filter(
    (entry): entry is [string, number] => typeof entry[1] === "number",
  );
}

const recordKey = (userId: string) => `${STORAGE_KEY_PREFIX}:${userId}`;

/**
 * Records the list the server answered to a request sent at `askedAt` and returns the
 * organizations that dropped off it since. The user was removed from those while this browser was
 * closed or in another organization, so no tab heard of it. Each stays on record until
 * `forgetOrganization`, so a cleanup that was cut short runs again.
 */
export function findLeftOrganizations(
  userId: string,
  listed: readonly string[],
  askedAt: number,
): string[] {
  try {
    const missing = readKnown(recordKey(userId)).filter(([id]) => !listed.includes(id));
    const now = Date.now();
    localStorage.setItem(
      recordKey(userId),
      JSON.stringify(Object.fromEntries([...missing, ...listed.map((id) => [id, now])])),
    );
    // One another tab saw after this request was sent is newer than its answer.
    return missing.filter(([, seenAt]) => seenAt < askedAt).map(([id]) => id);
  } catch {
    // Without storage nothing of an organization rests here either.
    return [];
  }
}

/** Nothing of the organization rests here any more. */
export function forgetOrganization(userId: string, organizationId: string): void {
  try {
    const known = readKnown(recordKey(userId)).filter(([id]) => id !== organizationId);
    localStorage.setItem(recordKey(userId), JSON.stringify(Object.fromEntries(known)));
  } catch {
    // The next list finds the organization again and there is nothing left to delete.
  }
}
