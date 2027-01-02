import { describe, expect, it } from "vitest";
import { parseMarkdown } from "@shared/markdown/parseMarkdown";
import { shareLimit, textsIn, textsInAll } from "@shared/markdown/textsIn";

const count = (source: string) => textsInAll(parseMarkdown(source, "space"));

describe("textsIn", () => {
  it.each([
    ["paragraphs and headings", "# One\n\nTwo\n\nThree", 3],
    ["a rule and code", "---\n\n```\na\nb\n```", 2],
    ["items, also nested ones", "- a\n- b\n  - c\n\n    more\n- d", 5],
    ["an item without words", "- a\n-\n- c", 3],
    ["lines of a quote", "> a\n>\n> - b\n> - c", 3],
    ["cells of a table", "| a | b |\n| - | - |\n| 1 | 2 |", 4],
    ["footnotes", "a[^1]\n\n[^1]: note", 2],
  ])("counts %s", (_, source, texts) => expect(count(source)).toBe(texts));

  it("never calls a block empty, or a text would not come to its end", () => {
    expect(textsIn({ type: "quote", children: [] })).toBe(1);
    expect(textsIn({ type: "list", start: null, loose: false, items: [] })).toBe(1);
  });
});

describe("shareLimit", () => {
  it("gives whole parts no limit and stops in the part where it ends", () => {
    expect(shareLimit([2, 3, 4], 9)).toEqual([Infinity, Infinity, Infinity]);
    expect(shareLimit([2, 3, 4], 5)).toEqual([Infinity, Infinity]);
    expect(shareLimit([2, 3, 4], 6)).toEqual([Infinity, Infinity, 1]);
    expect(shareLimit([2, 3, 4], 0)).toEqual([]);
    expect(shareLimit([2, 3], Infinity)).toEqual([Infinity, Infinity]);
  });
});
