// The spread keeps many phones from asking at the same moment.
const DELAY_MS = 300;
const SPREAD_MS = 300;

/** What waits for its read or is being read, and whether an event came after the read began. */
const reads = new Map<string, { again: boolean }>();

/**
 * Reads a moment later, once for all events of a burst. Never twice at a time under one key, so a
 * slow network still gets its answer while events go on.
 */
export function readSoon(key: string, read: () => Promise<unknown>, spreadMs = SPREAD_MS): void {
  const waiting = reads.get(key);
  if (waiting) {
    waiting.again = true;
    return;
  }
  const current = { again: false };
  reads.set(key, current);
  setTimeout(
    () => {
      current.again = false;
      const done = () => {
        reads.delete(key);
        if (current.again) readSoon(key, read, spreadMs);
      };
      read().then(done, done);
    },
    DELAY_MS + Math.random() * spreadMs,
  );
}
