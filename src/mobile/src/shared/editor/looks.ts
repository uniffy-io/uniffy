import type { TextStyle } from "react-native";
import { isClosed } from "@shared/editor/closedBlocks";
import { lineAt, readLines, type Line } from "@shared/editor/listLines";
import type { useTheme } from "@shared/hooks/useTheme";
import { inlineSpans, tokenizeLine, type InlineFormat } from "@shared/lib/markdownInline";
import { diffStrings, type TextDelta } from "@shared/lib/textDiff";
import { highlightColor, highlightFill } from "@shared/mentions/highlight";
import { hasName, withoutNames, type Piece, type ShownText } from "@shared/mentions/shownText";
import { FONT, MONO } from "@theme/typography";

type Theme = ReturnType<typeof useTheme>;
/** A part of the text with one look. */
export type Span = { text: string; style: TextStyle };
/** A part of the text, from the start of its first line to the end of its last one. */
type Range = { from: number; to: number };

/**
 * How many parts with a look an input gets. Android needs the square of their number for each key,
 * so a long text shows its looks around the place that is read or written, and is plain elsewhere.
 */
const MOST_SPANS = 100;
const MOST_LETTERS = 2_000;

/** From here on Android takes long enough for a whole text that a person would wait for it. */
export const LONG_TEXT = 5_000;

const HEADING = /^#{1,6}[ \t]+/;

// Sizes stay the same for every look, so the caret of the platform stays where the
// text is. The look comes from weight, slant, color and background, and marks are dim.
function styleFor(format: InlineFormat, T: Theme, openMark?: string): TextStyle {
  switch (format) {
    case "bold":
      return { fontWeight: FONT.bold, color: T.textBright };
    case "italic":
      return { fontStyle: "italic" };
    case "strike":
      return { textDecorationLine: "line-through", color: T.textDim };
    case "highlight":
      return { backgroundColor: highlightFill(highlightColor(openMark)), color: T.textBright };
    case "code":
      return { fontFamily: MONO, color: T.textBright, backgroundColor: T.surfaceHover };
  }
}

/** Every span states its own color. Android does not hand the one of the input down to them. */
const plainLook = (T: Theme): TextStyle => ({ color: T.textBright });

const linesOf = (shown: ShownText) => readLines(withoutNames(shown));

const codeLook = (T: Theme): TextStyle => ({ fontFamily: MONO, color: T.textBright });

/** Marks in front of code, as in a list item, have looks of their own. */
const isPlainCode = ({ kind, item }: Line) => kind === "code" && !item;

export function sameLook(a: TextStyle, b: TextStyle): boolean {
  const keys = Object.keys(a) as (keyof TextStyle)[];
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
}

/**
 * Android breaks all lines of a part again when a key moves bold words or code that touch it. So
 * plain lines make up one part, but not with a line of many looks and only so many letters.
 */
function addSpan(spans: Span[], text: string, style: TextStyle, startsNew = false): void {
  if (!text) return;
  const last = spans.at(-1);
  const isOne = last && !startsNew && last.text.length + text.length <= MOST_LETTERS;
  if (isOne && sameLook(last.style, style)) last.text += text;
  else spans.push({ text, style });
}

/** The pieces that stand in a line. They are in order, so the first one is found by halves. */
function piecesIn(pieces: readonly Piece[], { from, to }: Line): Piece[] {
  let low = 0;
  let high = pieces.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (pieces[middle].end <= from) low = middle + 1;
    else high = middle;
  }
  let end = low;
  while (end < pieces.length && pieces[end].start < to) end += 1;
  return pieces.slice(low, end);
}

/** The source of the mark that opens the highlight around a place of a line. */
function openMarkOf(words: string, index: number, from: number, pieces: readonly Piece[]) {
  const highlight = inlineSpans(words).findLast(
    ({ format, open, close }) => format === "highlight" && open <= index && close > index,
  );
  const end = highlight && from + highlight.open;
  return pieces.find((piece) => piece.kind === "mark" && piece.end === end)?.raw;
}

function readSpans(text: string, line: Line, pieces: readonly Piece[], T: Theme): Span[] {
  if (isPlainCode(line)) {
    return [{ text: text.slice(line.from, line.to), style: codeLook(T) }];
  }
  const source = text.slice(line.words, line.to);
  const heading = line.item ? "" : (HEADING.exec(source)?.[0] ?? "");
  const from = line.words + heading.length;
  const base: TextStyle = heading
    ? { fontWeight: FONT.bold, color: T.textBright }
    : line.quote && !line.item
      ? { fontStyle: "italic", color: T.textDim }
      : plainLook(T);
  const spans: Span[] = [{ text: text.slice(line.from, from), style: { color: T.textDim } }];
  const words = text.slice(from, line.to);
  for (const { start, text: part, formats, mark } of tokenizeLine(words)) {
    const style = Object.assign(
      {},
      base,
      ...formats.map((format) => styleFor(format, T, openMarkOf(words, start, from, pieces))),
    );
    if (mark) style.color = T.textDim;
    spans.push({ text: part, style });
  }
  return spans;
}

