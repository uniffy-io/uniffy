const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The server refuses a whole id list for one placeholder or synthetic id; only real rows pass. */
export function isUuid(value: string): boolean {
  return UUID_RE.test(value);
}
