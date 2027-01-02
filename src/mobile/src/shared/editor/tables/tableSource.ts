import { cellOf, type Align, type Column, type Row, type Table } from "@shared/editor/tables/table";
import { rangeOf, readBlocks, type Nodes } from "@shared/markdown/sourceBlocks";
import { findPieces } from "@shared/mentions/pieces";
import { BLANK } from "@shared/mentions/shownText";

type Range = { start: number; end: number };
/** One line of a table without the marks of a list or quote before it. */
type Line = Range & { lead: string; cells: Range[] };

/** A table as it stands in a source. */
export type SourceTable = Range & { lines: readonly Line[]; alignments: readonly Align[] };

/** A change of the source, in places of the source before it. */
export type SourceEdit = Range & { insert: string };

const ESCAPED_OR_PIPE = /\\[\\|]|\|/g;
const LINE_MARKS = /^(?:[ \t]*>)*[ \t]*/;

/** Pipes and marks inside of a reference belong to the reference. */
function blankReferences(source: string): string {
  let text = "";
  let at = 0;
  for (const { start, end, kind } of findPieces(source)) {
    if (kind === "mark" || kind === "newline") continue;
    text += source.slice(at, start) + source.slice(start, end).replace(/[^\n]/g, BLANK);
    at = end;
  }
  return text + source.slice(at);
}

function splitLine(text: string, lead: string, { start, end }: Range): Line {
  const pipes = [...text.slice(start, end).matchAll(ESCAPED_OR_PIPE)]
    .filter(([match]) => match === "|")
    .map((match) => start + match.index);
  const bounds = pipes[0] === start ? pipes : [start - 1, ...pipes];
  if (bounds.at(-1) !== end - 1 || bounds.length === 1) bounds.push(end);
  return {
    start,
    end,
    lead,
    cells: bounds.slice(1).map((bound, i) => ({ start: bounds[i] + 1, end: bound })),
  };
}

function findTables(nodes: Nodes): Extract<Nodes[number], { type: "table" }>[] {
  return nodes.flatMap((node) => {
    if (node.type === "table") return [node];
    return "children" in node ? findTables(node.children as Nodes) : [];
  });
}

/** All tables of a source, as the web editor and the reading page find them. */
export function tablesIn(source: string): SourceTable[] {
  const text = blankReferences(source);
  return findTables(readBlocks(text)).map((node) => {
    const [head, ...body] = node.children.map(rangeOf);
    const lineAt = (from: number): Range => {
      const lineEnd = text.indexOf("\n", from);
      const line = text.slice(from, lineEnd === -1 ? text.length : lineEnd);
      const marks = LINE_MARKS.exec(line)?.[0].length ?? 0;
      return { start: from + marks, end: from + line.trimEnd().length };
    };
    const ranges = [head, lineAt(text.indexOf("\n", head.end) + 1), ...body];
    const lines = ranges.map((range, i) =>
      splitLine(text, i === 0 ? "" : source.slice(ranges[i - 1].end, range.start), range),
    );
    return {
      start: head.start,
      end: ranges[ranges.length - 1].end,
      lines,
      alignments: Array.from({ length: node.children[0].children.length }, (_, i) => {
        return node.align?.[i] ?? null;
      }),
    };
  });
}

/** The table at a place of the source, its edges included. */
export function tableAt(source: string, index: number): SourceTable | null {
  return tablesIn(source).find(({ start, end }) => start <= index && index <= end) ?? null;
}

const typed = (raw: string) => raw.trim().replace(/\\\|/g, "|");

/** The text of a cell as a source. A plain pipe would begin the next cell, also inside of a mention. */
export function cellSource(text: string): string {
  return text
    .replace(/\s*[\r\n]+\s*/g, " ")
    .trim()
    .replace(ESCAPED_OR_PIPE, (match) => (match === "|" ? "\\|" : match));
}

