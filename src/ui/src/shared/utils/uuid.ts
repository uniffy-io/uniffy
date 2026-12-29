const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Placeholder and synthetic ids (seed categories, expanded occurrences) fail this; only real rows pass. */
export function isUuid(value: string): boolean {
  return UUID_RE.test(value);
}

const UUID_GROUPS_RE = /^([0-9a-f]{8})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{12})$/i;

/** Reads an id from a URL segment, in the lowercase form the server uses and the store is keyed by. */
export function parseUuid(segment: string | undefined): string | undefined {
  const groups = UUID_GROUPS_RE.exec(segment ?? "");
  if (!groups) return undefined;
  const [, timeLow, timeMid, timeHigh, clock, node] = groups;
  return `${timeLow}-${timeMid}-${timeHigh}-${clock}-${node}`.toLowerCase();
}

/** `crypto.randomUUID()` is secure-context-only; this falls back to `getRandomValues` so plain-HTTP dev origins (raw IPs, `host.docker.internal`) keep working. */
export function randomUUID(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }

  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;

  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0"));
  return `${hex.slice(0, 4).join("")}-${hex.slice(4, 6).join("")}-${hex.slice(6, 8).join("")}-${hex.slice(8, 10).join("")}-${hex.slice(10, 16).join("")}`;
}
