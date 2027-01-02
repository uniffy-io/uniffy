import {
  contentColumn,
  headingMark,
  lineAt,
  readLines,
  widthOf,
  type ItemMark,
  type Line,
} from "@shared/editor/listLines";
import { applyChanges, caretAt, type Change } from "@shared/editor/textChanges";
import {
  splice,
  withoutNames,
  type ShownEdit,
  type ShownText,
  type TextSelection,
} from "@shared/mentions/shownText";

/** What becomes of a line. Lines without a plan only follow the ones above them. */
type Plan = { depth: number; box?: string } | "fresh" | "gone";

/** An item of the new list whose children can still follow. */
type Open = {
  depth: number;
  column: number;
  content: number;
  /** How far its words moved to the right. */
  shift: number;
  moved: boolean;
  item: ItemMark;
  /** All items of its list have one number, so a further one gets it too. */
  repeats: boolean;
};

/** The mark of a new item right below its sibling. */
function nextItem({ item: { sign, number, gap }, repeats }: Open): ItemMark {
  if (number === null) return { sign, number, gap: gap || " ", box: "" };
  const next = repeats ? number : number + 1;
  return { sign: `${next}${sign.at(-1)}`, number: next, gap: gap || " ", box: "" };
}

/** The items of lists that say "1." for each item, as some people write them. */
function repeatingItems(
  lines: readonly Line[],
  start: number,
  plans: ReadonlyMap<number, Plan>,
): Set<number> {
  const { list } = lines[start];
  const found = new Set<number>();
  const open: { items: number[]; numbers: Set<number | null> }[] = [];
  const close = (depth: number) => {
    for (const { items, numbers } of open.splice(depth)) {
      if (items.length > 1 && numbers.size === 1) items.forEach((i) => found.add(i));
    }
  };
  for (let i = start; i < lines.length && lines[i].list === list; i += 1) {
    const { item, depth } = lines[i];
    if (!item || plans.get(i) === "fresh") continue;
    close(depth + 1);
    open[depth] ??= { items: [], numbers: new Set() };
    open[depth].items.push(i);
    open[depth].numbers.add(item.number);
  }
  close(0);
  return found;
}

/**
 * The changes that bring a list in line with its plans: places and numbers from line `first` on.
 * A line keeps its own indent as long as it still belongs to the same item there, and a list that
 * repeats one number goes on with it unless it `counts`.
 */
function layOut(
  lines: readonly Line[],
  first: number,
  plans: ReadonlyMap<number, Plan>,
  { freshAt = 0, counts = false } = {},
): Change[] {
  const { list } = lines[first];
  let start = first;
  while (start > 0 && lines[start - 1].list === list) start -= 1;
  const repeating = counts ? new Set<number>() : repeatingItems(lines, start, plans);
  const changes: Change[] = [];
  const open: Open[] = [];
  // The same items at the levels they had before.
  const was: Open[] = [];
  // The item that the numbers go on from after the list was cut in two.
  let before: Open | undefined;
  for (let i = start; i < lines.length && lines[i].list === list; i += 1) {
    const line = lines[i];
    const plan = plans.get(i);
    const body = line.from + line.quote.length;
    const column = widthOf(line.indent);
    const indentTo = (to: number) => {
      if (to === column) return;
      const kept = line.indent.includes("\t") ? 0 : Math.min(to, column);
      changes.push({
        start: body + kept,
        end: body + line.indent.length,
        insert: " ".repeat(to - kept),
      });
    };
    if (plan === "gone") {
      before = open[0];
      open.length = 0;
      was.length = 0;
      continue;
    }
    if (!line.item) {
      const owner = was[line.depth];
      const belongs = owner && column >= owner.content - owner.shift;
      if (i >= first && line.kind !== "blank" && belongs && (owner.moved || owner.shift > 0)) {
        indentTo(Math.max(0, column + owner.shift));
      }
      continue;
    }
    const isFresh = plan === "fresh";
    const moved = typeof plan === "object" ? plan : null;
    const around = was[line.depth - 1];
    const depth = Math.min(moved?.depth ?? (around ? around.depth + 1 : 0), open.length);
    const parent = open[depth - 1];
    const base = parent?.content ?? 0;
    const sibling = open[depth] ?? (depth === 0 ? before : undefined);
    const along = column + (parent?.moved ? parent.shift : 0);
    const isOwn = i < first || (along >= base && along < base + 4);
    const to = (moved || isFresh) && open[depth] ? open[depth].column : isOwn ? along : base;
    let { item } = line;
    if (isFresh && sibling) item = { ...nextItem(sibling), box: item.box };
    else if (i >= first) {
      if (moved && sibling) {
        const { sign, number } = sibling.item;
        const step = sibling.repeats ? 0 : 1;
        item = { ...item, sign, number: number === null ? null : number + step };
      } else if (item.number !== null && !sibling && (moved || was[line.depth])) {
        item = { ...item, number: 1 };
      } else if (item.number !== null && sibling && sibling.item.number !== null) {
        const step = repeating.has(i) ? 0 : 1;
        item = { ...item, number: sibling.item.number + step };
      }
      if (moved?.box !== undefined) item = { ...item, box: moved.box };
      if (item.number !== null) item = { ...item, sign: `${item.number}${item.sign.at(-1)}` };
    }
    const content = contentColumn(to, item);
    const now: Open = {
      depth,
      column: to,
      content,
      shift: isFresh ? 0 : content - contentColumn(column, line.item),
      moved: moved !== null || parent?.moved === true,
      item,
      repeats: isFresh ? sibling?.repeats === true : repeating.has(i),
    };
    open.length = depth;
    open.push(now);
    was.length = line.depth;
    was.push(now);
    if (isFresh) {
      changes.push({
        start: freshAt,
        end: line.words,
        insert: `\n${line.quote}${" ".repeat(to)}${item.sign}${item.gap}${item.box}`,
      });
      continue;
    }
    if (i < first) continue;
    indentTo(to);
    const mark = body + line.indent.length;
    const { sign, gap, box } = line.item;
    if (item.sign !== sign) {
      const bothNumbers = item.number !== null && line.item.number !== null;
      const [was, now] = bothNumbers
        ? [String(line.item.number), String(item.number)]
        : [sign, item.sign];
      changes.push({ start: mark, end: mark + was.length, insert: now });
    }
    if (item.box !== box) {
      const at = mark + sign.length + gap.length;
      changes.push({ start: at, end: at + box.length, insert: item.box });
    }
  }
  return changes;
}

