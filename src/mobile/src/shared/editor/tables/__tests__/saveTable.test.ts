import { describe, expect, it } from "vitest";
import { openTable, saveTable } from "@shared/editor/tables/saveTable";
import {
  addColumn,
  addRow,
  alignColumn,
  cellOf,
  moveColumn,
  moveRow,
  removeColumn,
  removeRow,
  setCell,
  type Table,
} from "@shared/editor/tables/table";
import { applyEdits, readTable, tablesIn } from "@shared/editor/tables/tableSource";

const TABLE = `| Name | Who | Sum |
| --- | --- | --- |
| a | Ann | 1 |
| b | Ben | 2 |
| c |  | 3 |`;
const NOTE = `Before.\n\n${TABLE}\n\nAfter.`;

/** Saves what was edited here into the text that others made of the note meanwhile. */
function save(mine: (table: Table) => Table, theirs: string): string | { refused: string } {
  const opened = openTable(NOTE, NOTE.indexOf("Ann"));
  if (!opened) throw new Error("no table");
  const saved = saveTable(opened, mine(opened.table), theirs);
  return "refused" in saved ? { refused: saved.refused } : applyEdits(theirs, saved.edits);
}

describe("a table that two people edit", () => {
  it("keeps a cell of each", () => {
    const theirs = `Zero.\n\n${NOTE.replace("Ben", "Bea")}`;
    expect(save((table) => setCell(table, 1, "c2", "10"), theirs)).toBe(
      theirs.replace("| 1 |", "| 10 |"),
    );
  });

  it("keeps two cells of one row", () => {
    const theirs = NOTE.replace("| Ann |", "| Anna |");
    expect(save((table) => setCell(table, 1, "c2", "10"), theirs)).toBe(
      theirs.replace("| 1 |", "| 10 |"),
    );
  });

  it("finds its row again after rows were added, moved and deleted", () => {
    const theirs = NOTE.replace("| a | Ann | 1 |\n", "| z | Zoe | 9 |\n").replace(
      "| c |  | 3 |",
      "| c |  | 3 |\n| d | Dan | 4 |",
    );
    expect(save((table) => setCell(table, 2, "c1", "Bea"), theirs)).toBe(
      theirs.replace("Ben", "Bea"),
    );
  });

  it("keeps a new column of one and a new row of the other", () => {
    const theirs = `Before.

| Name | New | Who | Sum |
| --- | --- | --- | --- |
| a | x | Ann | 1 |
| b | y | Ben | 2 |
| c | z |  | 3 |

After.`;
    const mine = (table: Table) => {
      const added = addRow(table, 4);
      return setCell(added, 4, "c0", "d");
    };
    expect(save(mine, theirs)).toBe(
      theirs.replace("| c | z |  | 3 |", "| c | z |  | 3 |\n| d |  |  |  |"),
    );
  });

  it("keeps a move of one and a cell of the other", () => {
    const theirs = NOTE.replace("Ben", "Bea");
    const moved = save((table) => moveColumn(moveRow(table, 3, 1), 2, 0), theirs);
    expect(moved).toBe(`Before.

| Sum | Name | Who |
| --- | --- | --- |
| 3 | c |  |
| 1 | a | Ann |
| 2 | b | Bea |

After.`);
  });

  it("keeps an alignment and a renamed head", () => {
    const theirs = NOTE.replace("Name", "Title");
    expect(save((table) => alignColumn(table, 0, "center"), theirs)).toBe(
      theirs.replace("| --- |", "| :-: |"),
    );
  });

  it.each([
    [
      "the same cell",
      (table: Table) => setCell(table, 2, "c1", "Bert"),
      NOTE.replace("Ben", "Bea"),
      "clash",
    ],
    [
      "a row that is gone",
      (table: Table) => setCell(table, 2, "c1", "Bert"),
      NOTE.replace("| b | Ben | 2 |\n", ""),
      "clash",
    ],
    [
      "a cell of a row that was deleted here",
      (table: Table) => removeRow(table, 2),
      NOTE.replace("Ben", "Bea"),
      "clash",
    ],
    [
      "a cell of a column that was deleted here",
      (table: Table) => removeColumn(table, 1),
      NOTE.replace("Ben", "Bea"),
      "clash",
    ],
    [
      "two orders",
      (table: Table) => moveRow(table, 3, 1),
      NOTE.replace("| a | Ann | 1 |\n| b | Ben | 2 |", "| b | Ben | 2 |\n| a | Ann | 1 |"),
      "clash",
    ],
    [
      "a deleted table",
      (table: Table) => setCell(table, 2, "c1", "Bert"),
      "Before.\n\nAfter.",
      "gone",
    ],
  ])("refuses %s", (_, mine, theirs, refused) => {
    expect(save(mine, theirs)).toEqual({ refused });
  });

  it("never loses a word that one of two people wrote", () => {
    let seed = 7;
    const random = (below: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % below;
    };
    let word = 0;
    const written: string[] = [];
    const change = (table: Table): Table => {
      const row = random(table.rows.length);
      const column = random(table.columns.length);
      switch (random(9)) {
        case 0:
          return addRow(table, row);
        case 1:
          return addColumn(table, column);
        case 2:
          return table.rows.length > 2 ? removeRow(table, row) : table;
        case 3:
          return table.columns.length > 1 ? removeColumn(table, column) : table;
        case 4:
          return moveRow(table, row, random(table.rows.length));
        case 5:
          return moveColumn(table, column, random(table.columns.length));
        default: {
          const text = `w${(word += 1)}`;
          written.push(text);
          return setCell(table, row, table.columns[column].id, text);
        }
      }
    };
    const textsOf = (table: Table) =>
      table.rows.flatMap((row) => table.columns.map(({ id }) => cellOf(row, id))).filter(Boolean);
    let merged = 0;
    for (let round = 0; round < 200; round += 1) {
      written.length = 0;
      const opened = openTable(NOTE, NOTE.indexOf("Ann"));
      if (!opened) throw new Error("no table");
      let mine = opened.table;
      for (let i = random(4); i >= 0; i -= 1) mine = change(mine);
      const mineWords = textsOf(mine).filter((text) => written.includes(text));
      const other = openTable(NOTE, NOTE.indexOf("Ann"));
      if (!other) throw new Error("no table");
      let edited = other.table;
      for (let i = random(4); i >= 0; i -= 1) edited = change(edited);
      const byOther = saveTable(other, edited, NOTE);
      if ("refused" in byOther) throw new Error("refused alone");
      const theirs = applyEdits(NOTE, byOther.edits);
      expect(textsOf(readTable(theirs, tablesIn(theirs)[0]))).toEqual(textsOf(edited));
      const theirWords = textsOf(edited).filter((text) => written.includes(text));

      const saved = saveTable(opened, mine, theirs);
      if ("refused" in saved) continue;
      merged += 1;
      const result = applyEdits(theirs, saved.edits);
      expect(tablesIn(result)).toHaveLength(1);
      const words = textsOf(readTable(result, tablesIn(result)[0]));
      for (const text of [...mineWords, ...theirWords]) expect(words).toContain(text);
    }
    expect(merged).toBeGreaterThan(60);
  });
});
