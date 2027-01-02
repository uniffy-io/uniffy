import { describe, expect, it } from "vitest";
import type { Block } from "@shared/markdown/markdownTree";
import { parseMarkdown } from "@shared/markdown/parseMarkdown";
import { keep } from "@shared/markdown/useKept";
import type { Kept } from "@shared/markdown/useKept";

const TABLE = "| a | b |\n| - | - |\n| 1 | 2 |";

function edit(...sources: string[]): Kept<Block>[][] {
  const states: Kept<Block>[][] = [];
  for (const source of sources) {
    states.push(keep(states.at(-1) ?? [], parseMarkdown(source, "space")));
  }
  return states;
}

const keysOf = (kept: Kept<Block>[]) => kept.map(({ key }) => key);

describe("keep", () => {
  it("keeps the key of a part that changed, and the rest as it is", () => {
    const [before, after] = edit(`One\n\n${TABLE}\n\nTwo`, `One\n\n${TABLE}\n| 3 | 4 |\n\nTwo`);
    expect(keysOf(after)).toEqual(keysOf(before));
    expect(after.map(({ value }, i) => value === before[i].value)).toEqual([true, false, true]);
  });

  it("gives a new part a new key and moves nothing else", () => {
    const [before, after] = edit(`One\n\n${TABLE}`, `New\n\nOne\n\n## More\n\n${TABLE}`);
    expect(after[1]).toBe(before[0]);
    expect(after[3]).toBe(before[1]);
    expect(new Set(keysOf(after)).size).toBe(4);
  });

  it("drops a removed part", () => {
    const [before, after] = edit("One\n\nTwo\n\nThree", "One\n\nThree");
    expect(after).toEqual([before[0], before[2]]);
  });

  it("holds on to a table while the text before it is written", () => {
    const [before, , after] = edit(TABLE, `H\n\n${TABLE}`, `Hello\n\nyou\n\n${TABLE}`);
    expect(after[2]).toBe(before[0]);
  });

  it("finds equal parts although their objects are new", () => {
    const note = "\n\n[x]: /one";
    const [before, after] = edit(`One\n\nTwo${note}`, `One\n\nTwo!${note}`);
    expect(after[0]).toBe(before[0]);
    expect(after[1].key).toBe(before[1].key);
  });
});
