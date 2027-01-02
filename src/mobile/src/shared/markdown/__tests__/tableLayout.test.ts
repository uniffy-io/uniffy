import { describe, expect, it } from "vitest";
import type { Block } from "@shared/markdown/markdownTree";
import { parseMarkdown } from "@shared/markdown/parseMarkdown";
import { columnNeeds, columnWidths } from "@shared/markdown/tableLayout";

const total = (widths: number[]) => Math.round(widths.reduce((sum, width) => sum + width, 0));

describe("columnNeeds", () => {
  it("reads the words a cell shows and not its source", () => {
    const [table] = parseMarkdown(
      "| Name | Hex |\n| - | - |\n| [[[Spectrum Cyan|urn:uniffy:content:NOTE:1]]] | `#0EA5E9` |",
      "space",
    ) as Extract<Block, { type: "table" }>[];
    const [name, hex] = columnNeeds(table.rows, 14);
    expect(name.line).toBeGreaterThan(90);
    expect(name.line).toBeLessThan(140);
    expect(name.word).toBeLessThan(name.line);
    expect(hex.word).toBe(hex.line);
  });
});

describe("columnWidths", () => {
  const short = { line: 40, word: 40 };
  const long = { line: 600, word: 70 };

  it("shares the room that is left", () => {
    const widths = columnWidths([short, { line: 80, word: 40 }], 300, 20);
    expect(total(widths)).toBe(300);
    expect(widths[1]).toBeGreaterThan(widths[0]);
  });

  it("wraps long columns first", () => {
    const widths = columnWidths([short, long, short], 360, 20);
    expect(total(widths)).toBe(360);
    expect(Math.round(widths[0])).toBe(60);
    expect(Math.round(widths[1])).toBe(240);
  });

  it("is wider than its room when no word fits any more", () => {
    const widths = columnWidths([long, long, long, long, long, long], 360, 20);
    expect(widths).toEqual(Array(6).fill(200));
  });
});
