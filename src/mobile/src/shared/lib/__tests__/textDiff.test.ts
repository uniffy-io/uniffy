import { expect, it } from "vitest";
import { diffStrings } from "@shared/lib/textDiff";

it("finds the smallest change in texts of every length", () => {
  const letters = Array.from({ length: 1400 }, (_, i) => "abcdefg"[(i * i) % 7]).join("");
  for (const size of [0, 1, 255, 256, 257, 511, 512, 513, 1400]) {
    const text = letters.slice(0, size);
    expect(diffStrings(text, text)).toBeNull();
    for (const index of new Set([0, 1, 255, 256, 257, size - 1, size])) {
      if (index < 0 || index > size) continue;
      const added = `${text.slice(0, index)}XY${text.slice(index)}`;
      expect(diffStrings(text, added)).toEqual({ index, deleteCount: 0, insert: "XY" });
      expect(diffStrings(added, text)).toEqual({ index, deleteCount: 2, insert: "" });
      const changed = `${text.slice(0, index)}X${text.slice(index + 3)}`;
      const found = diffStrings(text, changed);
      expect(found).toEqual({ index, deleteCount: Math.min(3, size - index), insert: "X" });
    }
  }
});

it("does not count a letter twice when a run grows or shrinks", () => {
  const run = "a".repeat(600);
  expect(diffStrings(run, `${run}a`)).toEqual({ index: 600, deleteCount: 0, insert: "a" });
  expect(diffStrings(`${run}a`, run)).toEqual({ index: 600, deleteCount: 1, insert: "" });
});
