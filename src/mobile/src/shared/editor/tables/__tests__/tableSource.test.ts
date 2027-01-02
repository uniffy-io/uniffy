import { describe, expect, it } from "vitest";
import {
  addColumn,
  addRow,
  alignColumn,
  emptyTable,
  moveColumn,
  moveRow,
  removeColumn,
  removeRow,
  setCell,
  type Table,
} from "@shared/editor/tables/table";
import {
  applyEdits,
  readTable,
  tableAt,
  tableEdits,
  tablesIn,
  writeTable,
} from "@shared/editor/tables/tableSource";
import { parseMarkdown } from "@shared/markdown/parseMarkdown";

const BOB = "[[[Bob Smith|urn:uniffy:content:USER:ID-3]]]";
const BOB_CELL = "[[[Bob Smith\\|urn:uniffy:content:USER:ID-3]]]";

const NOTE = `Before.

| Name | Who   |  Sum |
| :--- | :---: | ---: |
| a\\|b | ${BOB_CELL} | **1** |
| [[[tag|x]]] | ${BOB} |  |

After.
`;

const textsOf = ({ columns, rows }: Table) =>
  rows.map((row) => columns.map(({ id }) => row.cells[id] ?? ""));

function edit(source: string, change: (table: Table) => Table): { text: string; edits: string[] } {
  const place = tablesIn(source)[0];
  const current = readTable(source, place);
  const edits = tableEdits(source, place, current, change(current));
  return {
    text: applyEdits(source, edits),
    edits: edits.map(({ start, end, insert }) => `${source.slice(start, end)}=>${insert}`),
  };
}

describe("a table of a source", () => {
  it("is read with the words of its cells, pipes as typed", () => {
    const table = readTable(NOTE, tablesIn(NOTE)[0]);
    expect(table.columns.map(({ align }) => align)).toEqual(["left", "center", "right"]);
    expect(textsOf(table)).toEqual([
      ["Name", "Who", "Sum"],
      ["a|b", BOB, "**1**"],
      ["[[[tag|x]]]", BOB, ""],
    ]);
  });

  it("is found at each of its places and not beside it", () => {
    const { start, end } = tablesIn(NOTE)[0];
    expect(tableAt(NOTE, start)).not.toBeNull();
    expect(tableAt(NOTE, end)).not.toBeNull();
    expect(tableAt(NOTE, start - 1)).toBeNull();
    expect(tablesIn("```\n| a |\n| - |\n```")).toEqual([]);
  });

  it("changes nothing when nothing was edited", () => {
    expect(edit(NOTE, (table) => table).edits).toEqual([]);
  });

  it("writes only the cell that changed", () => {
    const { text, edits } = edit(NOTE, (table) => setCell(table, 1, "c2", `2 | ${BOB}`));
    expect(edits).toEqual([` **1** |=> 2 \\| ${BOB_CELL} |`]);
    expect(text).toBe(NOTE.replace(" **1** |", ` 2 \\| ${BOB_CELL} |`));
  });

  it("writes two cells of a row apart", () => {
    const { edits } = edit(NOTE, (table) => setCell(setCell(table, 1, "c0", "z"), 1, "c2", "9"));
    expect(edits).toEqual([" a\\|b |=> z    |", " **1** |=> 9     |"]);
  });

  it("adds, moves and deletes rows as lines", () => {
    expect(edit(NOTE, (table) => addRow(table, 2)).edits).toEqual(["=>\n|  |  |  |"]);
    const moved = edit(NOTE, (table) => moveRow(table, 1, 2)).text;
    expect(textsOf(readTable(moved, tablesIn(moved)[0])).map(([first]) => first)).toEqual([
      "Name",
      "[[[tag|x]]]",
      "a|b",
    ]);
    const removed = edit(NOTE, (table) => removeRow(table, 2)).text;
    expect(removed).toBe(NOTE.replace(`| [[[tag|x]]] | ${BOB} |  |\n`, ""));
  });

  it("makes the next row the head when the head is deleted", () => {
    const { text } = edit(NOTE, (table) => removeRow(table, 0));
    expect(text).toContain(`Before.\n\n| a\\|b | ${BOB_CELL} | **1** |\n| :--- |`);
  });

  it("adds, moves, aligns and deletes columns", () => {
    const source = "| a | b |\n| --- | --- |\n| 1 | 2 |";
    expect(edit(source, (table) => addColumn(table, 1)).text).toBe(
      "| a |  | b |\n| --- | :-- | --- |\n| 1 |  | 2 |",
    );
    expect(edit(source, (table) => moveColumn(table, 0, 1)).text).toBe(
      "| b | a |\n| --- | --- |\n| 2 | 1 |",
    );
    expect(edit(source, (table) => removeColumn(table, 0)).text).toBe("| b |\n| --- |\n| 2 |");
    expect(edit(source, (table) => alignColumn(table, 1, "right")).edits).toEqual([
      " --- |=> --: |",
    ]);
  });

  it("keeps the marks of a list and a quote, and cells beyond the head", () => {
    const source = "> - x\n>\n>   a | b\n>   -|-\n>   1 | 2 | hidden\n>   3";
    const { text } = edit(source, (table) => addRow(setCell(table, 2, "c1", "4"), 3));
    expect(text).toBe("> - x\n>\n>   a | b\n>   -|-\n>   1 | 2 | hidden\n>   |3| 4 |\n>   |  |  |");
    expect(edit(source, (table) => addColumn(table, 2)).text).toContain("|1 | 2 |  | hidden|");
  });

  it("is written new as the web editor does", () => {
    const table = alignColumn(emptyTable(3, 2), 1, "center");
    const filled = setCell(
      setCell(table, 1, table.columns[0].id, "a"),
      1,
      table.columns[2].id,
      "ccc",
    );
    const text = writeTable(alignColumn(filled, 2, "right"));
    expect(text).toBe("|    |     |     |\n| :- | :-: | --: |\n| a  |     | ccc |");
    expect(parseMarkdown(text, "space")).toMatchObject([{ type: "table" }]);
  });
});