export function readTable(source: string, { lines, alignments }: SourceTable): Table {
  const columns = alignments.map((align, i): Column => ({ id: `c${i}`, align }));
  const rows = [lines[0], ...lines.slice(2)].map(({ cells }, i): Row => ({
    id: `r${i}`,
    cells: Object.fromEntries(
      columns.map(({ id }, column) => {
        const cell = cells[column];
        return [id, cell ? typed(source.slice(cell.start, cell.end)) : ""];
      }),
    ),
  }));
  return { columns, rows };
}

function delimiter(align: Align, width: number): string {
  if (align === "center") return `:${"-".repeat(Math.max(1, width - 2))}:`;
  if (align === "right") return `${"-".repeat(Math.max(1, width - 1))}:`;
  return align === "left" ? `:${"-".repeat(Math.max(1, width - 1))}` : "-".repeat(width);
}

function padded(text: string, width: number, align: Align): string {
  const room = Math.max(0, width - text.length);
  if (align === "right") return " ".repeat(room) + text;
  const before = align === "center" ? Math.ceil(room / 2) : 0;
  return " ".repeat(before) + text + " ".repeat(room - before);
}

const NARROWEST = { left: 2, center: 3, right: 2 };

/** A whole table as the web editor writes it. */
export function writeTable({ columns, rows }: Table): string {
  const texts = rows.map((row) => columns.map(({ id }) => cellSource(cellOf(row, id))));
  const widths = columns.map(({ align }, i) =>
    Math.max(align ? NARROWEST[align] : 1, ...texts.map((row) => row[i].length)),
  );
  const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
  const [head, ...body] = texts.map((row) =>
    line(row.map((text, i) => padded(text, widths[i], columns[i].align))),
  );
  return [head, line(columns.map(({ align }, i) => delimiter(align, widths[i]))), ...body].join(
    "\n",
  );
}

/** The table cut into its cells, each with the pipe after it, and the starts of its lines. */
function tokensOf(source: string, lines: readonly Line[]): string[] {
  return lines.flatMap(({ start, end, lead, cells }) => [
    lead + source.slice(start, cells[0].start),
    ...cells.map((cell) => source.slice(cell.start, Math.min(cell.end + 1, end))),
  ]);
}

// A change of a longer stretch is written as one.
const MOST_STEPS = 4_000_000;

/** The same cells of both lists in order, by the longest run of them. */
function editsBetween(before: string[], after: string[], offset: number): SourceEdit[] {
  let head = 0;
  while (head < Math.min(before.length, after.length) && before[head] === after[head]) head += 1;
  let tail = 0;
  while (
    tail < Math.min(before.length, after.length) - head &&
    before[before.length - 1 - tail] === after[after.length - 1 - tail]
  ) {
    tail += 1;
  }
  const a = before.slice(head, before.length - tail);
  const b = after.slice(head, after.length - tail);
  if (a.length * b.length > MOST_STEPS) {
    const start = offset + before.slice(0, head).join("").length;
    return [{ start, end: start + a.join("").length, insert: b.join("") }];
  }
  const width = b.length + 1;
  const common = new Uint16Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      common[i * width + j] =
        a[i] === b[j]
          ? common[(i + 1) * width + j + 1] + 1
          : Math.max(common[(i + 1) * width + j], common[i * width + j + 1]);
    }
  }
  const edits: SourceEdit[] = [];
  let at = offset + before.slice(0, head).join("").length;
  let open: SourceEdit | null = null;
  const change = (removed: string, insert: string) => {
    if (!open) edits.push((open = { start: at, end: at, insert: "" }));
    open.end += removed.length;
    open.insert += insert;
    at += removed.length;
  };
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      at += a[i].length;
      open = null;
      i += 1;
      j += 1;
    } else if (
      j === b.length ||
      (i < a.length && common[(i + 1) * width + j] >= common[i * width + j + 1])
    ) {
      change(a[i], "");
      i += 1;
    } else {
      change("", b[j]);
      j += 1;
    }
  }
  return edits;
}

