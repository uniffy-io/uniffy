import { describe, expect, it } from "vitest";
import { fileActivityKey } from "@/features/files/hooks/useFileActivity";

const row = (id: string, seconds: number, nanos = 0) => ({ id, updatedAt: { seconds, nanos } });

describe("fileActivityKey", () => {
  it("holds the request while the page has not answered", () => {
    expect(fileActivityKey([], true)).toBeNull();
    expect(fileActivityKey([row("a", 1)], true)).toBeNull();
  });

  it("asks once the page answers, even when it is empty", () => {
    expect(fileActivityKey([], false)).toBe("");
  });

  it("keeps the key when the same rows come back in a new array", () => {
    const first = [row("a", 10), row("b", 20)];
    const rebuilt = first.map((file) => ({ ...file, updatedAt: { ...file.updatedAt } }));
    expect(fileActivityKey(rebuilt, false)).toBe(fileActivityKey(first, false));
  });

  it("changes the key when a row is updated, added or leaves the page", () => {
    const base = fileActivityKey([row("a", 10), row("b", 20)], false);
    expect(fileActivityKey([row("a", 10), row("b", 20, 5)], false)).not.toBe(base);
    expect(fileActivityKey([row("a", 10), row("b", 21)], false)).not.toBe(base);
    expect(fileActivityKey([row("c", 30), row("a", 10), row("b", 20)], false)).not.toBe(base);
    expect(fileActivityKey([row("a", 10)], false)).not.toBe(base);
  });

  it("reads a row without an update time", () => {
    expect(fileActivityKey([{ id: "a", updatedAt: undefined }], false)).toBe("a@0.0");
  });
});
