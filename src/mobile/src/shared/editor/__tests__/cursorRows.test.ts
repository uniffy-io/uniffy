import { describe, expect, it } from "vitest";
import {
  cursorRows,
  lineOf,
  sameRuns,
  sliceRuns,
  type CursorRow,
  type ShownCursor,
} from "@shared/editor/cursorRows";
import type { Span } from "@shared/editor/looks";

const EMPTY = "\u200B";
const plain = (text: string): Span[] => [{ text, style: { color: "red" } }];
const at = (key: string, head: number, anchor = head): ShownCursor => ({
  key,
  head,
  anchor,
  color: `#${key}`,
});
const textOf = ({ runs }: CursorRow) => runs.map((run) => run.text).join("");

describe("rows of a text with cursors", () => {
  it("gives a line with a cursor a row of its own and leaves the rest below out", () => {
    const text = "one\ntwo\nthree\nfour\nfive";
    const rows = cursorRows(text, plain(text), [at("a", 10)]);
    expect(rows.map(textOf)).toEqual(["one\ntwo", "three"]);
    expect(rows[1].cursors).toEqual([{ key: "a", at: 2 }]);
  });

  it("finds cursors at the ends of lines, in empty lines and behind the text", () => {
    const text = "one\n\nthree\n";
    const rows = cursorRows(text, plain(text), [at("c", 11), at("a", 3), at("b", 4)]);
    expect(rows.map(textOf)).toEqual(["one", EMPTY, "three", EMPTY]);
    expect(rows.map((row) => row.cursors.map(({ key, at: place }) => `${key}${place}`))).toEqual([
      ["a3"],
      ["b0"],
      [],
      ["c0"],
    ]);
  });

  it("keeps the height of an empty line at the end of a row", () => {
    const text = "one\n\nthree";
    expect(cursorRows(text, plain(text), [at("a", 6)]).map(textOf)).toEqual([
      `one\n${EMPTY}`,
      "three",
    ]);
  });

  it("puts two people of one line in one row", () => {
    const rows = cursorRows("one two", plain("one two"), [at("a", 5), at("b", 1)]);
    expect(rows).toHaveLength(1);
    expect(rows[0].cursors.map(({ key }) => key)).toEqual(["b", "a"]);
  });

  it("fills a selection over several lines, also above its cursor and below it", () => {
    const text = "one\ntwo\nthree";
    const down = cursorRows(text, plain(text), [at("a", 10, 1)]);
    const filled = (rows: CursorRow[]) =>
      rows.map(({ runs }) => runs.filter((run) => run.fill).map((run) => run.text));
    expect(filled(down)).toEqual([["ne\ntwo"], ["th"]]);
    expect(filled(cursorRows(text, plain(text), [at("a", 1, 10)]))).toEqual([["ne"], ["two\nth"]]);
  });

  it("joins spans that are as wide as each other, and keeps the others apart", () => {
    const spans: Span[] = [
      { text: "Call ", style: { color: "red" } },
      { text: "**", style: { color: "blue" } },
      { text: "Maria", style: { fontWeight: "700" } },
    ];
    const [row] = cursorRows("Call **Maria", spans, [at("a", 9)]);
    expect(row.runs.map((run) => run.text)).toEqual(["Call **", "Maria"]);
    expect(sliceRuns(row.runs, 5, 9).map((run) => run.text)).toEqual(["**", "Ma"]);
  });

  it("cuts a long text, so an edit changes one row", () => {
    const lines = Array.from({ length: 200 }, (_, i) => `line ${i}`);
    const rowsOf = (text: string) => cursorRows(text, plain(text), [at("a", text.length)]);
    const before = rowsOf(lines.join("\n"));
    lines[60] += " more";
    const after = rowsOf(lines.join("\n"));
    expect(before.length).toBeGreaterThan(4);
    expect(after.filter((row, i) => !sameRuns(row.runs, before[i].runs))).toHaveLength(1);
    expect(after.map(textOf).join("\n")).toBe(lines.join("\n"));
  });

  it("finds the drawn line of a letter, and the next line at a break", () => {
    const lines = ["the first ", "line of it"].map((text, i) => ({
      text,
      y: i * 25,
      width: 80,
      height: 25,
    }));
    expect(lineOf(lines, 4)).toEqual({ line: 0, from: 0 });
    expect(lineOf(lines, 10)).toEqual({ line: 1, from: 10 });
    expect(lineOf(lines, 20)).toEqual({ line: 1, from: 10 });
  });
});
