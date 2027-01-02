import { diffStrings } from "@shared/lib/textDiff";
import { typedDiff, type Delta } from "@shared/lib/textDelta";

/**
 * Where a place of one text is in another one. Between letters that only one of them has, it is
 * the last place that both have. An insert right at the place goes before it, unless `staysBefore`.
 */
export function carryIndex(from: string, to: string, index: number, staysBefore = false): number {
  const change = diffStrings(from, to);
  if (!change) return index;
  const { index: start, deleteCount, insert } = change;
  const isInside = index > start && index < start + deleteCount;
  const delta: Delta = isInside
    ? typedDiff(from, to)
    : [{ retain: start }, { delete: deleteCount }, { insert }];
  let at = 0;
  let moved = 0;
  let deleted = 0;
  let inserted = 0;
  const isBehindChange = () =>
    deleted > 0 ? index >= at + deleted : index > at || (index === at && !staysBefore);
  for (const op of delta) {
    if ("insert" in op) inserted += op.insert.length;
    else if ("delete" in op) deleted += op.delete;
    else {
      if (!isBehindChange()) return moved;
      at += deleted;
      moved += inserted;
      deleted = 0;
      inserted = 0;
      if (index < at + op.retain) return moved + index - at;
      at += op.retain;
      moved += op.retain;
    }
  }
  return isBehindChange() ? moved + inserted + index - at - deleted : moved;
}
