type Listener = () => void;
let authGeneration = 0;
export function getAuthGeneration(): number {
  return authGeneration;
}

const sessionExpiredListeners = new Set<Listener>();
const organizationLostListeners = new Set<Listener>();
const authBoundaryListeners = new Set<(organizationId: string | null) => void>();
const signOutHandlers = new Set<(userId: string) => Promise<void>>();
const deviceWriteSettlers = new Set<() => Promise<void>>();
const organizationDropHandlers = new Set<
  (userId: string, organizationId: string) => Promise<void>
>();
const unsyncedEditChecks = new Set<(userId: string) => Promise<readonly string[]>>();

export function onUserSignOut(handler: (userId: string) => Promise<void>): () => void {
  signOutHandlers.add(handler);
  return () => {
    signOutHandlers.delete(handler);
  };
}

/** A store that fails to clear is reported, not thrown: signing out must not stop half way. */
export async function clearUserSessionData(userId: string): Promise<void> {
  const results = await Promise.allSettled([...signOutHandlers].map((handler) => handler(userId)));
  for (const result of results)
    if (result.status === "rejected")
      console.warn("[auth] device data could not be cleared", result.reason);
}

/** Registers work that must reach the device before the keys to it are forgotten. */
export function onSettleDeviceWrites(settle: () => Promise<void>): () => void {
  deviceWriteSettlers.add(settle);
  return () => {
    deviceWriteSettlers.delete(settle);
  };
}

export async function settleDeviceWrites(): Promise<void> {
  await Promise.allSettled([...deviceWriteSettlers].map((settle) => settle()));
}

/** Registers a cleanup for an organization whose loss a cold start noticed. */
export function onOrganizationDataDropped(
  handler: (userId: string, organizationId: string) => Promise<void>,
): () => void {
  organizationDropHandlers.add(handler);
  return () => {
    organizationDropHandlers.delete(handler);
  };
}

export async function dropOrganizationData(userId: string, organizationId: string): Promise<void> {
  await Promise.allSettled(
    [...organizationDropHandlers].map((handler) => handler(userId, organizationId)),
  );
}

/** Registers a check that names the organizations whose edits sign-out would delete before the
 * server saved them. */
export function onUnsyncedEditsCheck(
  check: (userId: string) => Promise<readonly string[]>,
): () => void {
  unsyncedEditChecks.add(check);
  return () => {
    unsyncedEditChecks.delete(check);
  };
}

/** Organizations holding edits only this device has, each once. A failed check rejects, so
 * sign-out asks instead of deleting silently. */
export async function listUnsyncedOrganizations(userId: string): Promise<string[]> {
  const results = await Promise.all([...unsyncedEditChecks].map((check) => check(userId)));
  return [...new Set(results.flat())];
}

/** A text that only its person can save: a note that was never created, a description of a series. */
export type KeptText = { organizationId: string; kind: "note" | "description" };

/** What sign-out would delete before the server has it. */
export type UnsyncedEdits = {
  /** Organizations whose edits save by themselves once they are open. */
  organizationIds: readonly string[];
  keptTexts: readonly KeptText[];
};

const keptTextChecks = new Set<(userId: string) => Promise<readonly KeptText[]>>();

/** Registers a check that lists the texts that wait for their person on this device. */
export function onKeptTextsCheck(
  check: (userId: string) => Promise<readonly KeptText[]>,
): () => void {
  keptTextChecks.add(check);
  return () => {
    keptTextChecks.delete(check);
  };
}

/** Null when everything is saved. A check that failed names nothing but still asks. */
export async function findUnsyncedEdits(userId: string): Promise<UnsyncedEdits | null> {
  try {
    const organizationIds = await listUnsyncedOrganizations(userId);
    const kept = await Promise.all([...keptTextChecks].map((check) => check(userId)));
    const keptTexts = kept.flat();
    return organizationIds.length || keptTexts.length ? { organizationIds, keptTexts } : null;
  } catch {
    return { organizationIds: [], keptTexts: [] };
  }
}

// Fired when the refresh token is definitively rejected by the server. The
// auth provider subscribes and drops the app back to the login screen; without
// this signal an expired session would keep browsing dead screens.
export function onSessionExpired(listener: Listener): () => void {
  sessionExpiredListeners.add(listener);
  return () => {
    sessionExpiredListeners.delete(listener);
  };
}

export function emitSessionExpired(): void {
  for (const listener of sessionExpiredListeners) listener();
}

// Fired when a refresh comes back without the organization this device was in. The session
// lives on, so the auth provider drops that org's data and returns to the organization picker
// instead of signing out.
export function onOrganizationLost(listener: Listener): () => void {
  organizationLostListeners.add(listener);
  return () => {
    organizationLostListeners.delete(listener);
  };
}

export function emitOrganizationLost(): void {
  for (const listener of organizationLostListeners) listener();
}

/**
 * Fired once the credentials serve another user or organization: a sign-in, a switch or a lost
 * grant, with the organization they now serve (null for none). Anything bound to the previous
 * organization, such as the realtime socket, drops it and starts over.
 */
export function onAuthBoundary(listener: (organizationId: string | null) => void): () => void {
  authBoundaryListeners.add(listener);
  return () => {
    authBoundaryListeners.delete(listener);
  };
}

export function emitAuthBoundary(organizationId: string | null): void {
  authGeneration++;
  for (const listener of authBoundaryListeners) listener(organizationId);
}
