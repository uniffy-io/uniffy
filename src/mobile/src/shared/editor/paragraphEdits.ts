import { isClosed } from "@shared/editor/closedBlocks";
import { headingMark, isRule, lineAt, readLines, type Line } from "@shared/editor/listLines";
import { applyChanges, caretAt, type Change } from "@shared/editor/textChanges";
import { withoutNames, type ShownEdit, type ShownText } from "@shared/mentions/shownText";

/** Lines of a table or a formula that a person writes by hand. They stand right below each other. */
const TABLE_ROW = /^\|/;
const FORMULA_MARK = /^\$\$[ \t]*$/;
const BULLET = /^[-*+]/;

const wordsOf = (text: string, { words, to }: Line) => text.slice(words, to);

/** The empty line between two paragraphs of a quote, or of none. */
const emptyLine = (quote: string) => `\n${quote.trimEnd()}`;

const isFilled = (line: Line | undefined): line is Line =>
  line !== undefined && line.kind !== "blank";

const depthOf = (quote: string) => quote.split(">").length;
const isInQuote = (line: Line | undefined, { quote }: Line) =>
  line !== undefined && depthOf(line.quote) === depthOf(quote);

/** What keeps the words below an empty line a paragraph of their own. */
function spaceBelow(lines: readonly Line[], index: number): string {
  const next = lines[index + 1];
  return isFilled(next) && isInQuote(next, lines[index]) ? emptyLine(lines[index].quote) : "";
}

/**
 * Enter in words. A single line break is a space to a reader of Markdown, so the next paragraph
 * goes behind an empty line, as the web editor writes it. Null where a line break is all it takes.
 */
export function startParagraph(shown: ShownText, at: number): ShownEdit | null {
  const text = withoutNames(shown);
  const lines = readLines(text);
  const index = lineAt(lines, at);
  const line = lines[index];
  const { quote, kind, item, to } = line;
  if (item || kind === "blank" || (kind === "code" && !(line.endsCode && at === to))) return null;
  const words = wordsOf(text, line);
  if (TABLE_ROW.test(words) || FORMULA_MARK.test(words)) return null;

  const body = line.from + quote.length;
  const start = Math.max(at, body);
  const between = `${emptyLine(quote)}\n${quote}`;
  const rest = text.slice(start, to);
  if (!rest.trim()) {
    const below = spaceBelow(lines, index);
    return {
      ...applyChanges(shown, [{ start, end: to, insert: between + below }], caretAt(at)),
      selection: caretAt(start + between.length),
    };
  }
  const heading = headingMark(text, line);
  if (heading && at <= line.words + heading.length) {
    // The heading moves down with the cursor, and the new paragraph is above it.
    return applyChanges(shown, [{ start: body, end: body, insert: between }], caretAt(start));
  }
  const end = start + rest.length - rest.trimStart().length;
  return applyChanges(shown, [{ start, end, insert: between + heading }], caretAt(end));
}

/** Whether words and the block above, or the one behind the cursor, would tear each other. */
function standsApart(shown: ShownText, text: string, above: Line, at: number): boolean {
  const words = wordsOf(text, above);
  return (
    above.kind === "code" ||
    TABLE_ROW.test(words) ||
    FORMULA_MARK.test(words) ||
    shown.pieces.some((piece) => isClosed(piece) && (piece.end === above.to || piece.start === at))
  );
}

/**
 * Backspace at the start of a paragraph joins it with the one above in one press. Null where the
 * key alone does it.
 */
export function joinParagraph(shown: ShownText, at: number): ShownEdit | null {
  const text = withoutNames(shown);
  const lines = readLines(text);
  const index = lineAt(lines, at);
  const line = lines[index];
  const { quote } = line;
  const heading = headingMark(text, line);
  if (heading && at === line.words + heading.length) {
    // One level up, as on the web, and plain words at the end.
    const mark = heading.startsWith("##") ? "#" : heading;
    const change = { start: line.words, end: line.words + mark.length, insert: "" };
    return applyChanges(shown, [change], caretAt(at));
  }
  if (at !== line.from + quote.length || line.item || line.kind === "code") return null;

  let first = index - 1;
  while (lines[first]?.kind === "blank" && (!quote || isInQuote(lines[first], line))) first -= 1;
  const above = lines[first];
  if (!isFilled(above) || (quote && !isInQuote(above, line))) return null;
  const breaks = index - first;
  const isEmpty = line.to === at;
  const below = isEmpty ? spaceBelow(lines, index) : "";
  // Several empty lines go one by one.
  if (!quote && (breaks > 2 || (breaks === 1 && !below))) return null;

  // A break that keeps two blocks apart stays, and the cursor steps over it.
  const staysApart = isEmpty ? breaks === 1 && below : standsApart(shown, text, above, at);
  if (staysApart) return { shown, selection: caretAt(above.to) };
  if (!isEmpty && !above.item && isRule(wordsOf(text, above))) {
    return applyChanges(shown, [{ start: above.from, end: line.from, insert: "" }], caretAt(at));
  }
  const change = { start: above.to, end: at + heading.length, insert: below };
  return { ...applyChanges(shown, [change], caretAt(at)), selection: caretAt(above.to) };
}

/** Whether what begins right below a line is one block with it. */
function goesOn(text: string, above: Line, insert: string): boolean {
  const words = wordsOf(text, above);
  if (TABLE_ROW.test(words)) return TABLE_ROW.test(insert);
  return FORMULA_MARK.test(words) || (above.list > 0 && BULLET.test(insert));
}

/**
 * The first letters on an empty line, which are a paragraph of their own, also when other words
 * stand right above or below. Null when they stand apart already.
 */
export function standApart(typed: ShownText, at: number, insert: string): ShownEdit | null {
  const text = withoutNames(typed);
  const lines = readLines(text);
  const index = lineAt(lines, at);
  const line = lines[index];
  const { quote, kind, from, to } = line;
  const isFirst = insert.trim() !== "" && text.slice(from + quote.length, to) === insert;
  if (!isFirst || kind !== "words") return null;

  const changes: Change[] = [];
  const above = lines[index - 1];
  if (above?.kind === "words" && isInQuote(above, line) && !goesOn(text, above, insert)) {
    changes.push({ start: from, end: from, insert: `${quote.trimEnd()}\n` });
  }
  const below = lines[index + 1]?.kind === "words" ? spaceBelow(lines, index) : "";
  if (below) changes.push({ start: to, end: to, insert: below, behind: true });
  return changes.length > 0 ? applyChanges(typed, changes, caretAt(at)) : null;
}
