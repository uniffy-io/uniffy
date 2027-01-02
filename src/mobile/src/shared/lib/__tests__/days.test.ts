import { describe, expect, it } from "vitest";
import { addDaysToKey, daysInMonth, isSameDay, startOfWeek } from "@shared/lib/days";

describe("days", () => {
  it("moves a day key over the end of a month and of February", () => {
    expect(addDaysToKey("2026-10-31", 1)).toBe("2026-11-01");
    expect(addDaysToKey("2028-03-01", -1)).toBe("2028-02-29");
  });

  it("starts the week on the chosen day, also on that day itself", () => {
    const thursday = new Date(2026, 9, 22, 15, 30);
    expect(startOfWeek(thursday, 1)).toEqual(new Date(2026, 9, 19));
    expect(startOfWeek(thursday, 6)).toEqual(new Date(2026, 9, 17));
    expect(startOfWeek(new Date(2026, 9, 19), 1)).toEqual(new Date(2026, 9, 19));
  });

  it("knows the length of a month and whether two times share a day", () => {
    expect(daysInMonth(new Date(2028, 1, 10))).toBe(29);
    expect(isSameDay(new Date(2026, 9, 22, 0, 5), new Date(2026, 9, 22, 23, 55))).toBe(true);
    expect(isSameDay(new Date(2026, 9, 22, 23, 55), new Date(2026, 9, 23, 0, 5))).toBe(false);
  });
});
