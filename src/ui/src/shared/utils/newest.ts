/**
 * The `count` values with the highest `at`, highest first, in one pass and without sorting the
 * whole collection: a list that keeps only a few rows stays cheap however large the store grows.
 */
export function newest<T>(values: Iterable<T>, at: (value: T) => number, count: number): T[] {
  if (count <= 0) return [];
  const kept: { at: number; value: T }[] = [];
  for (const value of values) {
    const time = at(value);
    if (kept.length === count && time <= kept[kept.length - 1].at) continue;
    let index = kept.length;
    while (index > 0 && kept[index - 1].at < time) index -= 1;
    kept.splice(index, 0, { at: time, value });
    if (kept.length > count) kept.pop();
  }
  return kept.map((entry) => entry.value);
}
