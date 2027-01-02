import { showClosed } from "@shared/editor/closedBlocks";
import { continued, ONLY_MARKS } from "@shared/editor/listLines";
import { lineStartOf } from "@shared/lib/lineStart";
import { plainText } from "@shared/markdown/markdownTree";
import { parseMarkdown } from "@shared/markdown/parseMarkdown";
import { blockAt, rangeOf } from "@shared/markdown/sourceBlocks";
import {
  insertMention,
  splice,
  withoutNames,
  type ShownEdit,
  type ShownText,
  type TextSelection,
} from "@shared/mentions/shownText";

/** The blocks around a place. Signs of running uploads are no words of the text. */
function around(shown: ShownText, at: number) {
  const signs = shown.pieces.filter((piece) => piece.kind === "upload");
  const bare = signs.reduceRight((next, sign) => splice(next, sign.start, sign.end, ""), shown);
  const text = withoutNames(bare);
  const index = at - signs.filter((sign) => sign.end <= at).length;
  /** The same place with the signs, behind those that stand there. */
  const withSigns = (place: number) =>
    signs.reduce((moved, sign) => (sign.start <= moved ? moved + 1 : moved), place);
  return { text, index, withSigns, ...blockAt(text, index) };
}

function wordsOf(paragraph: string): string | null {
  const blocks = parseMarkdown(paragraph, "space");
  if (blocks.some((block) => block.type !== "paragraph")) return null;
  return blocks
    .map((block) => (block.type === "paragraph" ? plainText(block.children) : ""))
    .join("")
    .replace(/\s+/g, "");
}

/** Whether both halves of a paragraph read like the whole, so no mark or link is cut. */
function cutsCleanly(paragraph: string, at: number): boolean {
  const [before, after] = [wordsOf(paragraph.slice(0, at)), wordsOf(paragraph.slice(at))];
  return before !== null && after !== null && before + after === wordsOf(paragraph);
}

/** The cursor, or the end of its block when a picture or a table there would break that block. */
export function placeForBlock(shown: ShownText, at: number): number {
  const { text, index, block, nested, withSigns } = around(shown, at);
  if (!block) return at;
  const { start, end } = rangeOf(block);
  if (index === end || (index === start && !nested)) return at;
  const free = block.type === "paragraph" && !nested;
  return free && cutsCleanly(text.slice(start, end), index - start) ? at : withSigns(end);
}

/** The cursor, or the end of a block of code, where a reference would be plain letters. */
export function placeForWords(shown: ShownText, at: number): number {
  const { index, block, withSigns } = around(shown, at);
  const literal = block?.type === "code" || block?.type === "html";
  return literal && index !== rangeOf(block).start ? withSigns(rangeOf(block).end) : at;
}

/** Puts `source` in place of `start` to `end` as a block of its own. */
export function putBlock(
  shown: ShownText,
  { start, end }: TextSelection,
  source: string,
  selection: TextSelection,
): ShownEdit {
  const { text, block, nested } = around(shown, start);
  const plain = withoutNames(shown);
  const lineStart = lineStartOf(plain, start);
  const lineEnd = plain.indexOf("\n", end) === -1 ? plain.length : plain.indexOf("\n", end);
  const before = plain.slice(lineStart, start);
  const after = plain.slice(end, lineEnd);
  const lineAbove = plain.slice(lineStartOf(plain, Math.max(0, lineStart - 1)), lineStart);
  const wordsBelow = /^\n[ \t]*[^ \t\n]/.test(plain.slice(lineEnd));
  const afterWords = !ONLY_MARKS.test(before);
  const typesOn = selection.start === selection.end && selection.start === end;

  let prefix = "";
  let lead = "";
  let tail = "";
  let from = start;
  if (nested) {
    const blockStart = block ? rangeOf(block).start : 0;
    prefix = continued(block ? text.slice(lineStartOf(text, blockStart), blockStart) : before);
    const apart = `\n${prefix.trimEnd()}\n${prefix}`;
    if (afterWords) {
      lead = apart;
      from = lineStart + before.trimEnd().length;
    } else if (/^[ \t]*>[ \t>]*$/.test(before) && !/^[\s>]*$/.test(lineAbove)) {
      lead = `\n${before}`;
      from = lineStart + before.trimEnd().length;
    }
    if (after.trim()) tail = apart;
  } else {
    from = lineStart + before.trimEnd().length;
    if (afterWords) lead = "\n\n";
    else if (lineAbove.trim()) lead = "\n";
    if (after.trim()) tail = "\n\n";
    else if (wordsBelow) tail = typesOn ? "\n\n\n" : "\n";
    else if (typesOn) tail = "\n\n";
  }
  const to = end + after.length - after.trimStart().length;

  const body = showClosed(source.replace(/\n/g, `\n${prefix}`));
  const added = splice(splice(body, body.text.length, body.text.length, tail), 0, 0, lead);
  const moved = (index: number) => {
    if (typesOn) {
      const onFreshLine = !nested && !after.trim();
      return from + (onFreshLine ? lead.length + body.text.length + 2 : added.text.length);
    }
    if (index <= start) return Math.min(index, from);
    return Math.max(index, to) + added.text.length - (to - from);
  };
  return {
    shown: splice(shown, from, to, added),
    selection: { start: moved(selection.start), end: moved(selection.end) },
  };
}

/** Puts a reference in place of `range` and leaves the cursor with its words. */
export function putReference(
  shown: ShownText,
  range: TextSelection,
  reference: { label: string; urn: string },
  selection: TextSelection,
): ShownEdit {
  const { shown: next } = insertMention(shown, range, reference);
  const added = next.text.length - shown.text.length;
  const moved = (index: number) => (index >= range.end ? index + added : index);
  return {
    shown: next,
    selection: { start: moved(selection.start), end: moved(selection.end) },
  };
}
