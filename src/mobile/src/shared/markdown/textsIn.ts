import type { Block } from "@shared/markdown/markdownTree";

const counted = new WeakMap<Block, number>();

const sum = (counts: readonly number[]) => counts.reduce((all, count) => all + count, 0);

/** How many paragraphs, headings, items and cells a block draws. This is most of what it costs. */
export function textsIn(block: Block): number {
  let count = counted.get(block);
  if (count === undefined) {
    count = Math.max(1, countIn(block));
    counted.set(block, count);
  }
  return count;
}

function countIn(block: Block): number {
  switch (block.type) {
    case "quote":
      return textsInAll(block.children);
    case "list":
      return sum(block.items.map(textsInHolder));
    case "footnotes":
      return sum(block.notes.map(textsInHolder));
    case "table":
      return sum(block.rows.map((row) => row.length));
    default:
      return 1;
  }
}

export const textsInAll = (blocks: readonly Block[]): number => sum(blocks.map(textsIn));

/** The same for a list item or a footnote. */
export const textsInHolder = ({ children }: { children: readonly Block[] }): number =>
  Math.max(1, textsInAll(children));

/**
 * The limit of each part that is drawn while all of them together may draw `limit` texts. A part
 * that is drawn to its end has none, so it stays the same while the limit grows.
 */
export function shareLimit(counts: readonly number[], limit: number): number[] {
  const shares: number[] = [];
  let left = limit;
  for (const count of counts) {
    if (left <= 0) break;
    shares.push(count <= left ? Infinity : left);
    left -= count;
  }
  return shares;
}
