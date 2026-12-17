import { describe, expect, it } from "vitest";
import { newest } from "@/shared/utils/newest";

describe("newest", () => {
  it("keeps the highest values, highest first", () => {
    expect(newest([5, 1, 9, 3, 7, 2], (value) => value, 3)).toEqual([9, 7, 5]);
  });

  it("returns everything sorted when there are fewer values than asked", () => {
    expect(newest([2, 8, 4], (value) => value, 10)).toEqual([8, 4, 2]);
  });

  it("keeps the first of equal values", () => {
    const rows = [
      { id: "a", at: 1 },
      { id: "b", at: 1 },
      { id: "c", at: 1 },
    ];
    expect(newest(rows, (row) => row.at, 2).map((row) => row.id)).toEqual(["a", "b"]);
  });

  it("returns nothing for a count of zero", () => {
    expect(newest([1, 2], (value) => value, 0)).toEqual([]);
  });
});
