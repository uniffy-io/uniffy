import { lineStartOf } from "@shared/lib/lineStart";
import type { Block } from "@shared/markdown/markdownTree";
import { boxPlaces } from "@shared/markdown/parseMarkdown";

const counted = new WeakMap<Block, number>();

/** How many boxes a block holds, in the order of `boxPlaces`. */
export function boxesIn(block: Block): number {
  const known = counted.get(block);
  if (known !== undefined) return known;
  const all = (blocks: readonly Block[]) => blocks.reduce((sum, each) => sum + boxesIn(each), 0);
  let count = 0;
  if (block.type === "quote") count = all(block.children);
  else if (block.type === "footnotes") {
    count = block.notes.reduce((sum, { children }) => sum + all(children), 0);
  } else if (block.type === "list") {
    count = block.items.reduce(
      (sum, { checked, children }) => sum + (checked === null ? 0 : 1) + all(children),
      0,
    );
  }
  counted.set(block, count);
  return count;
}

/** A box as a reader sees it: the text it was drawn from and its number among all boxes there. */
export type DrawnBox = { source: string; index: number; checked: boolean };

/** One letter to change. */
export type Tick = { index: number; insert: "x" | " " };

const lineAt = (source: string, index: number) => {
  const start = lineStartOf(source, index);
  const end = source.indexOf("\n", index);
  // The box itself can have been ticked by somebody else.
  return `${source.slice(start, index)} ${source.slice(index + 1, end === -1 ? undefined : end)}`;
};

/**
 * The letter that ticks a box in a text that others may have changed since it was drawn. Null when
 * the box is gone, when it is not certain which one it is, and when it already is as wanted.
 */
export function tickIn(drawn: DrawnBox, source: string): Tick | null {
  const places = boxPlaces(source);
  let place: number | undefined = places[drawn.index];
  if (source !== drawn.source) {
    const before = boxPlaces(drawn.source);
    const lines = places.map((index) => lineAt(source, index));
    const linesBefore = before.map((index) => lineAt(drawn.source, index));
    const own = linesBefore[drawn.index];
    const only = (all: readonly string[]) => all.filter((line) => line === own).length === 1;
    // As many boxes as before, and no other one changed: it is the same one with other words.
    const isSameList =
      lines.length === linesBefore.length &&
      lines.every((line, i) => i === drawn.index || line === linesBefore[i]);
    if (only(lines) && only(linesBefore)) place = places[lines.indexOf(own)];
    else if (!isSameList) return null;
  }
  if (place === undefined) return null;
  const isChecked = /x/i.test(source[place]);
  return isChecked === !drawn.checked ? null : { index: place, insert: drawn.checked ? " " : "x" };
}
