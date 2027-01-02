import { describe, expect, it } from "vitest";
import type { CalendarEvent, RecurrenceConfig } from "@/features/calendar/types";
import { questionBefore } from "@/features/calendar/utils/ruleQuestion";
import type { RulePreview } from "@/features/calendar/utils/ruleQuestion";

const weekly: RecurrenceConfig = {
  pattern: "weekly",
  interval: 1,
  daysOfWeek: ["monday", "thursday"],
};
const onMondays: RecurrenceConfig = { ...weekly, daysOfWeek: ["monday"] };
const stop: RecurrenceConfig = { pattern: "none", interval: 1 };
const series = {
  startTime: "2027-01-18T08:00:00Z",
  timezone: "Europe/Sofia",
  isAllDay: false,
  recurrence: weekly,
} as CalendarEvent;
const days = { firstKey: "2027-01-04", openKey: "2027-01-18", zone: "Europe/Sofia" };
const at = (day: string) => `2027-01-${day}T08:00:00.000Z`;
const nothingLost: RulePreview = { firstStart: at("04"), removedStarts: [] };

const ask = (next: RecurrenceConfig, preview = nothingLost, of = series, on = days) =>
  questionBefore(of, next, on, preview);

describe("the question before a new rule", () => {
  it("does not come when no edited event goes and the end stays", () => {
    expect(ask(onMondays)).toBeUndefined();
    expect(ask({ ...weekly, interval: 2 })).toBeUndefined();
  });

  it("names an edited event the rule leaves out", () => {
    const question = ask(onMondays, { ...nothingLost, removedStarts: [at("14")] });
    expect(question?.title).toBe("Remove an edited event?");
    expect(question?.message).toContain("Thu, Jan 14, 2027");
  });

  it("names a few of many and counts the rest", () => {
    const removedStarts = ["07", "14", "21", "28"].map(at);
    const question = ask(onMondays, { ...nothingLost, removedStarts });
    expect(question?.message).toMatch(/^4 events .*Jan 7, 2027; .*Jan 21, 2027 and 1 more\.$/);
  });

  it("names the event that stays, which can be one that was moved", () => {
    expect(ask(stop)?.message).toContain("Only Mon, Jan 4, 2027 stays");
    const moved = { firstStart: at("06"), removedStarts: [] };
    const afterwards = { ...days, firstKey: "2027-01-07" };
    expect(ask(stop, moved, series, afterwards)?.message).toContain("Only Wed, Jan 6, 2027 stays");
  });

  it("asks before the last other event goes", () => {
    const twice = { ...series, recurrence: { ...onMondays, maxOccurrences: 1 } } as CalendarEvent;
    expect(ask(stop, nothingLost, twice)).toBeUndefined();
    expect(ask(stop, { ...nothingLost, removedStarts: [at("11")] }, twice)).toBeDefined();
  });

  it("adds an edited event that goes before the new end", () => {
    const shorter = { ...onMondays, maxOccurrences: 2 };
    expect(ask(shorter, { ...nothingLost, removedStarts: [at("14")] })?.message).toBe(
      "Mon, Jan 11, 2027 becomes the last day and all later days are removed.",
    );
    const question = ask(shorter, { ...nothingLost, removedStarts: [at("07"), at("14")] });
    expect(question?.title).toBe("End the series earlier?");
    expect(question?.message).toContain("The event on Thu, Jan 7, 2027 was edited on its own.");
  });

  it("reads an all-day event on its own date", () => {
    const allDay = { ...series, isAllDay: true, timezone: "Pacific/Auckland" } as CalendarEvent;
    const auckland = { ...days, zone: "Pacific/Auckland" };
    const preview = { firstStart: "2027-01-03T11:00:00.000Z", removedStarts: [] };
    expect(ask(stop, preview, allDay, auckland)?.message).toContain("Only Mon, Jan 4, 2027 stays");
  });
});
