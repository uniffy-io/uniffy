import { useState } from "react";

export type Kept<T> = { key: number; value: T };

/** Whether two parts of a tree say the same. */
export function sameTree(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) return false;
  if (Array.isArray(a)) {
    return (
      Array.isArray(b) && a.length === b.length && a.every((value, i) => sameTree(value, b[i]))
    );
  }
  const keys = Object.keys(a) as (keyof typeof a)[];
  return keys.length === Object.keys(b).length && keys.every((key) => sameTree(a[key], b[key]));
}

const typeOf = (value: unknown) => (value as { type?: string }).type;

/**
 * Gives every part of a new text the key and, where nothing changed, the object it had before. A
 * part that changed keeps its key, so what the reader did to it stays, such as a scrolled table.
 */
export function keep<T>(previous: readonly Kept<T>[], next: readonly T[]): Kept<T>[] {
  const shorter = Math.min(previous.length, next.length);
  let head = 0;
  while (head < shorter && sameTree(previous[head].value, next[head])) head++;
  let tail = 0;
  while (
    tail < shorter - head &&
    sameTree(previous[previous.length - 1 - tail].value, next[next.length - 1 - tail])
  ) {
    tail++;
  }
  const before = previous.slice(head, previous.length - tail);
  const after = next.slice(head, next.length - tail);

  let from = 0;
  const unchanged = after.map((value) => {
    const at = before.findIndex((old, i) => i >= from && sameTree(old.value, value));
    if (at >= 0) from = at + 1;
    return at;
  });

  let newest = previous.reduce((highest, { key }) => Math.max(highest, key), 0);
  from = 0;
  const middle = after.map((value, i) => {
    if (unchanged[i] >= 0) {
      from = unchanged[i] + 1;
      return before[unchanged[i]];
    }
    const end = unchanged.slice(i).find((at) => at >= 0) ?? before.length;
    const at = before.findIndex(
      (old, j) => j >= from && j < end && typeOf(old.value) === typeOf(value),
    );
    if (at < 0) return { key: ++newest, value };
    from = at + 1;
    return { key: before[at].key, value };
  });

  return [
    ...previous.slice(0, head),
    ...middle,
    ...(tail > 0 ? previous.slice(previous.length - tail) : []),
  ];
}

/** `keep` over the life of a component. The values need a stable identity while they are equal. */
export function useKept<T>(values: readonly T[]): Kept<T>[] {
  const [state, setState] = useState(() => ({ values, kept: keep<T>([], values) }));
  if (state.values === values) return state.kept;
  const kept = keep(state.kept, values);
  setState({ values, kept });
  return kept;
}
