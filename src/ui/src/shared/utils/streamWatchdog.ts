/** Ends a server stream that went silent. A connection can die without an error, and its reader would wait forever. */

// The server sends a heartbeat every 30 seconds. Two and a half of them are missing by then.
const SILENCE_LIMIT_MS = 75_000;
const CHECK_INTERVAL_MS = 15_000;
// Once somebody looks at the page again, one missed heartbeat is enough for a new connection.
const MISSED_HEARTBEAT_MS = 35_000;

export interface StreamWatchdog {
  /** Call on every event, heartbeats included. */
  heard: () => void;
  missedHeartbeat: () => boolean;
  stop: () => void;
}

/** Watches one attempt to follow a stream and aborts it after too long a silence. */
export function watchStream(attempt: AbortController): StreamWatchdog {
  let lastEventAt = Date.now();
  const silentFor = (ms: number) => Date.now() - lastEventAt > ms;
  const timer = setInterval(() => {
    if (silentFor(SILENCE_LIMIT_MS)) attempt.abort();
  }, CHECK_INTERVAL_MS);
  return {
    heard: () => {
      lastEventAt = Date.now();
    },
    missedHeartbeat: () => silentFor(MISSED_HEARTBEAT_MS),
    stop: () => clearInterval(timer),
  };
}