/** The items below `index` that stand inside of it. */
function endOfItem(lines: readonly Line[], index: number): number {
  const { list, depth } = lines[index];
  let end = index;
  while (lines[end + 1]?.list === list && lines[end + 1].depth > depth) end += 1;
  return end;
}

function isFilled(line: Line | undefined, quote: string): boolean {
  return line !== undefined && line.quote.trim() === quote.trim() && line.kind !== "blank";
}

/** Words without a mark are a paragraph of their own only with an empty line around them. */
function withoutMark(lines: readonly Line[], index: number, isEmpty: boolean): Change[] {
  const line = lines[index];
  const body = line.from + line.quote.length;
  const space = `\n${line.quote}`;
  const changes: Change[] = [
    { start: body, end: line.words, insert: isFilled(lines[index - 1], line.quote) ? space : "" },
  ];
  const next = lines[index + 1];
  const needsSpace = isEmpty ? next !== undefined : next?.item?.number != null;
  if (isFilled(next, line.quote) && needsSpace) {
    changes.push({ start: line.to, end: line.to, insert: space, behind: true });
  }
  return [...changes, ...layOut(lines, index, new Map([[index, "gone"]]))];
}

/** The quote marks around the innermost one. */
function outerQuote(quote: string): string {
  const outer = quote.replace(/>[ \t]?$/, "");
  return outer.includes(">") ? outer : "";
}

/** Takes the innermost quote mark off a line. */
function withoutQuote(lines: readonly Line[], index: number): Change[] {
  const line = lines[index];
  const outer = outerQuote(line.quote);
  const space = isFilled(lines[index - 1], line.quote) ? `${outer.trimEnd()}\n` : "";
  return [{ start: line.from, end: line.from + line.quote.length, insert: space + outer }];
}

/** Takes the empty line of a quote out of it, and the ones above it along. */
function leaveQuote(lines: readonly Line[], index: number): Change[] {
  const line = lines[index];
  let above = index - 1;
  while (lines[above]?.kind === "blank" && lines[above].quote.trim() === line.quote.trim())
    above -= 1;
  if (!isFilled(lines[above], line.quote)) return withoutQuote(lines, index);
  const outer = outerQuote(line.quote);
  const insert = `\n${outer.trimEnd()}\n${outer}`;
  return [{ start: lines[above].to, end: line.from + line.quote.length, insert }];
}

/** The mark of the item whose words go on in a line. */
function itemAround(lines: readonly Line[], index: number): ItemMark | null {
  const { list, depth } = lines[index];
  if (list === 0 || depth < 0) return null;
  let first = index;
  while (!(lines[first].item && lines[first].depth === depth)) first -= 1;
  return lines[first].item;
}