/** An added row begins with its line break, and not behind the pipe of the next row. */
function asWholeLine(source: string, edit: SourceEdit): SourceEdit {
  const { start, end, insert } = edit;
  const lineBreak = insert.lastIndexOf("\n");
  const begin = insert.slice(lineBreak);
  const from = start - begin.length;
  if (start !== end || lineBreak <= 0 || source.slice(from, start) !== begin) return edit;
  return { start: from, end: from, insert: begin + insert.slice(0, lineBreak) };
}

/**
 * The changes that turn a table of the source into `next`. Rows and columns are known by the ids of
 * `current`, the same table as `readTable` gives it. What did not change keeps its letters.
 */
export function tableEdits(
  source: string,
  table: SourceTable,
  current: Table,
  next: Table,
): SourceEdit[] {
  const columnAt = new Map(current.columns.map(({ id }, i) => [id, i]));
  const rowAt = new Map(current.rows.map(({ id }, i) => [id, i]));
  const sameColumns =
    next.columns.length === current.columns.length &&
    next.columns.every(({ id }, i) => id === current.columns[i].id);
  const [head, rule, ...body] = table.lines;
  const rawOf = (line: Line | undefined, columnId: string) => {
    const cell = line?.cells[columnAt.get(columnId) ?? -1];
    return cell ? source.slice(cell.start, cell.end) : null;
  };
  const extrasOf = (line: Line | undefined) =>
    line?.cells.slice(current.columns.length).map(({ start, end }) => source.slice(start, end)) ??
    [];

  const tokens = (line: Line | undefined, cells: readonly string[], lead: string) => [
    `${lead}|`,
    ...[...cells, ...extrasOf(line)].map((cell) => `${cell}|`),
  ];
  const untouched = (line: Line, lead: string) => {
    const [first, ...cells] = tokensOf(source, [line]);
    return [lead + first.slice(line.lead.length), ...cells];
  };

  const rowTokens = next.rows.map((row, i) => {
    const index = rowAt.get(row.id);
    const line = index === undefined ? undefined : index === 0 ? head : body[index - 1];
    const lead = i === 0 ? "" : rule.lead;
    const old = index === undefined ? null : current.rows[index];
    const isSame = (id: string) => old !== null && cellOf(old, id) === cellOf(row, id);
    if (line && sameColumns && next.columns.every(({ id }) => isSame(id))) {
      return untouched(line, i === 0 || index === 0 ? lead : line.lead);
    }
    const cells = next.columns.map(({ id }) => {
      const raw = rawOf(line, id);
      if (raw !== null && isSame(id)) return raw;
      return ` ${cellSource(cellOf(row, id))} `.padEnd(raw?.length ?? 0);
    });
    return tokens(line, cells, i === 0 || !line || index === 0 ? lead : line.lead);
  });

  const sameRule =
    sameColumns && next.columns.every(({ align }, i) => align === current.columns[i].align);
  const ruleTokens = sameRule
    ? untouched(rule, rule.lead)
    : tokens(
        rule,
        next.columns.map(({ id, align }) => {
          const raw = rawOf(rule, id);
          const index = columnAt.get(id);
          if (raw !== null && index !== undefined && current.columns[index].align === align) {
            return raw;
          }
          return ` ${delimiter(align, Math.max(3, raw?.trim().length ?? 0))} `;
        }),
        rule.lead,
      );

  const [first, ...others] = rowTokens;
  return editsBetween(
    tokensOf(source, table.lines),
    [...first, ...ruleTokens, ...others.flat()],
    table.start,
  ).map((edit) => asWholeLine(source, edit));
}

/** Applies changes from the last one on, so the places of the others stay right. */
export function applyEdits(source: string, edits: readonly SourceEdit[]): string {
  return edits.reduceRight(
    (text, { start, end, insert }) => text.slice(0, start) + insert + text.slice(end),
    source,
  );
}
