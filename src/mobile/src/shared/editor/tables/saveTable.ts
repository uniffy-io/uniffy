import { mergeTables, withSameIds } from "@shared/editor/tables/mergeTables";
import type { Table } from "@shared/editor/tables/table";
import {
  readTable,
  tableAt,
  tableEdits,
  type SourceEdit,
  type SourceTable,
} from "@shared/editor/tables/tableSource";
import { fineDiff, transformIndex } from "@shared/lib/textDelta";

/** A table as it was when its sheet opened. */
export type OpenedTable = { source: string; place: SourceTable; table: Table };

export type SavedTable =
  | { edits: readonly SourceEdit[] }
  /** `gone`: others deleted the table. `clash`: they changed what was changed here. */
  | { refused: "gone" | "clash"; after: number };

export function openTable(source: string, index: number): OpenedTable | null {
  const place = tableAt(source, index);
  return place && { source, place, table: readTable(source, place) };
}

/** The changes of `source` that bring in what was edited since the table was opened. */
export function saveTable(opened: OpenedTable, edited: Table, source: string): SavedTable {
  const since = source === opened.source ? [] : fineDiff(opened.source, source);
  const rule = opened.place.lines[1];
  const index = transformIndex(rule.start, since, false);
  const place = tableAt(source, index);
  if (!place) return { refused: "gone", after: index };
  const current = withSameIds(opened.table, readTable(source, place));
  const known = new Set(opened.table.rows.map(({ id }) => id));
  if (!current.rows.some(({ id }) => known.has(id))) return { refused: "gone", after: index };
  const merged = mergeTables(opened.table, edited, current);
  if (!merged) return { refused: "clash", after: place.end };
  return { edits: tableEdits(source, place, current, merged) };
}
