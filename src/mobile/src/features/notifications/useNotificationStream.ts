import { useEffect } from "react";
import { AppState } from "react-native";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { followGoneItems } from "@features/notifications/itemLists";
import { followNotificationEvents } from "@features/notifications/notificationEvents";
import { notificationStreamApi } from "@features/notifications/notificationStreamApi";
import { useAuth } from "@core/providers/AuthContext";
import { addOnlineListener } from "@core/api/connectivity";

const RECONNECT_BASE_MS = 2000;
const RECONNECT_MAX_MS = 30000;
// The server heartbeats periodically; prolonged silence means a half-open
// socket (LTE, iOS suspending sockets in background) the platform never errors.
const STREAM_IDLE_LIMIT_MS = 75000;
const WATCHDOG_TICK_MS = 15000;
// On a foreground/online kick, one missed heartbeat plus slack is enough to
// abandon the current socket rather than wait out the watchdog.
const KICK_STALE_MS = 35000;

let refCount = 0;
let controller: AbortController | null = null;
let attemptController: AbortController | null = null;
let lastEventAtMs = 0;
let currentOrgId: string | null = null;
let lifecycleUnsubs: (() => void)[] = [];
let sleepWakers: (() => void)[] = [];

/**
 * Subscribes the app to the server notification stream so presence and the
 * notification bell reflect changes in real time instead of on the poll
 * cadence. A single module-level connection is shared across every mounted
 * subscriber; if the platform fetch cannot consume the server stream the loop
 * retries with backoff and the polling queries keep working underneath.
 */
export function useNotificationStream() {
  const { organizationId } = useAuth();
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!organizationId) return;
    refCount++;
    if (!controller || currentOrgId !== organizationId) {
      start(organizationId, queryClient);
    }
    return () => {
      refCount--;
      if (refCount <= 0) {
        refCount = 0;
        stop();
      }
    };
  }, [organizationId, queryClient]);

  useEffect(
    () => (organizationId ? followGoneItems(queryClient, organizationId) : undefined),
    [organizationId, queryClient],
  );
}

function start(orgId: string, queryClient: QueryClient) {
  controller?.abort();
  const ctl = new AbortController();
  controller = ctl;
  currentOrgId = orgId;
  for (const unsub of lifecycleUnsubs) unsub();
  const appStateSub = AppState.addEventListener("change", (state) => {
    if (state === "active") kick();
  });
  const removeOnline = addOnlineListener((online) => {
    if (online) kick();
  });
  lifecycleUnsubs = [() => appStateSub.remove(), removeOnline];
  void runLoop(orgId, queryClient, ctl);
}

function stop() {
  controller?.abort();
  controller = null;
  currentOrgId = null;
  for (const unsub of lifecycleUnsubs) unsub();
  lifecycleUnsubs = [];
}

// Foreground or connectivity regained: skip any backoff sleep, and drop the
// current socket when it has already missed a heartbeat (likely dead after
// background suspension or a network switch).
function kick() {
  if (attemptController && Date.now() - lastEventAtMs > KICK_STALE_MS) {
    attemptController.abort();
  }
  const wakers = sleepWakers;
  sleepWakers = [];
  for (const wake of wakers) wake();
}

async function runLoop(orgId: string, queryClient: QueryClient, ctl: AbortController) {
  let backoffMs = RECONNECT_BASE_MS;
  const events = followNotificationEvents(orgId, queryClient);
  while (!ctl.signal.aborted) {
    const attempt = new AbortController();
    attemptController = attempt;
    const onOuterAbort = () => attempt.abort();
    ctl.signal.addEventListener("abort", onOuterAbort, { once: true });
    lastEventAtMs = Date.now();
    const watchdog = setInterval(() => {
      if (Date.now() - lastEventAtMs > STREAM_IDLE_LIMIT_MS) attempt.abort();
    }, WATCHDOG_TICK_MS);
    try {
      const stream = notificationStreamApi.streamNotifications(
        { organizationId: orgId },
        { signal: attempt.signal },
      );
      for await (const event of stream) {
        if (attempt.signal.aborted) break;
        lastEventAtMs = Date.now();
        backoffMs = RECONNECT_BASE_MS;
        events.apply(event);
      }
    } catch {
      // Network drop, watchdog abort, or a platform fetch that cannot consume
      // server streams; the polling queries stay the fallback.
    } finally {
      clearInterval(watchdog);
      ctl.signal.removeEventListener("abort", onOuterAbort);
      if (attemptController === attempt) attemptController = null;
    }
    if (ctl.signal.aborted) break;
    events.disconnected();
    await sleep(jitter(backoffMs), ctl.signal);
    backoffMs = Math.min(backoffMs * 2, RECONNECT_MAX_MS);
  }
}

// Desynchronizes reconnects across clients so a server restart is not hammered
// by every device on the same beat.
function jitter(ms: number): number {
  return Math.round(ms * (0.75 + Math.random() * 0.5));
}

function sleep(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(t);
      sleepWakers = sleepWakers.filter((w) => w !== finish);
      resolve();
    };
    const t = setTimeout(finish, ms);
    sleepWakers.push(finish);
    signal.addEventListener("abort", finish, { once: true });
  });
}
