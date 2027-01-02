export type Align = "left" | "center" | "right" | null;
export type Column = { id: string; align: Align };
/** The text of a cell stands under the id of its column, as a person types it. */
export type Row = { id: string; cells: Readonly<Record<string, string>> };

/** A table while it is edited. Ids stay with a row or a column wherever it goes. The first row is the head. */
export type Table = { columns: readonly Column[]; rows: readonly Row[] };

let made = 0;
const newId = () => `new${(made += 1)}`;
// The web editor writes the left side out as well.
const newColumn = (): Column => ({ id: newId(), align: "left" });

export function cellOf(row: Row, columnId: string): string {
  return row.cells[columnId] ?? "";
}

export function emptyTable(columns: number, rows: number): Table {
  return {
    columns: Array.from({ length: columns }, () => newColumn()),
    rows: Array.from({ length: rows }, () => ({ id: newId(), cells: {} })),
  };
}

function inserted<Item>(items: readonly Item[], index: number, item: Item): Item[] {
  return [...items.slice(0, index), item, ...items.slice(index)];
}

function moved<Item>(items: readonly Item[], from: number, to: number): readonly Item[] {
  if (to < 0 || to >= items.length) return items;
  return inserted(
    items.filter((_, i) => i !== from),
    to,
    items[from],
  );
}

export function addRow(table: Table, index: number): Table {
  return { ...table, rows: inserted(table.rows, index, { id: newId(), cells: {} }) };
}

export function addColumn(table: Table, index: number): Table {
  return { ...table, columns: inserted(table.columns, index, newColumn()) };
}

export function removeRow(table: Table, index: number): Table {
  return { ...table, rows: table.rows.filter((_, i) => i !== index) };
}

export function removeColumn(table: Table, index: number): Table {
  return { ...table, columns: table.columns.filter((_, i) => i !== index) };
}

export function moveRow(table: Table, from: number, to: number): Table {
  return { ...table, rows: moved(table.rows, from, to) };
}

export function moveColumn(table: Table, from: number, to: number): Table {
  return { ...table, columns: moved(table.columns, from, to) };
}

export function alignColumn(table: Table, index: number, align: Align): Table {
  return {
    ...table,
    columns: table.columns.map((column, i) => (i === index ? { ...column, align } : column)),
  };
}

export function setCell(table: Table, row: number, columnId: string, text: string): Table {
  return {
    ...table,
    rows: table.rows.map((item, i) =>
      i === row ? { ...item, cells: { ...item.cells, [columnId]: text } } : item,
    ),
  };
}

export function isRowEmpty({ columns }: Table, row: Row): boolean {
  return columns.every((column) => !cellOf(row, column.id).trim());
}

export function isColumnEmpty({ rows }: Table, column: Column): boolean {
  return rows.every((row) => !cellOf(row, column.id).trim());
}

export function sameTable(a: Table, b: Table): boolean {
  return (
    a.columns.length === b.columns.length &&
    a.rows.length === b.rows.length &&
    a.columns.every(({ id, align }, i) => id === b.columns[i].id && align === b.columns[i].align) &&
    a.rows.every(
      (row, i) =>
        row.id === b.rows[i].id &&
        a.columns.every(({ id }) => cellOf(row, id) === cellOf(b.rows[i], id)),
    )
  );
}
