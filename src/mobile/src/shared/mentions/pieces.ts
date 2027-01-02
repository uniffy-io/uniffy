import { lineStartOf } from "@shared/lib/lineStart";

/** What a piece of source is to a person. A "newline" is a line break with a carriage return. */
export type PieceKind =
  | "mention"
  | "tag"
  | "video"
  | "audio"
  | "toc"
  | "mark"
  | "newline"
  | "picture"
  | "table"
  | "formula"
  | "fence"
  | "fenceEnd";

/** A part of the source that an editor shows under a short name. */
export type SourcePiece = {
  start: number;
  end: number;
  kind: PieceKind;
  /** Never empty, and a line break only for a "newline". */
  shown: string;
};

const OPEN = String.raw`(?:\\?\[){3}`;
const CLOSE = String.raw`(?:\\?\]){3}`;
const PIPE = String.raw`\\?\|`;

// A note can have the title "video" as well, and then its address follows.
export const CONTENTS_SOURCE = String.raw`${OPEN}toc(?:${PIPE}(?!urn:)([^[\]\n]*?))?${CLOSE}`;
// A file name can hold brackets, so the last three of a row end it.
export const MEDIA_SOURCE = String.raw`${OPEN}(video|audio)${PIPE}(?!urn:)([^[\]|\n]+?)(?:${PIPE}([^\n]*?))?${CLOSE}(?!\])`;
export const LABELLED_SOURCE = String.raw`${OPEN}([^[\]|]+?)${PIPE}([^\]]+?)${CLOSE}`;

export const DISPLAY_MATH_SOURCE = String.raw`\$\$[ \t]*\n([\s\S]*?)\n?[ \t]*\$\$[ \t]*(?=\n|$)`;
export const QUOTED_MATH_SOURCE = String.raw`\$\$[ \t]*((?:\n[ \t]*>[^\n]*)*?)\n[ \t]*>[ \t>]*\$\$[ \t]*(?=\n|$)`;

