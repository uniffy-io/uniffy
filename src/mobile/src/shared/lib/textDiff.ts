export interface TextDelta {
  index: number;
  deleteCount: number;
  insert: string;
}

/** Letters compared at once. Hermes is far slower with a long text letter by letter. */
const PART = 256;

function sameStart(a: string, b: string, limit: number): number {
  let at = 0;
  while (at + PART <= limit && a.slice(at, at + PART) === b.slice(at, at + PART)) at += PART;
  while (at < limit && a.charCodeAt(at) === b.charCodeAt(at)) at++;
  return at;
}

function sameEnd(a: string, b: string, limit: number): number {
  let size = 0;
  while (
    size + PART <= limit &&
    a.slice(a.length - size - PART, a.length - size) ===
      b.slice(b.length - size - PART, b.length - size)
  ) {
    size += PART;
  }
  while (size < limit && a.charCodeAt(a.length - 1 - size) === b.charCodeAt(b.length - 1 - size)) {
    size++;
  }
  return size;
}

/**
 * Minimal common-prefix/suffix delta so a small edit produces a small Yjs
 * update instead of a whole-document delete + insert. Returns null when the
 * strings are equal.
 */
export function diffStrings(prev: string, next: string): TextDelta | null {
  if (prev === next) return null;
  const shorter = Math.min(prev.length, next.length);
  const prefix = sameStart(prev, next, shorter);
  const suffix = sameEnd(prev, next, shorter - prefix);
  return {
    index: prefix,
    deleteCount: prev.length - prefix - suffix,
    insert: next.slice(prefix, next.length - suffix),
  };
}
