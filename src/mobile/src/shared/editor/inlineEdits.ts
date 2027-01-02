import { lineAt, readLines } from "@shared/editor/listLines";
import { applyChanges, caretAt, partOf, type Change } from "@shared/editor/textChanges";
import { lineStartOf } from "@shared/lib/lineStart";
import { inlineSpans, type InlineFormat, type InlineSpan } from "@shared/lib/markdownInline";
import { HIGHLIGHT_CLOSE, HIGHLIGHT_OPEN } from "@shared/mentions/highlight";
import {
  BLANK,
  splice,
  withoutNames,
  type ShownEdit,
  type ShownText,
  type TextSelection,
} from "@shared/mentions/shownText";

type Range = { start: number; end: number };

const MARKS: Record<InlineFormat, { open: string | ShownText; close: string }> = {
  bold: { open: "**", close: "**" },
  italic: { open: "*", close: "*" },
  strike: { open: "~~", close: "~~" },
  highlight: { open: HIGHLIGHT_OPEN, close: HIGHLIGHT_CLOSE },
  code: { open: "`", close: "`" },
};

const WORD_LETTER = new RegExp(`[\\p{L}\\p{N}\\p{M}'\u2019${BLANK}]`, "u");

function spansAround(text: string, index: number): InlineSpan[] {
  const start = lineStartOf(text, index);
  const end = text.indexOf("\n", index);
  return inlineSpans(text.slice(start, end === -1 ? text.length : end), start);
}

/** The word that holds the cursor or ends at it. */
export function wordAt(text: string, index: number): Range | null {
  let [start, end] = [index, index];
  while (start > 0 && WORD_LETTER.test(text[start - 1])) start -= 1;
  while (end < text.length && WORD_LETTER.test(text[end])) end += 1;
  return end > start ? { start, end } : null;
}

/** The words of a selection, line by line, without list marks and the space around them. */
function wordsIn(text: string, { start, end }: TextSelection): Range[] {
  return readLines(text).flatMap((line) => {
    if (line.to <= start || line.from >= end || line.kind !== "words") return [];
    const from = Math.max(start, line.words);
    const words = text.slice(from, Math.max(from, Math.min(end, line.to)));
    const length = words.trim().length;
    const first = from + words.length - words.trimStart().length;
    return length > 0 ? [{ start: first, end: first + length }] : [];
  });
}

/** The same words when the selection ends in the middle of the marks around them. */
function withoutEdges(spans: readonly InlineSpan[], words: Range): Range {
  let { start, end } = words;
  for (const { open, close, ...span } of spans) {
    if (start >= open && start < close && end > close && end <= span.end) end = close;
    if (end <= close && end > open && start < open && start >= span.start) start = open;
  }
  return { start, end };
}

/** The span of a format that holds all of the words, its marks included or not. */
function holding(spans: readonly InlineSpan[], { start, end }: Range, format: InlineFormat) {
  return spans.find(
    (span) =>
      span.format === format &&
      ((span.open <= start && span.close >= end) || (span.start === start && span.end === end)),
  );
}

/** What is on for the cursor, or for all words of a selection. */
export function formatsAt(shown: ShownText, selection: TextSelection): Set<InlineFormat> {
  const text = withoutNames(shown);
  const formats = Object.keys(MARKS) as InlineFormat[];
  const ranges =
    selection.start === selection.end
      ? [{ start: selection.start, end: selection.start }]
      : wordsIn(text, selection).map((words) =>
          withoutEdges(spansAround(text, words.start), words),
        );
  if (ranges.length === 0) return new Set();
  const found = ranges.map((range) => {
    const spans = spansAround(text, range.start);
    return (format: InlineFormat) => holding(spans, range, format) !== undefined;
  });
  return new Set(formats.filter((format) => found.every((isOn) => isOn(format))));
}

const withoutMarks = ({ start, open, close, end }: InlineSpan): Change[] => [
  { start, end: open, insert: "" },
  { start: close, end, insert: "" },
];

/** Takes a format off some words of a span. What stands beside them keeps it. */
function takeOff(text: string, span: InlineSpan, words: Range): Change[] {
  const { open, close } = MARKS[span.format];
  const start = Math.max(words.start, span.open);
  const end = Math.min(words.end, span.close);
  const left = text.slice(span.open, start);
  const right = text.slice(end, span.close);
  const [first, last] = withoutMarks(span);
  const rightWords = end + right.length - right.trimStart().length;
  const leftWords = span.open + left.trimEnd().length;
  return [
    left.trim() ? { start: leftWords, end: leftWords, insert: close } : first,
    right.trim() ? { start: rightWords, end: rightWords, insert: open, behind: true } : last,
  ];
}

