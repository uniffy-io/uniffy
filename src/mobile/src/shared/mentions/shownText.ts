import { lineStartOf } from "@shared/lib/lineStart";
import { diffStrings, type TextDelta } from "@shared/lib/textDiff";
import { fineDiff, type Delta } from "@shared/lib/textDelta";
import { sanitizeMentionLabel } from "@shared/mentions/mentionLabel";
import { findPieces, type PieceKind, type SourcePiece } from "@shared/mentions/pieces";

/** A short name in the shown text and the source it stands for, letter for letter. */
export type Piece = {
  start: number;
  end: number;
  raw: string;
  kind: PieceKind | "upload";
  /** The upload that a sign without a source keeps the place for. */
  upload?: string;
};

/** What a field shows for a source. Pieces are in order and do not overlap. */
export type ShownText = { text: string; pieces: readonly Piece[] };

export type TextSelection = { start: number; end: number };

/** A text after a change, and where the cursor belongs then. */
export type ShownEdit = { shown: ShownText; selection: TextSelection };

export const NO_TEXT: ShownText = { text: "", pieces: [] };

/** The text of a field for a source. With `closes` it shows the blocks it agrees to by a name. */
export function showSource(source: string, closes?: (block: SourcePiece) => boolean): ShownText {
  const found = findPieces(source, closes);
  if (found.length === 0) return { text: source, pieces: [] };
  const pieces: Piece[] = [];
  let text = "";
  let at = 0;
  for (const { start, end, kind, shown } of found) {
    text += source.slice(at, start);
    pieces.push({
      start: text.length,
      end: text.length + shown.length,
      raw: source.slice(start, end),
      kind,
    });
    text += shown;
    at = end;
  }
  const result = { text: text + source.slice(at), pieces };
  return sourceOf(result) === source ? result : { text: source, pieces: [] };
}

export function sourceOf({ text, pieces }: ShownText): string {
  let source = "";
  let at = 0;
  for (const piece of pieces) {
    source += text.slice(at, piece.start) + piece.raw;
    at = piece.end;
  }
  return source + text.slice(at);
}

type Region = { from: number; to: number; length: number };

/** Pieces after `regions` changed. One that lost or gained a letter inside is plain text from then on. */
function movePieces(pieces: readonly Piece[], regions: readonly Region[]): Piece[] {
  const moved: Piece[] = [];
  let shift = 0;
  let next = 0;
  for (const piece of pieces) {
    while (next < regions.length && regions[next].to <= piece.start) {
      shift += regions[next].length - (regions[next].to - regions[next].from);
      next += 1;
    }
    if (next < regions.length && regions[next].from < piece.end) continue;
    moved.push({ ...piece, start: piece.start + shift, end: piece.end + shift });
  }
  return moved;
}

function regionsOf(delta: Delta): Region[] {
  const regions: Region[] = [];
  let at = 0;
  let current: Region | null = null;
  for (const op of delta) {
    if ("retain" in op) {
      at += op.retain;
      current = null;
      continue;
    }
    if (!current) {
      current = { from: at, to: at, length: 0 };
      regions.push(current);
    }
    if ("insert" in op) current.length += op.insert.length;
    else {
      at += op.delete;
      current.to = at;
    }
  }
  return regions;
}

/** Puts `insert` in place of `start` to `end`. */
export function splice(
  shown: ShownText,
  start: number,
  end: number,
  insert: string | ShownText,
): ShownText {
  const added = typeof insert === "string" ? { text: insert, pieces: [] } : insert;
  const kept = movePieces(shown.pieces, [{ from: start, to: end, length: added.text.length }]);
  const before = kept.filter((piece) => piece.end <= start);
  return {
    text: shown.text.slice(0, start) + added.text + shown.text.slice(end),
    pieces: [
      ...before,
      ...added.pieces.map((piece) => ({
        ...piece,
        start: piece.start + start,
        end: piece.end + start,
      })),
      ...kept.slice(before.length),
    ],
  };
}

/**
 * Where a change of one letter run happened. "@" before "@Notes" and "@" after its first letter give
 * the same text. The cursor behind the change tells it. Without that, one that cuts no piece wins
 * among equal places, and then one at the cursor from before.
 */
function placeChange(
  shown: ShownText,
  change: TextDelta,
  selection: TextSelection,
  caret: number | undefined,
): TextDelta {
  const { index, deleteCount, insert } = change;
  if (deleteCount > 0 && insert.length > 0) return change;
  const run = deleteCount > 0 ? shown.text.slice(index, index + deleteCount) : insert;
  const size = run.length;
  let slides = 0;
  while (slides < index && shown.text[index - 1 - slides] === run[size - 1 - (slides % size)]) {
    slides += 1;
  }
  if (slides === 0) return change;
  const movedTo = (from: number): TextDelta => {
    const back = index - from;
    const turn = size - (back % size);
    return {
      index: from,
      deleteCount,
      insert: insert && insert.slice(turn) + insert.slice(0, turn),
    };
  };
  const told = caret === undefined ? -1 : caret - insert.length;
  if (told >= index - slides && told <= index) return movedTo(told);
  const near = shown.pieces.filter(
    (piece) => piece.end > index - slides && piece.start < index + deleteCount,
  );
  if (near.length === 0) return change;

  const cuts = (from: number, to: number) =>
    near.some(
      (piece) => from < piece.end && to > piece.start && (from > piece.start || to < piece.end),
    );
  // Platforms disagree on whether the cursor moves before or after the text is reported.
  const atCursor = (from: number, to: number) =>
    selection.start === selection.end
      ? selection.start === from || selection.start === (deleteCount > 0 ? to : from + size)
      : selection.start === from && selection.end === to;
  let best = index;
  let bestScore = -1;
  for (let from = index; from >= index - slides; from -= 1) {
    const to = from + deleteCount;
    const score = (cuts(from, to) ? 0 : 2) + (atCursor(from, to) ? 1 : 0);
    if (score > bestScore) [best, bestScore] = [from, score];
  }
  return movedTo(best);
}

