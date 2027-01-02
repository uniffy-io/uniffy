import { describe, expect, it } from "vitest";
import { formatSpan, nameFits } from "@features/projects/roadmapLayout";

describe("formatSpan", () => {
  it("names the month once while it stays the same", () => {
    expect(formatSpan(new Date(2026, 7, 3), new Date(2026, 7, 3))).toBe("Aug 3");
    expect(formatSpan(new Date(2026, 7, 3), new Date(2026, 7, 12))).toBe("Aug 3 to 12");
    expect(formatSpan(new Date(2026, 7, 24), new Date(2026, 8, 4))).toBe("Aug 24 to Sep 4");
  });
});

describe("nameFits", () => {
  // 14 letters per line.
  const width = 96;

  it("takes what wraps to two lines", () => {
    expect(nameFits("Release", width)).toBe(true);
    expect(nameFits("Release notes for beta", width)).toBe(true);
  });

  it("refuses a third line and a word wider than the column", () => {
    expect(nameFits("Release notes for the closed beta", width)).toBe(false);
    expect(nameFits("Internationalization", width)).toBe(false);
  });
});
