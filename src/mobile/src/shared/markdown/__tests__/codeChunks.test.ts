import { describe, expect, it } from "vitest";
import { codeChunks, sameRuns } from "@shared/markdown/codeChunks";
import type { CodeRun } from "@shared/markdown/codeColors";

const plain = (text: string): CodeRun => ({ text, hue: null });
const words = (chunks: CodeRun[][]) => chunks.map((runs) => runs.map(({ text }) => text).join(""));

describe("codeChunks", () => {
  it("keeps short code in one piece", () => {
    expect(codeChunks([plain("a\nb")], 2)).toEqual([[plain("a\nb")]]);
    expect(codeChunks([], 2)).toEqual([[]]);
  });

  it("cuts between lines, also inside of a run", () => {
    const runs = [plain("a\nb"), { text: "/* c\nd\ne */", hue: "textDim" as const }, plain("\nf")];
    const chunks = codeChunks(runs, 2);
    expect(words(chunks)).toEqual(["a\nb/* c", "d\ne */", "f"]);
    expect(words(chunks).join("\n")).toBe(runs.map(({ text }) => text).join(""));
    expect(chunks[1][0].hue).toBe("textDim");
  });

  it("leaves the first pieces as they were while code grows", () => {
    const before = codeChunks([plain("a\nb\nc")], 2);
    const after = codeChunks([plain("a\nb\nc\nd\ne")], 2);
    expect(sameRuns(before[0], after[0])).toBe(true);
    expect(sameRuns(before[1], after[1])).toBe(false);
  });
});