/**
 * What a person changed to get `text`. `selection` is the one from before, `caret` the cursor
 * after it, where the platform tells it.
 */
export function readChange(
  shown: ShownText,
  text: string,
  selection: TextSelection,
  caret?: number,
): TextDelta | null {
  const change = diffStrings(shown.text, text);
  return change && placeChange(shown, change, selection, caret);
}

/** The shown text after a person changed it to `text` in a field. */
export function typeInto(
  shown: ShownText,
  text: string,
  selection: TextSelection,
  caret?: number,
): ShownText {
  const change = readChange(shown, text, selection, caret);
  if (!change) return shown;
  if (shown.pieces.length === 0) return { text, pieces: [] };
  const { index, deleteCount, insert } = change;
  const region = { from: index, to: index + deleteCount, length: insert.length };
  const pieces = movePieces(shown.pieces, [region]);
  if (deleteCount === 0 || insert.length === 0 || pieces.length === shown.pieces.length) {
    return { text, pieces };
  }
  // A keyboard can report a change in two places as one, and what it kept in between stays.
  return { text, pieces: movePieces(shown.pieces, regionsOf(fineDiff(shown.text, text))) };
}

/** Place in the source for a place in the shown text. */
export function toSourceIndex({ pieces }: ShownText, index: number): number {
  let shift = 0;
  for (const { start, end, raw } of pieces) {
    if (index <= start) break;
    if (index < end) return start + shift + Math.min(index - start, raw.length - 1);
    shift += raw.length - (end - start);
  }
  return index + shift;
}

/** Place in the shown text for a place in its source. */
export function toShownIndex({ pieces }: ShownText, index: number): number {
  let shift = 0;
  for (const { start, end, raw } of pieces) {
    const rawStart = start + shift;
    if (index <= rawStart) break;
    if (index < rawStart + raw.length) return start + Math.min(index - rawStart, end - start);
    shift += raw.length - (end - start);
  }
  return index - shift;
}

/** Stands for each letter of a name that is not to be read as Markdown. */
export const BLANK = "\uFFFC";

const AS_WRITTEN: readonly Piece["kind"][] = ["mark", "newline", "fence", "fenceEnd"];

/** Whether a piece shows a name in place of its source. */
export function hasName({ kind }: Piece): boolean {
  return !AS_WRITTEN.includes(kind);
}

const plainTexts = new WeakMap<ShownText, string>();

/** The shown text with the names of references blanked, for what reads Markdown out of it. */
export function withoutNames(shown: ShownText): string {
  const known = plainTexts.get(shown);
  if (known !== undefined) return known;
  const { text, pieces } = shown;
  let plain = "";
  let at = 0;
  for (const piece of pieces) {
    if (!hasName(piece)) continue;
    const { start, end } = piece;
    plain += text.slice(at, start) + BLANK.repeat(end - start);
    at = end;
  }
  plain += text.slice(at);
  plainTexts.set(shown, plain);
  return plain;
}

function inTableRow(text: string, at: number): boolean {
  return /^[ \t]*\|/.test(text.slice(lineStartOf(text, at), at));
}

/** Puts a mention in place of `start` to `end`, with a space to the words around it. */
export function insertMention(
  shown: ShownText,
  { start, end }: TextSelection,
  { label, urn }: { label: string; urn: string },
): ShownEdit {
  const before = shown.text.slice(0, start);
  // A plain "|" would begin the next cell of the table.
  const pipe = inTableRow(shown.text, start) ? "\\|" : "|";
  const mention = showSource(`[[[${sanitizeMentionLabel(label)}${pipe}${urn}]]]`);
  const spaced = splice(mention, 0, 0, before && !/\s$/.test(before) ? " " : "");
  const followed = /^\s/.test(shown.text.slice(end));
  const added = followed ? spaced : splice(spaced, spaced.text.length, spaced.text.length, " ");
  const stepsOver = /^[^\S\r\n]/.test(shown.text.slice(end));
  const caret = start + added.text.length + (stepsOver ? 1 : 0);
  return { shown: splice(shown, start, end, added), selection: { start: caret, end: caret } };
}

/** Puts marks around the selection, or around the cursor. */
export function wrapSelection(
  shown: ShownText,
  { start, end }: TextSelection,
  open: string | ShownText,
  close: string,
): ShownEdit {
  const size = typeof open === "string" ? open.length : open.text.length;
  return {
    shown: splice(splice(shown, end, end, close), start, start, open),
    selection: { start: start + size, end: end + size },
  };
}

/** A text that comes back to its field goes before what was typed since. */
export function comeBack(text: ShownText, typed: ShownText): ShownText {
  return typed.text.trim()
    ? splice(typed, 0, 0, splice(text, text.text.length, text.text.length, "\n"))
    : text;
}

/** The selection without a cut through a piece. A cursor inside of one goes behind it. */
export function aroundPieces(shown: ShownText, { start, end }: TextSelection): TextSelection {
  const inside = (index: number) =>
    shown.pieces.find((piece) => index > piece.start && index < piece.end);
  const to = Math.min(end, shown.text.length);
  const last = inside(to)?.end ?? to;
  if (start >= end) return { start: last, end: last };
  return { start: inside(start)?.start ?? start, end: last };
}