const CONTENTS = new RegExp(CONTENTS_SOURCE, "y");
const MEDIA = new RegExp(MEDIA_SOURCE, "y");
const LABELLED = new RegExp(LABELLED_SOURCE, "y");
const MARK = /<mark\s[^<>]*>/y;
const DISPLAY_MATH = new RegExp(DISPLAY_MATH_SOURCE, "y");
const QUOTED_MATH = new RegExp(QUOTED_MATH_SOURCE, "y");
const SHORT_MATH = /\$\$([^$`\n]+)\$\$[ \t]*(?=\r?\n|$)/y;
const PICTURE =
  /!\[((?:\\.|[^\]\\\n])*)\]\((?:<[^<>\n]*>|(?:\\.|[^\s()\\]|\([^\s()]*\))*)(?:[ \t]+"((?:\\.|[^"\\\n])*)")?[ \t]*\)(?:<!--uniffy:image-ratio=[\d.]+-->)?/y;

const SPECIAL = /[\\`[<!\r\n]/g;
const EMPTY_LINE = /\n[ \t]*\r?\n/;
const ESCAPED = /\\([!-/:-@[-`{-~])/g;

const FENCE = /(?:[ \t]|>|[-*+][ \t]|\d{1,9}[.)][ \t])*(`{3,}(?=[^`\n]*(?:\n|$))|~{3,})/y;
const LINE_MARKS = /(?:[ \t]|>|[-*+][ \t]|\d{1,9}[.)][ \t]|\[[ xX]\][ \t])*/y;
const DELIMITER_ROW = /^\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;
// What begins another block right below a table. All other lines are rows of it.
const AFTER_TABLE =
  /^ {0,3}(?:#{1,6}(?:[ \t]|$)|>|`{3}|~{3}|[-*+](?:[ \t]|$)|\d{1,9}[.)](?:[ \t]|$)|<[a-z/!]|([-*_])(?:[ \t]*\1){2,}[ \t]*$)/i;
const ITEM_MARK = /^(?:[ \t]*>)*([ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+)/;
const NAME_LENGTH = 40;
// A code span ends with its paragraph, and each of these begins another block.
const NEXT_BLOCK = /\n(?=[ \t]*(?:\r?\n|[-*+][ \t]|\d{1,9}[.)][ \t]|#{1,6}[ \t]|>|\||```|~~~|$))/g;

function matchAt(pattern: RegExp, source: string, at: number): RegExpExecArray | null {
  pattern.lastIndex = at;
  return pattern.exec(source);
}

function readable(text: string): string {
  return text.replace(ESCAPED, "$1").replace(/\s+/g, " ").trim();
}

/** An item can have the title "tag" as well. */
export function isTag(label: string, target: string): boolean {
  return label === "tag" && !target.startsWith("urn:");
}

function readReference(source: string, start: number): SourcePiece | null {
  const contents = matchAt(CONTENTS, source, start);
  if (contents) {
    return { start, end: start + contents[0].length, kind: "toc", shown: "Table of contents" };
  }
  const media = matchAt(MEDIA, source, start);
  if (media) {
    const kind = media[1] === "video" ? "video" : "audio";
    const shown = readable(media[3] ?? "") || (kind === "video" ? "Video" : "Audio");
    return { start, end: start + media[0].length, kind, shown };
  }
  const labelled = matchAt(LABELLED, source, start);
  if (!labelled || EMPTY_LINE.test(labelled[0])) return null;
  const [raw, label, target] = labelled;
  const end = start + raw.length;
  if (isTag(label, target)) {
    return { start, end, kind: "tag", shown: `#${readable(target) || "tag"}` };
  }
  return { start, end, kind: "mention", shown: `@${readable(label) || "mention"}` };
}

/** The mark that closes a fence. */
function closingFence(
  source: string,
  fence: string,
  from: number,
): { start: number; end: number } | null {
  const close = new RegExp(
    `\\n(?:[ \\t]|>)*(\\${fence[0]}{${fence.length},})[ \\t]*(?=\\r?\\n|$)`,
    "g",
  );
  const match = matchAt(close, source, from);
  if (!match) return null;
  const end = match.index + match[0].length;
  return { start: match.index + match[0].lastIndexOf(match[1]), end };
}

/** End of the code span that the run of backticks at `start` opens, or of the run alone. */
function endOfCodeSpan(source: string, start: number): number {
  let open = start;
  while (source[open] === "`") open += 1;
  const size = open - start;
  const limit = matchAt(NEXT_BLOCK, source, open)?.index ?? source.length;
  let at = source.indexOf("`", open);
  while (at !== -1 && at < limit) {
    let end = at;
    while (source[end] === "`") end += 1;
    if (end - at === size) return end;
    at = source.indexOf("`", end);
  }
  return open;
}

function addNewline(pieces: SourcePiece[], source: string, start: number): number {
  const end = source[start + 1] === "\n" ? start + 2 : start + 1;
  pieces.push({ start, end, kind: "newline", shown: "\n" });
  return end;
}

function addNewlines(pieces: SourcePiece[], source: string, from: number, to: number): void {
  for (let at = from; at < to; at += 1) {
    if (source[at] === "\r") at = addNewline(pieces, source, at) - 1;
  }
}

function lineEnd(source: string, at: number): number {
  const end = source.indexOf("\n", at);
  return end === -1 ? source.length : end;
}

function cellCount(row: string): number {
  const plain = row.replace(new RegExp(LABELLED_SOURCE, "g"), "").replace(/\\./g, "");
  return plain.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").length;
}

const count = (number: number, one: string) => `${number} ${one}${number === 1 ? "" : "s"}`;

/** Whether a line only goes on with the item or quote above it, where a table cannot begin. */
function goesOn(source: string, lineStart: number, marks: string): boolean {
  const quotes = marks.split(">").length;
  const column = marks.slice(marks.lastIndexOf(">") + 1).length;
  let end = lineStart - 1;
  while (end > 0) {
    const start = lineStartOf(source, end);
    const line = source.slice(start, end);
    if (!line.replace(/>/g, "").trim()) return false;
    if ((/^[ \t>]*/.exec(line)?.[0].split(">").length ?? 1) > quotes) return true;
    const item = ITEM_MARK.exec(line);
    if (item) return item[1].length > column;
    end = start - 1;
  }
  return false;
}

/** A table with its first cell at `start`, in a line that begins with `marks`. */
function readTable(source: string, marks: string, start: number): SourcePiece | null {
  const quotes = marks.split(">").length - 1;
  const inner = marks.slice(marks.lastIndexOf(">") + 1).length;
  const rowAt = (at: number): { text: string; end: number } | null => {
    if (at >= source.length) return null;
    const end = lineEnd(source, at);
    let text = source.slice(at, end).replace(/\r$/, "");
    for (let quote = 0; quote < quotes; quote += 1) {
      const mark = /^ {0,3}>/.exec(text);
      if (!mark) return null;
      text = text.slice(mark[0].length);
    }
    const margin = text.length - text.trimStart().length;
    // A line of a list item that stands further left ends the item.
    if (!text.trim() || (inner > 1 && margin < inner - (quotes > 0 ? 1 : 0))) return null;
    return { text: text.slice(Math.min(margin, inner)), end: at + lineLength(source, at, end) };
  };
  const headEnd = lineEnd(source, start);
  const head = source.slice(start, headEnd);
  const delimiter = head.includes("|") ? rowAt(headEnd + 1) : null;
  if (!delimiter || !delimiter.text.includes("|")) return null;
  const columns = cellCount(delimiter.text);
  if (!DELIMITER_ROW.test(delimiter.text.trim()) || cellCount(head) !== columns) return null;
  let { end } = delimiter;
  let rows = 0;
  for (let row = rowAt(lineEnd(source, end) + 1); row; row = rowAt(lineEnd(source, end) + 1)) {
    if (AFTER_TABLE.test(row.text)) break;
    rows += 1;
    end = row.end;
  }
  const shown = `Table, ${count(columns, "column")}, ${count(rows, "row")}`;
  return { start, end, kind: "table", shown };
}

function lineLength(source: string, start: number, end: number): number {
  return (source[end - 1] === "\r" ? end - 1 : end) - start;
}

function shortened(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > NAME_LENGTH ? `${line.slice(0, NAME_LENGTH).trimEnd()}...` : line;
}

function readFormula(source: string, marks: string, start: number): SourcePiece | null {
  const quoted = marks.includes(">");
  const formula =
    matchAt(quoted ? QUOTED_MATH : DISPLAY_MATH, source, start) ??
    matchAt(SHORT_MATH, source, start);
  if (!formula) return null;
  const words = shortened(quoted ? formula[1].replace(/^[ \t>]+/gm, "") : formula[1]);
  const shown = words ? `Formula: ${words}` : "Formula";
  return { start, end: start + formula[0].trimEnd().length, kind: "formula", shown };
}

function readPicture(source: string, start: number): SourcePiece | null {
  const picture = matchAt(PICTURE, source, start);
  if (!picture) return null;
  const [raw, description, caption] = picture;
  // Older documents hold the size of a picture in place of its description.
  const named = Number.isFinite(Number(description)) ? "" : description;
  const words = shortened(readable(caption || named));
  const shown = words ? `Picture: ${words}` : "Picture";
  return { start, end: start + raw.length, kind: "picture", shown };
}

/**
 * All pieces of a Markdown source in order. What stands in code is no piece. With `closes` also
 * the blocks it agrees to: pictures, tables, formulas and the marks around code.
 */
export function findPieces(
  source: string,
  closes?: (block: SourcePiece) => boolean,
): SourcePiece[] {
  const pieces: SourcePiece[] = [];
  let at = 0;
  let lineStart = true;
  const close = (block: SourcePiece | null): boolean => {
    if (!block || !closes?.(block)) return false;
    pieces.push(block);
    at = block.end;
    return true;
  };
  while (at < source.length) {
    if (lineStart) {
      lineStart = false;
      const fence = matchAt(FENCE, source, at);
      if (fence) {
        const open = at + fence[0].length;
        const openEnd = at + lineLength(source, at, lineEnd(source, at));
        const last = closingFence(source, fence[1], open);
        const end = last?.end ?? source.length;
        const start = open - fence[1].length;
        const whole = { start, end, kind: "formula", shown: "Formula" } as const;
        const words = last ? shortened(source.slice(openEnd, last.start)) : "";
        if (source.slice(open, openEnd).trim().toLowerCase() === "latex" && last) {
          if (close({ ...whole, shown: words ? `Formula: ${words}` : whole.shown })) continue;
        }
        const opening = source.slice(start, openEnd);
        if (last && closes?.({ start, end, kind: "fence", shown: opening })) {
          addNewlines(pieces, source, at, start);
          pieces.push({ start, end: openEnd, kind: "fence", shown: opening });
          addNewlines(pieces, source, openEnd, last.start);
          const mark = source.slice(last.start, last.end);
          pieces.push({ start: last.start, end: last.end, kind: "fenceEnd", shown: mark });
        } else addNewlines(pieces, source, at, end);
        at = end;
        continue;
      }
      if (closes) {
        const marks = matchAt(LINE_MARKS, source, at)?.[0] ?? "";
        const start = at + marks.length;
        if (close(readFormula(source, marks, start))) continue;
        const table = readTable(source, marks, start);
        if (table && !goesOn(source, at, marks) && close(table)) continue;
      }
    }
    SPECIAL.lastIndex = at;
    const special = SPECIAL.exec(source);
    if (!special) break;
    at = special.index;
    switch (source[at]) {
      case "\n":
        at += 1;
        lineStart = true;
        break;
      case "\r":
        at = addNewline(pieces, source, at);
        lineStart = true;
        break;
      case "`": {
        const end = endOfCodeSpan(source, at);
        addNewlines(pieces, source, at, end);
        at = end;
        break;
      }
      case "!":
        if (!closes || !close(readPicture(source, at))) at += 1;
        break;
      case "<": {
        const mark = matchAt(MARK, source, at);
        if (mark) {
          const end = at + mark[0].length;
          pieces.push({ start: at, end, kind: "mark", shown: "<mark>" });
          at = end;
        } else at += 1;
        break;
      }
      default: {
        const reference = readReference(source, at);
        if (reference) {
          pieces.push(reference);
          at = reference.end;
        } else
          at += source[at] === "\\" && source[at + 1] !== "\r" && source[at + 1] !== "\n" ? 2 : 1;
      }
    }
  }
  return pieces;
}

/** A mention in a source: where it stands, its stored name and its target. */
export type Reference = { start: number; end: number; label: string; urn: string };

/** All mentions of a source in order, none of those inside of code. */
export function referencesIn(source: string): Reference[] {
  return findPieces(source).flatMap(({ kind, start, end }) => {
    const parts = kind === "mention" ? matchAt(LABELLED, source, start) : null;
    return parts ? [{ start, end, label: readable(parts[1]), urn: parts[2].trim() }] : [];
  });
}
