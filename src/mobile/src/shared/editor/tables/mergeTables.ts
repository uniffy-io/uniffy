import { cellOf, type Column, type Row, type Table } from "@shared/editor/tables/table";

type Listed = { id: string };

/** Pairs what is left of both lists by its order, and by likeness where one has more than the other. */
function pairRest(
  before: readonly number[],
  after: readonly number[],
  likeness: (a: number, b: number) => number,
  pairs: Map<number, number>,
): void {
  let from = 0;
  for (const a of before) {
    let best = -1;
    let bestLikeness = 0;
    const last = before.length === after.length ? from : after.length - 1;
    for (let i = from; i <= last; i += 1) {
      const value = likeness(a, after[i]);
      if (value > bestLikeness) [best, bestLikeness] = [i, value];
    }
    if (best >= 0) {
      pairs.set(after[best], a);
      from = best + 1;
    } else if (before.length === after.length) from += 1;
  }
}

/** For each item of `after` the item of `before` it is, if it is one. */
function matchItems(
  before: readonly string[],
  after: readonly string[],
  likeness: (a: number, b: number) => number,
): Map<number, number> {
  const pairs = new Map<number, number>();
  const free = new Set(before.keys());
  const places = new Map<string, number[]>();
  before.forEach((text, i) => places.set(text, [...(places.get(text) ?? []), i]));
  // One that stayed where it was goes first, since empty rows all look the same.
  after.forEach((text, i) => {
    if (before[i] === text) {
      pairs.set(i, i);
      free.delete(i);
    }
  });
  after.forEach((text, i) => {
    if (pairs.has(i)) return;
    const place = places.get(text)?.find((a) => free.has(a));
    if (place === undefined) return;
    pairs.set(i, place);
    free.delete(place);
  });
  const rest = [...after.keys()].filter((i) => !pairs.has(i));
  pairRest([...free], rest, likeness, pairs);
  return pairs;
}

const sharedTexts = (a: readonly string[], b: readonly string[]) =>
  a.filter((text, i) => text !== "" && text === b[i]).length;

/** `theirs` with the ids of `base` for the rows and columns that are the same ones. */
export function withSameIds(base: Table, theirs: Table): Table {
  const columnTexts = ({ rows }: Table, { id }: Column) => rows.map((row) => cellOf(row, id));
  const baseColumns = base.columns.map((column) => columnTexts(base, column));
  const theirColumns = theirs.columns.map((column) => columnTexts(theirs, column));
  const sameCount = base.columns.length === theirs.columns.length;
  const columns = matchItems(
    baseColumns.map(([head]) => head),
    theirColumns.map(([head]) => head),
    (a, b) => {
      const shared = baseColumns[a].filter((text) => text && theirColumns[b].includes(text)).length;
      return shared + (sameCount && a === b ? 1 : 0);
    },
  );
  const columnId = (i: number) => {
    const match = columns.get(i);
    return match === undefined ? `their${i}` : base.columns[match].id;
  };
  const matched = [...columns].map(([their, own]) => [theirs.columns[their].id, own] as const);
  const baseRows = base.rows.map((row) =>
    matched.map(([, own]) => cellOf(row, base.columns[own].id)),
  );
  const theirRows = theirs.rows.map((row) => matched.map(([their]) => cellOf(row, their)));
  const rows = matchItems(
    baseRows.map((texts) => texts.join("\n")),
    theirRows.map((texts) => texts.join("\n")),
    (a, b) =>
      sharedTexts(baseRows[a], theirRows[b]) +
      (baseRows.length === theirRows.length && a === b ? 1 : 0),
  );
  return {
    columns: theirs.columns.map((column, i) => ({ ...column, id: columnId(i) })),
    rows: theirs.rows.map((row, i): Row => {
      const match = rows.get(i);
      return {
        id: match === undefined ? `their${i}` : base.rows[match].id,
        cells: Object.fromEntries(
          theirs.columns.map(({ id }, column) => [columnId(column), cellOf(row, id)]),
        ),
      };
    }),
  };
}

/** The order after the changes of two people, or null when both moved the same things. */
function mergeOrder<Item extends Listed>(
  base: readonly Item[],
  mine: readonly Item[],
  theirs: readonly Item[],
): string[] | null {
  const ids = (items: readonly Listed[]) => items.map(({ id }) => id);
  const [old, own, other] = [ids(base), ids(mine), ids(theirs)];
  const inAll = (id: string) => old.includes(id) && own.includes(id) && other.includes(id);
  const order = (list: string[]) => list.filter(inAll).join("\n");
  const iMoved = order(own) !== order(old);
  if (iMoved && order(other) !== order(old) && order(own) !== order(other)) return null;
  const [lead, second] = iMoved ? [own, other] : [other, own];
  const merged = lead.filter((id) => !old.includes(id) || second.includes(id));
  second.forEach((id, i) => {
    if (old.includes(id)) return;
    const before = second.slice(0, i).findLast((other) => merged.includes(other));
    merged.splice(before === undefined ? 0 : merged.indexOf(before) + 1, 0, id);
  });
  return merged;
}

/**
 * The table with the changes of both people, or null when one change would undo another. `theirs`
 * has the ids of `withSameIds`.
 */
export function mergeTables(base: Table, mine: Table, theirs: Table): Table | null {
  const columnIds = mergeOrder(base.columns, mine.columns, theirs.columns);
  const rowIds = mergeOrder(base.rows, mine.rows, theirs.rows);
  if (!columnIds?.length || !rowIds?.length) return null;

  const byId = <Item extends Listed>(items: readonly Item[]) =>
    new Map(items.map((item) => [item.id, item]));
  const columnsOf = [base, mine, theirs].map(({ columns }) => byId(columns));
  const rowsOf = [base, mine, theirs].map(({ rows }) => byId(rows));
  const allColumns = new Set(columnsOf.flatMap((columns) => [...columns.keys()]));
  const allRows = new Set(rowsOf.flatMap((rows) => [...rows.keys()]));

  const cells = new Map<string, Record<string, string>>();
  for (const rowId of allRows) {
    const texts: Record<string, string> = {};
    for (const columnId of allColumns) {
      const [old, own, other] = rowsOf.map((rows, i) => {
        const row = rows.get(rowId);
        return row && columnsOf[i].has(columnId) ? cellOf(row, columnId) : null;
      });
      const stays = rowIds.includes(rowId) && columnIds.includes(columnId);
      if (!stays) {
        // What one person took out must not hold words that the other one wrote.
        const written = [own, other].some((text) => text !== null && text !== (old ?? ""));
        if (written) return null;
        continue;
      }
      const before = old ?? "";
      const [a, b] = [own ?? before, other ?? before];
      if (a !== before && b !== before && a !== b) return null;
      texts[columnId] = a !== before ? a : b;
    }
    cells.set(rowId, texts);
  }

  return {
    columns: columnIds.map((id) => {
      const [old, own, other] = columnsOf.map((columns) => columns.get(id)?.align);
      const align = own !== undefined && own !== old ? own : other === undefined ? own : other;
      return { id, align: align ?? null };
    }),
    rows: rowIds.map((id) => ({ id, cells: cells.get(id) ?? {} })),
  };
}