/** Gives words a format, together with the spans that they cut or hold. */
function putOn(spans: readonly InlineSpan[], words: Range, format: InlineFormat): Change[] {
  const { open, close } = MARKS[format];
  let { start, end } = words;
  const isCut = (span: InlineSpan) =>
    span.start < end && span.end > start && !(span.open <= start && span.close >= end);
  for (const span of spans.filter(isCut)) {
    start = Math.min(start, span.start);
    end = Math.max(end, span.end);
  }
  const inner = spans.filter(
    (span) => span.format === format && span.start >= start && span.end <= end,
  );
  return [
    { start, end: start, insert: open },
    ...inner.flatMap(withoutMarks),
    { start: end, end, insert: close, behind: true },
  ];
}

/**
 * A button for a format. It takes the words of the selection or the word at the cursor, and puts an
 * empty pair of marks around a cursor without a word. `isTyping` says that the words in front of
 * the cursor were written into such a pair, so the button ends it. `opens` tells of a new pair.
 */
export function toggleFormat(
  shown: ShownText,
  selection: TextSelection,
  format: InlineFormat,
  isTyping = false,
): ShownEdit & { opens?: boolean } {
  const text = withoutNames(shown);
  const { start: caret } = selection;
  if (caret !== selection.end) {
    const isOn = formatsAt(shown, selection).has(format);
    const changes = wordsIn(text, selection).flatMap((range) => {
      const spans = spansAround(text, range.start);
      const words = withoutEdges(spans, range);
      const span = isOn ? holding(spans, words, format) : undefined;
      return span ? takeOff(text, span, words) : putOn(spans, words, format);
    });
    return applyChanges(shown, changes, selection);
  }

  const spans = spansAround(text, caret);
  const span = holding(spans, { start: caret, end: caret }, format);
  if (span) {
    const isEnd = caret === span.close && span.close > span.open;
    if (isTyping && isEnd) return { shown, selection: caretAt(span.end) };
    return applyChanges(shown, withoutMarks(span), selection);
  }
  const left = spans.find((other) => other.format === format && other.end === caret);
  if (left) return { shown, selection: caretAt(left.close) };
  const word = wordAt(text, caret);
  if (word) return applyChanges(shown, putOn(spans, word, format), selection);
  const pair = applyChanges(
    shown,
    [
      { start: caret, end: caret, insert: MARKS[format].open },
      { start: caret, end: caret, insert: MARKS[format].close, behind: true },
    ],
    selection,
  );
  return { ...pair, opens: true };
}

/**
 * Ends the formats around a cursor in front of it and begins them again behind it, so that a line
 * can be cut there. Next to the marks of a format the cursor goes around them.
 */
export function partFormats(shown: ShownText, index: number): ShownEdit {
  const text = withoutNames(shown);
  const lines = readLines(text);
  if (lines[lineAt(lines, index)].kind !== "words") return { shown, selection: caretAt(index) };
  let at = index;
  const cut: InlineSpan[] = [];
  // From the inside out.
  for (const span of spansAround(text, index).reverse()) {
    const { start, open, close, end } = span;
    if (at <= start || at >= end) continue;
    if (open === close) return applyChanges(shown, withoutMarks(span), caretAt(at));
    if (!text.slice(at, close).trim()) at = end;
    else if (!text.slice(open, at).trim()) at = start;
    else cut.push(span);
  }
  if (cut.length === 0) return { shown, selection: caretAt(at) };
  const before = text.slice(0, at).trimEnd().length;
  const after = text.length - text.slice(at).trimStart().length;
  let next = splice(shown, before, after, "");
  let caret = before;
  for (const { close, end } of cut) {
    next = splice(next, caret, caret, partOf(shown, { start: close, end }));
    caret += end - close;
  }
  for (const { start, open } of cut) {
    next = splice(next, caret, caret, partOf(shown, { start, end: open }));
  }
  return { shown: next, selection: caretAt(caret) };
}

/** Whether an `@` at the cursor can ask for somebody. In code it is a sign like any other. */
export function takesMention(shown: ShownText, selection: TextSelection): boolean {
  if (selection.start !== selection.end) return false;
  const lines = readLines(withoutNames(shown));
  const { kind } = lines[lineAt(lines, selection.start)];
  return kind !== "code" && !formatsAt(shown, selection).has("code");
}
