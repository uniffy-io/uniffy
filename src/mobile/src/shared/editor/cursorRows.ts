import type { TextStyle } from "react-native";
import type { Span } from "@shared/editor/looks";
import { lineStartOf } from "@shared/lib/lineStart";

/** A cursor in the shown text. */
export type ShownCursor = { key: string; anchor: number; head: number; color: string };

/** What decides how wide letters are, and the selection behind them. */
export type Run = {
  text: string;
  look: Pick<TextStyle, "fontWeight" | "fontStyle" | "fontFamily">;
  fill?: string;
};

/** Lines of the text that are measured together. A line with a cursor is a row of its own. */
export type CursorRow = { from: number; runs: Run[]; cursors: { key: string; at: number }[] };

// An edit measures the rows it changes, so a long text is cut into many.
const ROW_LINES = 40;
/** Gives an empty line its height. */
const NO_LETTER = "\u200B";

const sameLook = (a: Run, b: Run) =>
  a.fill === b.fill &&
  a.look.fontWeight === b.look.fontWeight &&
  a.look.fontStyle === b.look.fontStyle &&
  a.look.fontFamily === b.look.fontFamily;

function addRun(runs: Run[], run: Run): void {
  const last = runs.at(-1);
  if (last && sameLook(last, run)) last.text += run.text;
  else runs.push({ ...run });
}

/** Walks through the spans from the front to the back. */
function createRunReader(spans: readonly Span[], cursors: readonly ShownCursor[]) {
  const fills = cursors
    .filter(({ anchor, head }) => anchor !== head)
    .map(({ anchor, head, color }) => ({
      from: Math.min(anchor, head),
      to: Math.max(anchor, head),
      color,
    }));
  const edges = fills.flatMap(({ from, to }) => [from, to]);
  let next = 0;
  let spanStart = 0;
  return (from: number, to: number): Run[] => {
    const runs: Run[] = [];
    let at = from;
    while (at < to && next < spans.length) {
      const { text, style } = spans[next];
      const spanEnd = spanStart + text.length;
      if (spanEnd <= at) {
        spanStart = spanEnd;
        next += 1;
        continue;
      }
      const place = at;
      const end = Math.min(to, spanEnd, ...edges.filter((edge) => edge > place));
      addRun(runs, {
        text: text.slice(at - spanStart, end - spanStart),
        look: {
          fontWeight: style.fontWeight,
          fontStyle: style.fontStyle,
          fontFamily: style.fontFamily,
        },
        fill: fills.findLast((fill) => fill.from <= place && fill.to > place)?.color,
      });
      at = end;
    }
    const last = runs.at(-1);
    if (!last) return [{ text: NO_LETTER, look: {} }];
    if (last.text.endsWith("\n")) last.text += NO_LETTER;
    return runs;
  };
}

/** The rows of a text down to the last cursor. Together they are as tall as the text is there. */
export function cursorRows(
  text: string,
  spans: readonly Span[],
  cursors: readonly ShownCursor[],
): CursorRow[] {
  const rows: CursorRow[] = [];
  const read = createRunReader(spans, cursors);
  const heads = [...cursors].sort((a, b) => a.head - b.head);
  const last = Math.max(-1, ...cursors.flatMap(({ anchor, head }) => [anchor, head]));
  let from = 0;
  let next = 0;
  while (from <= last) {
    const nextLine = next < heads.length ? lineStartOf(text, heads[next].head) : Infinity;
    const isCursorLine = nextLine === from;
    let to = text.indexOf("\n", from);
    for (let lines = 1; !isCursorLine && lines < ROW_LINES && to >= 0; lines += 1) {
      if (to + 1 >= nextLine || to >= last) break;
      to = text.indexOf("\n", to + 1);
    }
    if (to < 0) to = text.length;
    const inRow: CursorRow["cursors"] = [];
    while (next < heads.length && heads[next].head <= to) {
      inRow.push({ key: heads[next].key, at: heads[next].head - from });
      next += 1;
    }
    rows.push({ from, runs: read(from, to), cursors: inRow });
    from = to + 1;
  }
  return rows;
}

export function sameRuns(a: readonly Run[], b: readonly Run[]): boolean {
  return (
    a.length === b.length && a.every((run, i) => run.text === b[i].text && sameLook(run, b[i]))
  );
}

/** The runs from one letter of a row up to another one. */
export function sliceRuns(runs: readonly Run[], from: number, to: number): Run[] {
  const found: Run[] = [];
  let at = 0;
  for (const run of runs) {
    const text = run.text.slice(Math.max(0, from - at), Math.max(0, to - at));
    if (text) found.push({ ...run, text });
    at += run.text.length;
  }
  return found;
}

/** A line as the phone broke the text of a row. */
export type DrawnLine = { text: string; y: number; width: number; height: number };

/** The drawn line a letter stands in, and where that line begins. */
export function lineOf(lines: readonly DrawnLine[], at: number): { line: number; from: number } {
  let from = 0;
  for (let line = 0; line < lines.length - 1; line += 1) {
    const end = from + lines[line].text.length;
    if (at < end) return { line, from };
    from = end;
  }
  return { line: Math.max(0, lines.length - 1), from };
}
