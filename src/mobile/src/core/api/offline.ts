import { ConnectError } from "@connectrpc/connect";
import { onlineManager, type Mutation } from "@tanstack/react-query";

// A phone that moves from Wi-Fi to mobile data has no network for a moment.
export const OFFLINE_AFTER_MS = 1_500;

let offline = false;
let waiting: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

function setOffline(next: boolean): void {
  if (offline === next) return;
  offline = next;
  for (const listener of listeners) listener();
}

/** Called once at app start. */
export function watchOffline(): void {
  onlineManager.subscribe((online) => {
    clearTimeout(waiting);
    if (online) setOffline(false);
    else waiting = setTimeout(() => setOffline(true), OFFLINE_AFTER_MS);
  });
}

/** Whether the phone has been without a network long enough to tell the person. */
export function isOffline(): boolean {
  return offline;
}

export function subscribeOffline(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const OFFLINE_MESSAGE = "You are offline. Try again when you are connected.";

export class OfflineError extends Error {
  constructor() {
    super(OFFLINE_MESSAGE);
  }
}

/** Whether a request failed for want of a network. */
export function failedOffline(error: unknown): boolean {
  return (
    error instanceof OfflineError || (error instanceof ConnectError && !onlineManager.isOnline())
  );
}

/**
 * The `networkMode` of every mutation that names none: it fails at once without a network, since a
 * person waits for it. "online" is for small things that settle by themselves once the network is
 * back, and "always" for work this phone does alone.
 */
export const FAILS_OFFLINE = "offlineFirst";

/** Runs before every mutation. */
export function refuseOffline(
  _variables: unknown,
  { options }: Mutation<unknown, unknown, unknown, unknown>,
): void {
  if (options.networkMode === FAILS_OFFLINE && !onlineManager.isOnline()) throw new OfflineError();
}