/** Enter in a list, in code and on an empty line of a quote. Null anywhere else. */
export function pressEnter(shown: ShownText, at: number): ShownEdit | null {
  const text = withoutNames(shown);
  const lines = readLines(text);
  const index = lineAt(lines, at);
  const line = lines[index];
  if (at < line.words) return null;
  const space = /^[ \t]*/.exec(text.slice(at, line.to))?.[0].length ?? 0;

  const isInCode = line.kind === "code" && !(line.endsCode && at === line.to);
  const item = isInCode || line.kind === "blank" ? null : itemAround(lines, index);
  if (item) {
    const isEmpty = line.item && !text.slice(line.words, line.to).trim();
    if (isEmpty && line.depth > 0) return leaveLevel(shown, lines, index);
    if (isEmpty) return applyChanges(shown, withoutMark(lines, index, true), caretAt(line.to));
    const fresh: Line = {
      ...line,
      from: at,
      to: line.to,
      words: at + space,
      item: { ...item, box: item.box && "[ ] " },
    };
    const after = [...lines.slice(0, index + 1), fresh, ...lines.slice(index + 1)];
    const changes = layOut(after, index + 1, new Map([[index + 1, "fresh"]]), { freshAt: at });
    return applyChanges(shown, changes, caretAt(at + space));
  }
  if (line.kind === "blank" && line.quote) {
    return applyChanges(shown, leaveQuote(lines, index), caretAt(line.to));
  }
  if (!isInCode) return null;
  const column = widthOf(line.indent);
  const indent = line.item ? " ".repeat(contentColumn(column, line.item)) : line.indent;
  if (!line.quote && !indent) return null;
  const change = { start: at, end: at + space, insert: `\n${line.quote}${indent}` };
  return applyChanges(shown, [change], caretAt(at + space));
}

/** An empty item becomes the next one of the list around it. */
function leaveLevel(shown: ShownText, lines: readonly Line[], index: number): ShownEdit {
  const { depth } = lines[index];
  let parent = index - 1;
  while (!(lines[parent].item && lines[parent].depth < depth)) parent -= 1;
  const plans = new Map<number, Plan>();
  for (let i = index; i <= endOfItem(lines, index); i += 1) {
    if (lines[i].item) plans.set(i, { depth: lines[i].depth - 1 });
  }
  plans.set(index, { depth: depth - 1, box: lines[parent].item?.box && "[ ] " });
  return applyChanges(shown, layOut(lines, index, plans), caretAt(lines[index].words));
}

const WORD = /^[\p{L}\p{N}]/u;

/**
 * The first letter behind a mark without a space, which a web editor takes off an empty item. Null
 * where the sign can be meant as one, as in "-5" or "1.5".
 */
export function spaceBehindMark(
  before: ShownText,
  typed: ShownText,
  at: number,
  insert: string,
): ShownEdit | null {
  const lines = readLines(withoutNames(before));
  const index = lineAt(lines, at);
  const { item, list, to } = lines[index];
  if (!item || at !== to || !WORD.test(insert)) return null;
  const { box, gap, number } = item;
  const isBare = box ? box.endsWith("]") : gap === "";
  const goesOn = lines[index - 1]?.list === list && (number === null || !/^\d/.test(insert));
  if (!isBare || !(box || goesOn)) return null;
  const end = at + insert.length + 1;
  return { shown: splice(typed, at, at, " "), selection: caretAt(end) };
}

/** Backspace right behind the mark of an item or a quote. Null anywhere else. */
export function pressBackspace(shown: ShownText, at: number): ShownEdit | null {
  const lines = readLines(withoutNames(shown));
  const index = lineAt(lines, at);
  const line = lines[index];
  if (line.kind === "code") return null;
  if (line.item) {
    if (at !== line.words) return null;
    return applyChanges(shown, withoutMark(lines, index, at === line.to), caretAt(at));
  }
  if (!line.quote || at !== line.from + line.quote.length) return null;
  return applyChanges(shown, withoutQuote(lines, index), caretAt(at));
}

/** First and last line of a selection. */
function linesIn(lines: readonly Line[], { start, end }: TextSelection): [number, number] {
  const first = lineAt(lines, start);
  const last = lineAt(lines, end);
  // A selection that ends in front of a line does not hold it.
  return [first, last > first && end === lines[last].from ? last - 1 : last];
}

/** The first item that moves with a selection, null when it cannot go there. */
function firstMoved(lines: readonly Line[], line: number, by: 1 | -1): number | null {
  const { list, depth } = lines[line];
  if (list === 0) return null;
  let first = line;
  while (!lines[first].item || lines[first].depth > depth) first -= 1;
  if (by === -1) return lines[first].depth > 0 ? first : null;
  let sibling = first - 1;
  while (
    lines[sibling]?.list === list &&
    !(lines[sibling].item && lines[sibling].depth <= lines[first].depth)
  )
    sibling -= 1;
  const hasSibling = lines[sibling]?.list === list && lines[sibling].depth === lines[first].depth;
  return hasSibling ? first : null;
}

