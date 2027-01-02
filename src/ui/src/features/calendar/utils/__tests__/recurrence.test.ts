import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RecurrenceConfig } from "@/features/calendar/types";
import {
  endDateOn,
  lastDayLeft,
  ruleHolds,
  ruleWithEnd,
  ruleWithPattern,
} from "@/features/calendar/utils/recurrence";

const weekly: RecurrenceConfig = {
  pattern: "weekly",
  interval: 1,
  daysOfWeek: ["monday", "thursday"],
};

describe("picking a pattern", () => {
  const monday = "2027-01-25";

  it("starts from the day of the event", () => {
    expect(ruleWithPattern(undefined, "weekly", monday).daysOfWeek).toEqual(["monday"]);
    expect(ruleWithPattern(undefined, "biweekly", monday).daysOfWeek).toEqual(["monday"]);
    expect(ruleWithPattern(undefined, "monthly", monday).dayOfMonth).toBe(25);
    expect(ruleWithPattern(undefined, "daily", monday).daysOfWeek).toHaveLength(7);
  });

  it("keeps the weekdays someone picked between weekly and every 2 weeks", () => {
    expect(ruleWithPattern(weekly, "biweekly", monday).daysOfWeek).toEqual(["monday", "thursday"]);
    expect(ruleWithPattern({ ...weekly, pattern: "daily" }, "weekly", monday).daysOfWeek).toEqual([
      "monday",
    ]);
  });

  it("repeats every 2 weeks with interval 1, which the server doubles", () => {
    expect(ruleWithPattern(undefined, "biweekly", monday).interval).toBe(1);
    expect(ruleWithPattern({ ...weekly, interval: 3 }, "biweekly", monday).interval).toBe(1);
    expect(ruleWithPattern({ ...weekly, interval: 3 }, "monthly", monday).interval).toBe(3);
  });
});

describe("the days of a rule", () => {
  const holds = (rule: Partial<RecurrenceConfig>, day: string) =>
    ruleHolds({ ...weekly, ...rule }, "2027-01-04", day, "Europe/Sofia");

  it("has the first event whatever the rule says", () => {
    expect(holds({ pattern: "none" }, "2027-01-04")).toBe(true);
    expect(holds({ pattern: "none" }, "2027-01-18")).toBe(false);
  });

  it("knows the days of the pattern", () => {
    expect(holds({}, "2027-01-18")).toBe(true);
    expect(holds({}, "2027-01-19")).toBe(false);
    expect(holds({ pattern: "biweekly" }, "2027-01-11")).toBe(false);
  });

  it("ends with the last day and the number of times", () => {
    const endDate = "2027-01-18T21:59:00.000Z";
    expect(holds({ endDate }, "2027-01-18")).toBe(true);
    expect(holds({ endDate }, "2027-01-21")).toBe(false);
    expect(holds({ maxOccurrences: 5 }, "2027-01-18")).toBe(true);
    expect(holds({ maxOccurrences: 4 }, "2027-01-18")).toBe(false);
  });
});

const zone = "Europe/Sofia";
const until = (dayKey: string) => ({ endDate: endDateOn(dayKey, zone) });
const mondays: RecurrenceConfig = { pattern: "weekly", interval: 1, daysOfWeek: ["monday"] };

