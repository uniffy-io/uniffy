/** Marks inside of a line, read without changing a letter, so places stay those of the input. */
export type InlineFormat = "bold" | "italic" | "strike" | "highlight" | "code";

/** Words between two marks. `start` and `end` hold the marks, `open` and `close` the words. */
export type InlineSpan = {
  format: InlineFormat;
  start: number;
  open: number;
  close: number;
  end: number;
};

export type InlineSegment = {
  start: number;
  end: number;
  text: string;
  /** What the words are, from the outside in. Empty for plain words. */
  formats: readonly InlineFormat[];
  /** The span a mark belongs to, null for words. */
  mark: InlineSpan | null;
};

// A pair without words counts as well, since a button puts one around the cursor. The closing mark
// is the last of its run, so bold words can end with italic ones.
const INLINE_RE = new RegExp(
  [
    "(`)[^`\\n]*`",
    "(\\*\\*\\*)(?!\\s)[^\\n]*?(?<!\\s)\\*\\*\\*(?!\\*)",
    "(\\*\\*)(?!\\s)[^\\n]*?(?<!\\s)\\*\\*(?!\\*)",
    "(?<![\\p{L}\\p{N}_])(__)(?![\\s_])[^\\n]*?(?<!\\s)__(?![\\p{L}\\p{N}_])",
    "(~~)(?!\\s)[^\\n]*?(?<!\\s)~~",
    "(<mark>)[^\\n]*?</mark>",
    "(\\*)(?!\\s)(?:[^*\\n]|\\*\\*[^*\\n]+?\\*\\*)*?(?<!\\s)\\*(?!\\*)",
    "(?<![\\p{L}\\p{N}_])(_)(?![\\s_])(?:[^_\\n]|__[^_\\n]+?__)*?(?<!\\s)_(?![\\p{L}\\p{N}_])",
  ].join("|"),
  "gu",
);

const FORMAT_OF: Readonly<Record<string, InlineFormat>> = {
  "`": "code",
  "**": "bold",
  __: "bold",
  "~~": "strike",
  "<mark>": "highlight",
  "*": "italic",
  _: "italic",
};

function readSpans(text: string, offset: number, spans: InlineSpan[]): void {
  for (const match of text.matchAll(INLINE_RE)) {
    const mark = match.slice(1).find(Boolean) ?? "";
    const start = offset + match.index;
    const end = start + match[0].length;
    if (mark === "***") {
      spans.push({ format: "bold", start, open: start + 2, close: end - 2, end });
      spans.push({
        format: "italic",
        start: start + 2,
        open: start + 3,
        close: end - 3,
        end: end - 2,
      });
    } else {
      const closing = mark === "<mark>" ? "</mark>".length : mark.length;
      const format = FORMAT_OF[mark];
      spans.push({ format, start, open: start + mark.length, close: end - closing, end });
    }
    const { format, open, close } = spans[spans.length - 1];
    if (format !== "code") readSpans(text.slice(open - offset, close - offset), open, spans);
  }
}

/** All spans of a line, one around another before it. */
export function inlineSpans(line: string, offset = 0): InlineSpan[] {
  const spans: InlineSpan[] = [];
  readSpans(line, offset, spans);
  return spans;
}

/** The line cut where its look changes. */
export function tokenizeLine(line: string): InlineSegment[] {
  const spans = inlineSpans(line);
  const cuts = new Set([0, line.length]);
  for (const { start, open, close, end } of spans)
    [start, open, close, end].forEach((at) => cuts.add(at));
  const places = [...cuts].sort((a, b) => a - b);
  return places.slice(1).map((end, i) => {
    const start = places[i];
    const around = spans.filter((span) => span.start <= start && span.end >= end);
    const mark = around.find((span) => end <= span.open || start >= span.close) ?? null;
    return {
      start,
      end,
      text: line.slice(start, end),
      formats: around
        .filter((span) => span.open <= start && span.close >= end)
        .map(({ format }) => format),
      mark,
    };
  });
}