/** Moves the items of a selection one level in or out, with all that stands in them. */
export function moveItems(
  shown: ShownText,
  selection: TextSelection,
  by: 1 | -1,
): ShownEdit | null {
  const lines = readLines(withoutNames(shown));
  const [from, to] = linesIn(lines, selection);
  const first = firstMoved(lines, from, by);
  if (first === null) return null;
  const plans = new Map<number, Plan>();
  let last = to;
  for (let i = first; i <= last && lines[i].list === lines[first].list; i += 1) {
    last = Math.max(last, endOfItem(lines, i));
    if (lines[i].item) plans.set(i, { depth: Math.max(0, lines[i].depth + by) });
  }
  return applyChanges(shown, layOut(lines, first, plans), selection);
}

export type LineStyle = "bullet" | "number" | "box" | "done" | "quote" | `h${number}`;

function stylesOf(text: string, line: Line): LineStyle[] {
  const styles: LineStyle[] = line.quote ? ["quote"] : [];
  const heading = headingMark(text, line);
  if (heading) styles.push(`h${heading.trimEnd().length}`);
  if (line.item?.box) styles.push(/x/i.test(line.item.box) ? "done" : "box");
  else if (line.item) styles.push(line.item.number === null ? "bullet" : "number");
  return styles;
}

export type LinesState = {
  /** What all of the lines are. */
  styles: LineStyle[];
  /** Whether they can go one level in, and one out. */
  canGoIn: boolean;
  canGoOut: boolean;
};

export function linesStateAt(shown: ShownText, selection: TextSelection): LinesState {
  const text = withoutNames(shown);
  const lines = readLines(text);
  const [first, last] = linesIn(lines, selection);
  const filled = lines.slice(first, last + 1).filter((line) => line.kind === "words");
  const all = (filled.length > 0 ? filled : [lines[first]]).map((line) => stylesOf(text, line));
  return {
    styles: all[0].filter((style) => all.every((styles) => styles.includes(style))),
    canGoIn: firstMoved(lines, first, 1) !== null,
    canGoOut: firstMoved(lines, first, -1) !== null,
  };
}

const SIGNS: Partial<Record<LineStyle, string>> = {
  bullet: "- ",
  box: "- [ ] ",
  done: "- [x] ",
};

/** Gives the lines of a selection a style, or takes it off when all of them have it. */
export function toggleLines(
  shown: ShownText,
  selection: TextSelection,
  style: LineStyle,
): ShownEdit {
  const isOn = linesStateAt(shown, selection).styles.includes(style);
  const [firstLine, lastLine] = linesIn(readLines(withoutNames(shown)), selection);
  const isOne = firstLine === lastLine;
  let edit: ShownEdit = { shown, selection };
  const change = (changes: readonly Change[]) => {
    edit = applyChanges(edit.shown, changes, edit.selection);
  };
  // From the last line up, so a line that is added above does not move the next one.
  for (let index = lastLine; index >= firstLine; index -= 1) {
    const text = withoutNames(edit.shown);
    const lines = readLines(text);
    const line = lines[index];
    if (line.kind === "code" || (line.kind === "blank" && !isOne)) continue;
    const body = line.from + line.quote.length;
    const heading = headingMark(text, line).length;
    if (style === "quote") {
      if (isOn) change(withoutQuote(lines, index));
      else change([{ start: line.from, end: line.from, insert: "> " }]);
    } else if (isOn && line.item) {
      change(withoutMark(lines, index, line.words === line.to));
    } else if (isOn) {
      change([{ start: line.words, end: line.words + heading, insert: "" }]);
    } else if (style.startsWith("h")) {
      const sign = `${"#".repeat(Number(style.slice(1)))} `;
      change([{ start: body, end: line.words + heading, insert: sign }]);
    } else {
      const sign = SIGNS[style] ?? `${numberAfter(lines, index)}. `;
      const start = body + line.indent.length;
      change([{ start, end: line.words + heading, insert: sign }]);
    }
  }
  if (style === "number" && !isOn) {
    const lines = readLines(withoutNames(edit.shown));
    if (lines[firstLine].list > 0) change(layOut(lines, firstLine, new Map(), { counts: true }));
  }
  return edit;
}

/** The number for a line that joins the list right above it, or begins one. */
function numberAfter(lines: readonly Line[], index: number): number {
  const column = widthOf(lines[index].indent);
  const above = lines[index - 1];
  if (!above?.item || above.item.number === null || widthOf(above.indent) !== column) return 1;
  return above.item.number + 1;
}