describe("a change that ends a series earlier", () => {
  beforeEach(() => void vi.useFakeTimers({ now: new Date("2027-02-10T09:00:00Z") }));
  afterEach(() => void vi.useRealTimers());

  const left = (
    rule: Partial<RecurrenceConfig>,
    next: Partial<RecurrenceConfig>,
    openKey = "2027-01-18",
  ) =>
    lastDayLeft(
      { ...mondays, ...rule },
      { ...mondays, ...next },
      { firstKey: "2027-01-04", openKey, zone },
    );

  it("leaves the first day when the event stops repeating", () => {
    expect(left({}, { pattern: "none" })).toBe("2027-01-04");
    expect(left({ maxOccurrences: 3 }, { pattern: "none" })).toBe("2027-01-04");
  });

  it("asks nothing when there is no later day to lose", () => {
    expect(left({ maxOccurrences: 1 }, { pattern: "none" })).toBeUndefined();
    expect(left({ pattern: "none" }, { pattern: "none" })).toBeUndefined();
    expect(left({ pattern: "none" }, { maxOccurrences: 2 })).toBeUndefined();
  });

  it("names the last day of a lower count and of an earlier date", () => {
    expect(left({ maxOccurrences: 10 }, { maxOccurrences: 8 })).toBe("2027-02-22");
    expect(left(until("2027-03-31"), until("2027-02-24"))).toBe("2027-02-22");
    expect(left({ maxOccurrences: 10 }, until("2027-02-24"))).toBe("2027-02-22");
    expect(left(until("2027-03-31"), until("2026-12-01"))).toBe("2027-01-04");
  });

  it("asks nothing when every day stays", () => {
    expect(left({ maxOccurrences: 8 }, { maxOccurrences: 10 })).toBeUndefined();
    expect(left({ maxOccurrences: 8 }, {})).toBeUndefined();
    expect(left(until("2027-02-28"), until("2027-02-22"))).toBeUndefined();
  });

  it("asks for a first end only when it is before today or the open day", () => {
    expect(left({}, until("2027-02-09"))).toBe("2027-02-08");
    expect(left({}, until("2027-02-10"))).toBeUndefined();
    expect(left({}, { maxOccurrences: 10 })).toBeUndefined();
    expect(left({}, { maxOccurrences: 10 }, "2027-03-15")).toBe("2027-03-08");
  });

  it("sees a count that is used up sooner", () => {
    const twice: Partial<RecurrenceConfig> = { daysOfWeek: ["thursday", "monday"] };
    expect(left({ maxOccurrences: 10 }, { ...twice, maxOccurrences: 10 })).toBe("2027-02-04");
    expect(left({ ...twice, maxOccurrences: 10 }, { maxOccurrences: 10 })).toBeUndefined();
  });

  it("asks nothing for days the person took out", () => {
    const twice: Partial<RecurrenceConfig> = { daysOfWeek: ["monday", "thursday"] };
    expect(left(twice, {})).toBeUndefined();
    expect(left({}, { pattern: "biweekly" })).toBeUndefined();
    expect(left({ ...twice, ...until("2027-02-28") }, { ...until("2027-02-28") })).toBeUndefined();
  });
});

describe("picking another kind of end", () => {
  beforeEach(() => void vi.useFakeTimers({ now: new Date("2027-02-10T09:00:00Z") }));
  afterEach(() => void vi.useRealTimers());

  const days = { firstKey: "2027-01-04", openKey: "2027-01-18", zone };

  it("keeps the days of a series that ends", () => {
    expect(ruleWithEnd({ ...mondays, ...until("2027-02-28") }, "after", days)).toMatchObject({
      endDate: undefined,
      maxOccurrences: 8,
    });
    expect(ruleWithEnd({ ...mondays, maxOccurrences: 8 }, "on_date", days)).toMatchObject({
      ...until("2027-02-22"),
      maxOccurrences: undefined,
    });
  });

  it("counts the days so far of a series without an end", () => {
    const times = (openKey: string) =>
      ruleWithEnd(mondays, "after", { ...days, openKey }).maxOccurrences;
    expect(times("2027-01-18")).toBe(10);
    expect(times("2027-05-31")).toBe(22);
  });

  it("has no last day to offer without an end", () => {
    expect(ruleWithEnd(mondays, "on_date", days).endDate).toBeUndefined();
    expect(ruleWithEnd({ ...mondays, maxOccurrences: 8 }, "never", days)).toEqual(mondays);
  });
});

describe("the days of every pattern", () => {
  const last = (rule: RecurrenceConfig, firstKey: string, endKey: string) =>
    lastDayLeft(
      { ...rule },
      { ...rule, ...until(endKey) },
      { firstKey, openKey: "2099-01-01", zone },
    );

  it("finds the last one before an end", () => {
    const daily: RecurrenceConfig = { pattern: "daily", interval: 3 };
    expect(last(daily, "2027-01-04", "2027-01-12")).toBe("2027-01-10");
    expect(last({ ...daily, daysOfWeek: ["monday"] }, "2027-01-04", "2027-02-01")).toBe(
      "2027-01-25",
    );
    expect(last({ ...mondays, pattern: "biweekly" }, "2027-01-04", "2027-01-31")).toBe(
      "2027-01-18",
    );
    expect(
      last({ pattern: "monthly", interval: 1, dayOfMonth: 31 }, "2027-01-31", "2027-03-30"),
    ).toBe("2027-02-28");
    expect(last({ pattern: "yearly", interval: 2 }, "2024-02-29", "2027-12-31")).toBe("2026-02-28");
  });

  it("gives up on a series that never ends in practice", () => {
    const rule: RecurrenceConfig = { pattern: "yearly", interval: 99, maxOccurrences: 999 };
    const days = { firstKey: "2027-01-04", openKey: "2027-01-04", zone };
    expect(lastDayLeft(rule, { ...rule, maxOccurrences: 998 }, days)).toBeUndefined();
  });
});
