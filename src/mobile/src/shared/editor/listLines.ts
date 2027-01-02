/** The mark of a list item: a dash or a number, and the box behind it. */
export type ItemMark = {
  /** "-" or "3." */
  sign: string;
  /** Null for a bullet. */
  number: number | null;
  gap: string;
  /** "[ ] " with the space behind it. */
  box: string;
};

export type Line = {
  from: number;
  to: number;
  /** The quote marks in front, as written. */
  quote: string;
  indent: string;
  item: ItemMark | null;
  /** Where its words begin. */
  words: number;
  kind: "words" | "blank" | "code";
  /** The closing mark of a block of code. */
  endsCode: boolean;
  /** How many items are around the one it belongs to. -1 outside of a list. */
  depth: number;
  /** Lines of one list share a number. 0 outside of a list. */
  list: number;
};

/** What can stand before the words of a line in a list or a quote. */
export const ONLY_MARKS = /^(?:[ \t]|>|[-*+][ \t]|\d{1,9}[.)][ \t]|\[[ xX]\][ \t])*$/;

const QUOTE = /^(?: {0,3}>[ \t]?)*/;
const ITEM = /^((?:[-*+]|\d{1,9}[.)]))(?:([ \t]+)(\[[ \txX]\](?:[ \t]+|$))?|$)/;
const RULE = /^([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const FENCE = /^(?:`{3,}(?!.*`)|~{3,})/;
const HEADING = /^#{1,6}(?:[ \t]|$)/;
// A mark with more room than this has indented code behind it.
const LARGEST_GAP = 4;

/** What a further line of the same list item or quote begins with. */
export function continued(marks: string): string {
  return marks.replace(/\[[ xX]\][ \t]$/, "").replace(/[^\s>]/g, " ");
}

export function widthOf(space: string): number {
  let width = 0;
  for (const letter of space) width += letter === "\t" ? 4 - (width % 4) : 1;
  return width;
}

/** The column where the words of an item begin, and all that belongs to it. */
export function contentColumn(column: number, { sign, gap }: Omit<ItemMark, "box">): number {
  return column + sign.length + (gap.length > 0 && gap.length <= LARGEST_GAP ? gap.length : 1);
}

function markLength({ sign, gap, box }: ItemMark): number {
  return sign.length + gap.length + box.length;
}

/** Whether the words of a line are the signs of a line across the page. */
export const isRule = (words: string): boolean => RULE.test(words);

function readItem(words: string): ItemMark | null {
  const match = isRule(words) ? null : ITEM.exec(words);
  if (!match) return null;
  const [, sign, gap = "", box = ""] = match;
  return { sign, number: sign.length > 1 ? Number(sign.slice(0, -1)) : null, gap, box };
}

function findLines(text: string): Line[] {
  const lines: Line[] = [];
  let open: number[] = [];
  let quotes = 0;
  let fence = "";
  let afterBlank = false;
  let list = 0;
  let lists = 0;
  let from = 0;
  for (const source of text.split("\n")) {
    const quote = QUOTE.exec(source)?.[0] ?? "";
    const level = quote.split(">").length - 1;
    if (level !== quotes) {
      quotes = level;
      open = [];
      list = 0;
      fence = "";
    }
    const inner = source.slice(quote.length);
    const words = inner.trimStart();
    const indent = inner.slice(0, inner.length - words.length);
    const column = widthOf(indent);
    let kind: Line["kind"] = "words";
    let endsCode = false;
    let item: ItemMark | null = null;
    if (fence) {
      kind = "code";
      endsCode = words.startsWith(fence) && !words.replaceAll(fence[0], "").trim();
      if (endsCode) fence = "";
    } else if (!words) {
      kind = "blank";
      afterBlank = true;
    } else {
      fence = FENCE.exec(words)?.[0] ?? "";
      if (fence) kind = "code";
      else item = readItem(words);
      const isOwnBlock = item || fence || HEADING.test(words) || isRule(words);
      // Words right below an item go on with it, wherever they stand.
      if (isOwnBlock || afterBlank) {
        while (open.length > 0 && column < open[open.length - 1]) open.pop();
      }
      if (item && column >= (open.at(-1) ?? 0) + LARGEST_GAP) item = null;
      if (item) {
        if (list === 0) {
          lists += 1;
          list = lists;
        }
        open.push(contentColumn(column, item));
        fence = FENCE.exec(words.slice(markLength(item)))?.[0] ?? "";
        if (fence) kind = "code";
      } else if (open.length === 0) list = 0;
      afterBlank = false;
    }
    lines.push({
      from,
      to: from + source.length,
      quote,
      indent,
      item,
      words: from + quote.length + indent.length + (item ? markLength(item) : 0),
      kind,
      endsCode,
      depth: open.length - 1,
      list,
    });
    from += source.length + 1;
  }
  return lines;
}

// One key asks many times for the lines of the text before it and of the one after it.
const MOST_KEPT = 4;
let kept: { text: string; lines: readonly Line[] }[] = [];

/** All lines of a text, each with its place in a quote, a list or code. */
export function readLines(text: string): readonly Line[] {
  const known = kept.find((entry) => entry.text === text);
  if (known) return known.lines;
  const lines = findLines(text);
  kept = [{ text, lines }, ...kept.slice(0, MOST_KEPT - 1)];
  return lines;
}

export function lineAt(lines: readonly Line[], index: number): number {
  let low = 0;
  let high = lines.length - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (index <= lines[middle].to) high = middle;
    else low = middle + 1;
  }
  return low;
}

/** The signs in front of the words of a heading. Empty for any other line. */
export function headingMark(text: string, { item, kind, words, to }: Line): string {
  return item || kind !== "words" ? "" : (/^#{1,6}[ \t]+/.exec(text.slice(words, to))?.[0] ?? "");
}
