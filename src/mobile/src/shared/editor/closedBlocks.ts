import { continued, ONLY_MARKS } from "@shared/editor/listLines";
import { lineStartOf } from "@shared/lib/lineStart";
import type { TextDelta } from "@shared/lib/textDiff";
import {
  showSource,
  splice,
  type Piece,
  type ShownEdit,
  type ShownText,
  type TextSelection,
} from "@shared/mentions/shownText";

const IN_WORDS: readonly Piece["kind"][] = ["picture", "video", "audio", "toc"];
const ON_OWN_LINE: readonly Piece["kind"][] = ["table", "formula", "fence", "fenceEnd"];

// Begins another block, so it needs no empty line between itself and a table.
const OTHER_BLOCK = /^[ \t>]*(?:$|#{1,6}[ \t]|[-*+][ \t]|\d{1,9}[.)][ \t]|`{3}|~{3})/;

/** Whether a piece is a block that a person moves, opens and deletes as a whole. */
export function isClosed({ kind }: Piece): boolean {
  return IN_WORDS.includes(kind) || ON_OWN_LINE.includes(kind);
}

/** A text as its editor shows it, with every block closed. */
export function showClosed(source: string): ShownText {
  return showSource(source, () => true);
}

/**
 * A newer source of the same text. A block somebody writes by hand stays open around the cursor,
 * which is at `index` of the source then.
 */
export function showNewer(source: string, current: ShownText, caret: number, index: number) {
  const isInClosed = current.pieces.some(
    (piece) => isClosed(piece) && piece.start <= caret && piece.end >= caret,
  );
  if (isInClosed) return showClosed(source);
  return showSource(source, (block) => index < block.start || index > block.end);
}

/** The same block in a text that may have changed since. */
export function findBlock(shown: ShownText, block: Piece): Piece | null {
  const same = shown.pieces.filter(({ kind, raw }) => kind === block.kind && raw === block.raw);
  const away = ({ start }: Piece) => Math.abs(start - block.start);
  return [...same].sort((a, b) => away(a) - away(b))[0] ?? null;
}

/** The closed block a cursor stands in, its edges not included. */
export function blockAt(shown: ShownText, index: number): Piece | null {
  return (
    shown.pieces.find((piece) => isClosed(piece) && piece.start < index && piece.end > index) ??
    null
  );
}

/** Both marks around code, or the block alone. */
export function partsOf(shown: ShownText, block: Piece): Piece[] {
  const at = shown.pieces.indexOf(block);
  if (block.kind === "fence") {
    const end = shown.pieces.slice(at).find((piece) => piece.kind === "fenceEnd");
    return end ? [block, end] : [block];
  }
  if (block.kind === "fenceEnd") {
    const start = shown.pieces.slice(0, at).findLast((piece) => piece.kind === "fence");
    return start ? [start, block] : [block];
  }
  return [block];
}

/** A text while it is put right, with its cursor. */
class Repair {
  constructor(
    public shown: ShownText,
    public caret: number,
  ) {}

  replace(start: number, end: number, insert: string | ShownText): void {
    const length = typeof insert === "string" ? insert.length : insert.text.length;
    this.shown = splice(this.shown, start, end, insert);
    if (this.caret >= end) this.caret += length - (end - start);
    else if (this.caret > start) this.caret = start + length;
  }

  get edit(): ShownEdit {
    return { shown: this.shown, selection: { start: this.caret, end: this.caret } };
  }
}

function pieceText(piece: Piece, text: string): ShownText {
  const size = piece.end - piece.start;
  return {
    text: text.slice(piece.start, piece.end),
    pieces: [{ ...piece, start: 0, end: size }],
  };
}

/** What is missing around a block on a line of its own. */
function missingAround({ text }: ShownText, piece: Piece): { before: string; after: string } {
  const lineStart = lineStartOf(text, piece.start);
  const before = text.slice(lineStart, piece.start);
  const isFirst = ONLY_MARKS.test(before);
  const marks = isFirst ? continued(before) : (/^[ \t>]*/.exec(before)?.[0] ?? "");
  const line = `\n${marks}`;
  const emptyLine = `\n${marks.trimEnd()}`;
  const isLast = piece.end === text.length || text[piece.end] === "\n";
  let after = isLast ? "" : line;
  if (piece.kind === "table") {
    const next = text.slice(piece.end + 1).split("\n", 1)[0];
    if (!isLast) after = emptyLine + line;
    else if (!OTHER_BLOCK.test(next)) after = emptyLine;
  }
  return { before: isFirst ? "" : line, after };
}

const isWhole = (gap: { before: string; after: string }) => !gap.before && !gap.after;

/**
 * Puts closed blocks right after a key: each one is whole or gone, and words next to it are on a
 * line of their own. Null when there is nothing to do.
 */
export function keepBlocksClosed(
  before: ShownText,
  typed: ShownText,
  change: TextDelta,
  caret: number,
): ShownEdit | null {
  const { index, deleteCount, insert } = change;
  const end = index + deleteCount;
  const grown = insert.length - deleteCount;
  const cut = before.pieces.filter(
    (piece) =>
      isClosed(piece) &&
      piece.start < end + (deleteCount === 0 ? 1 : 0) &&
      piece.end > index &&
      !(index <= piece.start && end >= piece.end) &&
      !(deleteCount === 0 && piece.start >= index),
  );
  const repair = new Repair(typed, caret);
  const [first] = cut;
  const isInside = first !== undefined && index >= first.start && end <= first.end;
  const touchesEdge = first !== undefined && (index === first.start || end === first.end);

  if (isInside && (insert.length > 0 || !touchesEdge)) {
    // Words written inside of a name go behind it. What a keyboard puts in place of a word of the
    // name goes nowhere.
    const words = deleteCount === 0 ? insert : "";
    const isApart = /^\s/.test(words) || !words || !ON_OWN_LINE.includes(first.kind);
    repair.replace(first.start, first.end + grown, pieceText(first, before.text));
    const behind = first.end;
    repair.replace(behind, behind, (isApart ? "" : "\n") + words);
    repair.caret = behind + (isApart ? 0 : 1) + words.length;
  } else {
    const gone = new Set(
      before.pieces
        .filter((piece) => cut.includes(piece) || (piece.start >= index && piece.end <= end))
        .filter((piece) => isClosed(piece) && (cut.includes(piece) || !survives(typed, piece)))
        .flatMap((piece) => partsOf(before, piece)),
    );
    // From the end, so the places in front stay.
    for (const piece of [...gone].sort((a, b) => b.start - a.start)) {
      const tail = Math.max(piece.start, end);
      if (tail < piece.end) repair.replace(tail + grown, piece.end + grown, "");
      const head = Math.min(piece.end, index);
      if (piece.start < head) repair.replace(piece.start, head, "");
    }
  }

  const isLineBreak = /^\s+$/.test(before.text.slice(index, end)) && !insert;
  // A keyboard that completes the last word of a name adds a space.
  const isSpace = deleteCount === 0 && /^[ \t]+$/.test(insert);
  for (let i = repair.shown.pieces.length - 1; i >= 0; i -= 1) {
    const piece = repair.shown.pieces[i];
    if (!ON_OWN_LINE.includes(piece.kind)) continue;
    const missing = missingAround(repair.shown, piece);
    if (isWhole(missing) || !isNewly(before, piece)) continue;
    // A line break that keeps a block apart stays, and the cursor steps over it.
    if (isLineBreak || isSpace) return { shown: before, selection: { start: index, end: index } };
    if (missing.after) repair.replace(piece.end, piece.end, missing.after);
    if (missing.before) {
      const at = repair.caret;
      repair.replace(piece.start, piece.start, missing.before);
      if (at <= piece.start) repair.caret = at;
    }
  }
  return repair.shown === typed ? null : repair.edit;
}

function survives(typed: ShownText, piece: Piece): boolean {
  return typed.pieces.some((other) => other.kind === piece.kind && other.raw === piece.raw);
}

/** Whether the same block stood apart before, so that only the last key can have changed it. */
function isNewly(before: ShownText, piece: Piece): boolean {
  const same = before.pieces.filter(({ kind, raw }) => kind === piece.kind && raw === piece.raw);
  return same.length === 0 || same.some((other) => isWhole(missingAround(before, other)));
}

/** Puts the marks of a code block around a selection, each on a line of its own. */
export function wrapInCode(shown: ShownText, { start, end }: TextSelection): ShownEdit {
  const [open, close] = showClosed("```\n```").pieces;
  const mark = (piece: Piece) => pieceText(piece, "```\n```");
  const before = start > 0 && shown.text[start - 1] !== "\n" ? "\n" : "";
  const after = end < shown.text.length && shown.text[end] !== "\n" ? "\n" : "";
  const closing = splice(splice(mark(close), 0, 0, "\n"), "```\n".length, "```\n".length, after);
  const opening = splice(splice(mark(open), "```".length, "```".length, "\n"), 0, 0, before);
  const caret = end + opening.text.length;
  return {
    shown: splice(splice(shown, end, end, closing), start, start, opening),
    selection: { start: caret, end: caret },
  };
}

/** Takes a block out, with the line it stood on. */
export function deleteBlock(shown: ShownText, block: Piece): ShownEdit {
  const repair = new Repair(shown, block.start);
  for (const { start, end } of [...partsOf(shown, block)].reverse()) {
    const { text } = repair.shown;
    const isAlone = (start === 0 || text[start - 1] === "\n") && text[end] === "\n";
    repair.replace(start, isAlone ? end + 1 : end, "");
  }
  return repair.edit;
}

/** Lines of the block, from its first mark to its last, as one range of whole lines. */
function rangeOf(shown: ShownText, block: Piece): TextSelection {
  const parts = partsOf(shown, block);
  const { text } = shown;
  const end = text.indexOf("\n", parts[parts.length - 1].end);
  return {
    start: lineStartOf(text, parts[0].start),
    end: end === -1 ? text.length : end,
  };
}

function isBlank(text: string, from: number, to: number): boolean {
  return !text.slice(from, to).replace(/>/g, "").trim();
}

type Paragraph = { start: number; end: number };

/** The lines next to a block up to an empty line, code and its marks as one. */
function neighbour(shown: ShownText, { start, end }: TextSelection, by: 1 | -1): Paragraph | null {
  const { text } = shown;
  const codes = shown.pieces
    .filter((piece) => piece.kind === "fence")
    .map((piece) => rangeOf(shown, piece));
  const lineFrom = (at: number): Paragraph | null => {
    if (by === 1 ? at >= text.length : at < 0) return null;
    const code = codes.find((range) => (by === 1 ? range.start === at : range.end === at));
    if (code) return code;
    if (by === 1) {
      const to = text.indexOf("\n", at);
      return { start: at, end: to === -1 ? text.length : to };
    }
    return { start: lineStartOf(text, at), end: at };
  };
  const nextAt = (line: Paragraph) => (by === 1 ? line.end + 1 : line.start - 1);
  let line = lineFrom(by === 1 ? end + 1 : start - 1);
  while (line && isBlank(text, line.start, line.end)) line = lineFrom(nextAt(line));
  if (!line) return null;
  const found = { ...line };
  for (
    let next = lineFrom(nextAt(line));
    next && !isBlank(text, next.start, next.end);
    next = lineFrom(nextAt(next))
  ) {
    found.start = Math.min(found.start, next.start);
    found.end = Math.max(found.end, next.end);
  }
  return found;
}

/** Lets a block change places with the paragraph above or below it. Null at the end of the text. */
export function moveBlock(shown: ShownText, block: Piece, by: 1 | -1): ShownEdit | null {
  const own = rangeOf(shown, block);
  const other = neighbour(shown, own, by);
  if (!other) return null;
  const [above, below] = by === 1 ? [own, other] : [other, own];
  const cut = (range: TextSelection): ShownText => ({
    text: shown.text.slice(range.start, range.end),
    pieces: shown.pieces
      .filter((piece) => piece.start >= range.start && piece.end <= range.end)
      .map((piece) => ({
        ...piece,
        start: piece.start - range.start,
        end: piece.end - range.start,
      })),
  });
  const moved = splice(
    splice(shown, below.start, below.end, cut(above)),
    above.start,
    above.end,
    cut(below),
  );
  const caret = by === 1 ? below.end : above.start + (own.end - own.start);
  return { shown: moved, selection: { start: caret, end: caret } };
}

/** Puts another source in place of a block. */
export function replaceBlock(shown: ShownText, block: Piece, source: string): ShownEdit {
  const next = showClosed(source);
  const caret = block.start + next.text.length;
  return {
    shown: splice(shown, block.start, block.end, next),
    selection: { start: caret, end: caret },
  };
}
