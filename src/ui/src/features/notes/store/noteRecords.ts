const KEY_PREFIX = "note:";

/** Key of a note in records indexed by URL ids; the prefix keeps every key off Object.prototype members. */
export function noteRecordKey(noteId: string): string {
  return `note:${noteId}`;
}

export function noteIdOfRecordKey(key: string): string {
  return key.slice(KEY_PREFIX.length);
}
