import { diffArrays, diffChars } from "diff";

export interface TextDelta {
  index: number;
  deleteCount: number;
  insert: string;
}

// A comparison costs the square of the edits it finds. Past its own bound or the one of all lines
// together, a stretch gets one edit over all of it.
const MAX_EDIT_LENGTH = 512;
const MAX_TOTAL_COST = 2 * MAX_EDIT_LENGTH ** 2;

function splitsPair(text: string, index: number): boolean {
  return /^[\uD800-\uDBFF][\uDC00-\uDFFF]$/.test(text.slice(Math.max(index - 1, 0), index + 1));
}

/**
 * Minimal common-prefix/suffix delta so a small edit produces a small Yjs
 * update instead of a whole-document delete + insert. Returns null when the
 * strings are equal.
 */
export function diffStrings(prev: string, next: string): TextDelta | null {
  if (prev === next) return null;
  let prefix = 0;
  const minLen = Math.min(prev.length, next.length);
  while (prefix < minLen && prev.charCodeAt(prefix) === next.charCodeAt(prefix)) prefix++;
  // Yjs turns each half of a split surrogate pair into a replacement character.
  if (splitsPair(prev, prefix) || splitsPair(next, prefix)) prefix--;
  let suffix = 0;
  while (
    suffix < prev.length - prefix &&
    suffix < next.length - prefix &&
    prev.charCodeAt(prev.length - 1 - suffix) === next.charCodeAt(next.length - 1 - suffix)
  ) {
    suffix++;
  }
  if (splitsPair(prev, prev.length - suffix) || splitsPair(next, next.length - suffix)) suffix--;
  return {
    index: prefix,
    deleteCount: prev.length - prefix - suffix,
    insert: next.slice(prefix, next.length - suffix),
  };
}

const splitLines = (text: string): string[] => text.match(/[^\n]*\n|[^\n]+/g) ?? [];

/** What stays of a line when the same Markdown is written in another form. */
const lineWords = (line: string): string =>
  line.replace(/[^\p{L}\p{N}]+/gu, "") || line.trim().charAt(0);

/** Both texts from start to end, each line beside the one it became. */
function alignLines(prev: string, next: string): [string, string][] {
  const before = splitLines(prev);
  const after = splitLines(next);
  const parts = diffArrays(before.map(lineWords), after.map(lineWords), {
    maxEditLength: MAX_EDIT_LENGTH,
  }) ?? [
    { count: before.length, removed: true, added: false },
    { count: after.length, removed: false, added: true },
  ];
  const pairs: [string, string][] = [];
  const pair = (removed: number, added: number) => {
    const sources = before.splice(0, removed);
    const targets = after.splice(0, added);
    if (removed === added) sources.forEach((line, at) => pairs.push([line, targets[at]]));
    else pairs.push([sources.join(""), targets.join("")]);
  };
  let removed = 0;
  let added = 0;
  for (const part of parts) {
    if (part.removed) removed += part.count;
    else if (part.added) added += part.count;
    else {
      pair(removed, added);
      pair(part.count, part.count);
      removed = added = 0;
    }
  }
  pair(removed, added);
  return pairs;
}

function diffCharacters(prev: string, next: string, maxEditLength: number): TextDelta[] {
  const whole = diffStrings(prev, next);
  if (!whole) return [];
  if (!whole.deleteCount || !whole.insert) return [whole];
  const replaced = prev.slice(whole.index, whole.index + whole.deleteCount);
  const parts = diffChars(replaced, whole.insert, { maxEditLength });
  if (!parts) return [whole];
  const edits: TextDelta[] = [];
  let index = whole.index;
  let edit: TextDelta | null = null;
  for (const { value, added, removed } of parts) {
    if (!added && !removed) {
      edit = null;
      index += value.length;
      continue;
    }
    if (!edit) {
      edit = { index, deleteCount: 0, insert: "" };
      edits.push(edit);
    }
    if (added) edit.insert += value;
    else {
      edit.deleteCount += value.length;
      index += value.length;
    }
  }
  return edits;
}

/**
 * The separate small edits that turn `prev` into `next`, in order, each at its place in `prev`.
 * What others type or point at between two of them stays in place; one edit over the whole stretch
 * would move it.
 */
export function diffEdits(prev: string, next: string): TextDelta[] {
  const whole = diffStrings(prev, next);
  if (!whole) return [];
  if (!whole.deleteCount || !whole.insert) return [whole];
  const edits: TextDelta[] = [];
  let budget = MAX_TOTAL_COST;
  let offset = 0;
  for (const [before, after] of alignLines(prev, next)) {
    const maxEditLength = Math.min(Math.floor(Math.sqrt(budget)), MAX_EDIT_LENGTH);
    let length = 0;
    for (const edit of diffCharacters(before, after, maxEditLength)) {
      length += edit.deleteCount + edit.insert.length;
      edits.push({ ...edit, index: offset + edit.index });
    }
    budget -= Math.min(length, maxEditLength) ** 2;
    offset += before.length;
  }
  return edits;
}