/** A line with its looks. Marks are read without names, and then the names come into their places. */
function spansOfLine(shown: ShownText, line: Line, T: Theme): Span[] {
  const pieces = piecesIn(shown.pieces, line);
  const names = pieces.filter((piece) => hasName(piece) || isClosed(piece));
  const spans: Span[] = [];
  let at = line.from;
  let next = 0;
  for (const { text, style } of readSpans(withoutNames(shown), line, pieces, T)) {
    const end = at + text.length;
    while (at < end) {
      while (next < names.length && names[next].end <= at) next += 1;
      const name = names[next];
      const isInName = !!name && name.start <= at;
      const to = Math.min(end, isInName ? name.end : (name?.start ?? end));
      const look: TextStyle | null = !isInName
        ? null
        : isClosed(name)
          ? { color: T.textDim, backgroundColor: T.surfaceHover }
          : { color: T.accentText };
      addSpan(spans, shown.text.slice(at, to), look ? { ...style, ...look } : style);
      at = to;
    }
  }
  return spans;
}

/** As many lines around a place as an input can show with their looks. */
function rangeAround(shown: ShownText, index: number, T: Theme): Range {
  const lines = linesOf(shown);
  let first = lineAt(lines, index);
  let last = first;
  let count = spansOfLine(shown, lines[first], T).length;
  while (count < MOST_SPANS && (first > 0 || last < lines.length - 1)) {
    if (first > 0) count += spansOfLine(shown, lines[--first], T).length;
    if (last < lines.length - 1) count += spansOfLine(shown, lines[++last], T).length;
  }
  return { from: lines[first].from, to: lines[last].to };
}

/** The text with the looks of a range. Null when that holds far more than an input can show. */
function spansWith(shown: ShownText, { from, to }: Range, T: Theme): Span[] | null {
  const lines = linesOf(shown);
  const [first, last] = [lineAt(lines, from), lineAt(lines, to)];
  const spans: Span[] = [];
  let count = 0;
  let isBelowMixed = false;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const isNear = i >= first && i <= last;
    const words = isNear
      ? spansOfLine(shown, line, T)
      : [{ text: shown.text.slice(line.from, line.to), style: plainLook(T) }];
    if (isNear) count += words.length;
    if (count > MOST_SPANS * 2) return null;
    const isMixed = words.length > 1;
    words.forEach(({ text, style }, part) =>
      addSpan(spans, text, style, part === 0 && (isMixed || isBelowMixed)),
    );
    if (line.to > line.from) isBelowMixed = isMixed;
    // A look on a line break would color the rest of the line on iOS, so only code keeps its own.
    const goesOn = isNear && isPlainCode(line) && i < last && isPlainCode(lines[i + 1]);
    const lineBreak = shown.text.slice(line.to, line.to + 1);
    addSpan(spans, lineBreak, goesOn ? codeLook(T) : plainLook(T));
  }
  return spans;
}

/** Where a range is after a change. What is written at its ends belongs to it. */
function carryRange({ from, to }: Range, { index, deleteCount, insert }: TextDelta): Range {
  const grown = insert.length - deleteCount;
  const behind = index + insert.length;
  const carry = (place: number, isStart: boolean) => {
    if (isStart ? index >= place : index > place) return place;
    if (index + deleteCount <= place) return place + grown;
    return isStart ? index : behind;
  };
  return { from: carry(from, true), to: carry(to, false) };
}

/** A place in the text that came into sight. */
export type Near = { index: number };

/** The looks of one input. Their range stays while a person writes, or lines would break anew. */
export interface Looks {
  /** The shown text as spans with their looks. Together they are the text letter for letter. */
  paint: (shown: ShownText, T: Theme, near: Near, caret: number) => readonly Span[];
  /** False for a place that stands outside of the looks or close to their end. */
  reach: (index: number) => boolean;
}

export function createLooks(): Looks {
  let painted: ShownText | null = null;
  let range: Range = { from: 0, to: 0 };
  let last: { T: Theme; near: Near; caret: number; spans: readonly Span[] } | null = null;

  const reach = (index: number) => {
    if (!painted) return false;
    const lines = linesOf(painted);
    const at = lineAt(lines, index);
    const [first, end] = [lineAt(lines, range.from), lineAt(lines, range.to)];
    const room = Math.max(1, (end - first) / 4);
    return (first === 0 || at - first >= room) && (end === lines.length - 1 || end - at >= room);
  };

  return {
    reach,
    paint: (shown, T, near, caret) => {
      const change = painted && diffStrings(painted.text, shown.text);
      const isSame = painted === shown && last?.T === T;
      const before = range;
      if (change) range = carryRange(range, change);
      painted = shown;
      if (near !== last?.near && !reach(near.index)) range = rangeAround(shown, near.index, T);
      else if (last && caret !== last.caret && !reach(caret)) range = rangeAround(shown, caret, T);
      if (last && isSame && range === before) {
        last = { ...last, near, caret };
        return last.spans;
      }
      let spans = spansWith(shown, range, T);
      if (!spans) {
        range = rangeAround(shown, change?.index ?? near.index, T);
        spans = spansWith(shown, range, T) ?? [{ text: shown.text, style: plainLook(T) }];
      }
      last = { T, near, caret, spans };
      return spans;
    },
  };
}

/**
 * The place in a text that stands at a part of its height. Only the phone knows how it broke the
 * lines, so this counts the letters that fit into one.
 */
export function placeAtHeight(shown: ShownText, part: number, lettersInRow: number): number {
  const lines = linesOf(shown);
  const rowsOf = ({ from, to }: Line) => Math.max(1, Math.ceil((to - from) / lettersInRow));
  let left = part * lines.reduce((sum, line) => sum + rowsOf(line), 0);
  for (const line of lines) {
    left -= rowsOf(line);
    if (left < 0) return line.from;
  }
  return shown.text.length;
}
