import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatDateSpan, formatTaskDate } from "@features/projects/taskDates";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2027, 0, 15, 12));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("task dates", () => {
  it("leave the year out while the date cannot be mistaken for another one", () => {
    expect(formatTaskDate("2027-01-18")).not.toContain("2027");
    expect(formatTaskDate("2026-12-31")).not.toContain("2026");
  });

  it("name the year once the date is far away", () => {
    expect(formatTaskDate("2028-01-18")).toContain("2028");
    expect(formatTaskDate("2025-06-01")).toContain("2025");
  });

  it("stay empty for a value that is no date", () => {
    expect(formatTaskDate("soon")).toBe("");
  });
});

describe("a date span", () => {
  it("names both ends, or the one that is set", () => {
    const start = formatTaskDate("2026-12-31");
    const end = formatTaskDate("2027-01-13");
    expect(formatDateSpan("2026-12-31", "2027-01-13")).toBe(`${start} to ${end}`);
    expect(formatDateSpan("2026-12-31", null)).toBe(`From ${start}`);
    expect(formatDateSpan(undefined, "2027-01-13")).toBe(`Until ${end}`);
    expect(formatDateSpan(null, undefined)).toBeNull();
  });
});
