import { RecurrenceEditScope } from "@uniffy/proto/cal/v1/calendar_pb";
import { describe, expect, it, vi } from "vitest";
import type { SerializedRecurrence } from "@features/calendar/calendarSerializer";
import {
  dayIdAfterSave,
  ruleInScope,
  ruleMovedTo,
  ruleMovedWith,
  ruleWithPattern,
  sameRule,
  weekdayOf,
} from "@features/calendar/recurrenceRule";
import { instantFromZonedWall } from "@shared/lib/zonedTime";

vi.mock("@core/datetimePrefs", () => ({ getEffectiveTimeZone: () => "America/New_York" }));

const rule = (init: Partial<SerializedRecurrence>): SerializedRecurrence => ({
  pattern: "WEEKLY",
  interval: 1,
  daysOfWeek: [],
  ...init,
});

const WEEK = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];

describe("ruleWithPattern", () => {
  const monday = "2027-01-25";

  it("starts from the day of the event", () => {
    expect(ruleWithPattern(undefined, "WEEKLY", monday).daysOfWeek).toEqual(["monday"]);
    expect(ruleWithPattern(undefined, "MONTHLY", monday).dayOfMonth).toBe(25);
    expect(ruleWithPattern(undefined, "DAILY", monday).daysOfWeek).toEqual(WEEK);
  });

  it("repeats every 2 weeks with interval 1, which the server doubles", () => {
    const weekly = rule({ interval: 3, daysOfWeek: ["monday", "thursday"] });
    expect(ruleWithPattern(weekly, "BIWEEKLY", monday)).toMatchObject({
      interval: 1,
      daysOfWeek: ["monday", "thursday"],
    });
  });
});

describe("ruleMovedTo", () => {
  const monday = "2027-01-11";
  const tuesday = "2027-01-12";
  const moved = (init: Partial<SerializedRecurrence>, from: string, to: string) =>
    ruleMovedTo(rule(init), from, to, "Europe/Sofia");

  it("names the days of a calendar day", () => {
    expect(weekdayOf(monday)).toBe("monday");
    expect(weekdayOf("2027-01-17")).toBe("sunday");
  });

  it("takes a weekly series along to its new weekday", () => {
    const weekly = { daysOfWeek: ["monday"] };
    expect(moved(weekly, monday, tuesday).daysOfWeek).toEqual(["tuesday"]);
    expect(moved(weekly, monday, "2027-01-10").daysOfWeek).toEqual(["sunday"]);
    expect(moved(weekly, monday, "2027-01-18").daysOfWeek).toEqual(["monday"]);
  });

  it("moves every weekday of the rule, or the first event would be lost", () => {
    expect(
      moved({ pattern: "BIWEEKLY", daysOfWeek: ["monday", "wednesday", "sunday"] }, monday, tuesday)
        .daysOfWeek,
    ).toEqual(["monday", "tuesday", "thursday"]);
    expect(moved({ daysOfWeek: ["monday", "tuesday"] }, monday, tuesday).daysOfWeek).toEqual([
      "tuesday",
      "wednesday",
    ]);
    expect(moved({ daysOfWeek: ["monday", "thursday"] }, monday, "2027-01-14").daysOfWeek).toEqual([
      "thursday",
      "sunday",
    ]);
    expect(
      moved({ pattern: "DAILY", daysOfWeek: ["monday", "friday"] }, monday, tuesday).daysOfWeek,
    ).toEqual(["tuesday", "saturday"]);
  });

  it("leaves days alone that were chosen apart from the date", () => {
    expect(moved({ daysOfWeek: ["friday"] }, monday, tuesday).daysOfWeek).toEqual(["friday"]);
    expect(moved({ pattern: "MONTHLY", dayOfMonth: 5 }, monday, tuesday).dayOfMonth).toBe(5);
  });

  it("is the same rule when nothing in it names a day", () => {
    const everyDay = rule({ pattern: "DAILY", daysOfWeek: WEEK });
    expect(sameRule(ruleMovedTo(everyDay, monday, tuesday, "Europe/Sofia"), everyDay)).toBe(true);
    expect(ruleMovedTo(everyDay, monday, monday, "Europe/Sofia")).toBe(everyDay);
    expect(ruleMovedTo(undefined, monday, tuesday, "Europe/Sofia")).toBeUndefined();
  });

  it("takes a monthly series along to its new day", () => {
    expect(moved({ pattern: "MONTHLY", dayOfMonth: 11 }, monday, tuesday).dayOfMonth).toBe(12);
  });

  it("knows the last day of a short month as day 31", () => {
    const last = { pattern: "MONTHLY", dayOfMonth: 31 };
    expect(moved(last, "2027-02-28", "2027-02-26").dayOfMonth).toBe(26);
  });

  describe("the end of the rule", () => {
    const sofia = (day: string) => instantFromZonedWall(day, "23:59", "Europe/Sofia").toISOString();
    const end = (init: Partial<SerializedRecurrence>, last: string, from: string, to: string) =>
      moved({ ...init, endDate: sofia(last) }, from, to).endDate;

    it("moves by as many days, so no event falls out or joins", () => {
      const daily = { pattern: "DAILY" };
      expect(end(daily, "2027-01-15", monday, tuesday)).toBe(sofia("2027-01-16"));
      expect(end(daily, "2027-01-15", monday, "2027-01-10")).toBe(sofia("2027-01-14"));
      expect(end({ daysOfWeek: ["monday"] }, "2027-04-05", monday, "2027-01-18")).toBe(
        sofia("2027-04-12"),
      );
    });

    it("follows the last event of a monthly series over months of another length", () => {
      const monthly = { pattern: "MONTHLY", dayOfMonth: 25 };
      expect(end(monthly, "2027-03-25", "2027-02-25", "2027-03-02")).toBe(sofia("2027-04-02"));
      // The one of March was past the end before and stays past it.
      expect(end(monthly, "2027-03-24", "2027-01-25", "2027-02-02")).toBe(sofia("2027-03-02"));
      const last = { pattern: "MONTHLY", dayOfMonth: 31 };
      expect(end(last, "2027-02-28", "2027-01-31", "2027-01-28")).toBe(sofia("2027-02-28"));
    });
  });
});

describe("ruleMovedWith", () => {
  it("reads the days on the clock of the event", () => {
    const weekly = rule({ daysOfWeek: ["monday"] });
    const from = new Date("2027-01-11T10:00:00Z");
    // Still Monday in New York, already Tuesday in Sofia.
    const to = new Date("2027-01-11T23:00:00Z");
    expect(ruleMovedWith(weekly, { timezone: "Europe/Sofia" }, from, to)?.daysOfWeek).toEqual([
      "tuesday",
    ]);
  });
});

describe("ruleInScope", () => {
  const series = (recurrence: SerializedRecurrence, startTime = "2027-01-04T08:00:00Z") => ({
    startTime,
    endTime: startTime,
    isAllDay: false,
    timezone: "Europe/Sofia",
    recurrence,
  });
  const left = (event: ReturnType<typeof series>, day: string) =>
    ruleInScope(event, RecurrenceEditScope.THIS_AND_FOLLOWING, day)?.maxOccurrences;

  it("leaves a rule alone that has no limit or another reach", () => {
    const endless = rule({ daysOfWeek: ["monday"] });
    expect(left(series(endless), "2027-01-18")).toBeUndefined();
    const limited = rule({ daysOfWeek: ["monday"], maxOccurrences: 10 });
    expect(ruleInScope(series(limited), RecurrenceEditScope.ALL_EVENTS, "2027-01-18")).toBe(
      limited,
    );
  });

  it("takes off the times before the date", () => {
    expect(left(series(rule({ daysOfWeek: ["monday"], maxOccurrences: 10 })), "2027-01-25")).toBe(
      7,
    );
    const twice = rule({ daysOfWeek: ["monday", "thursday"], maxOccurrences: 10 });
    expect(left(series(twice), "2027-01-18")).toBe(6);
    const fortnight = rule({ pattern: "BIWEEKLY", daysOfWeek: ["monday"], maxOccurrences: 10 });
    expect(left(series(fortnight), "2027-02-01")).toBe(8);
    const unnamed = rule({ maxOccurrences: 10 });
    expect(left(series(unnamed), "2027-01-18")).toBe(8);
  });

  it("counts months with fewer days", () => {
    const last = rule({ pattern: "MONTHLY", dayOfMonth: 31, maxOccurrences: 12 });
    expect(left(series(last, "2027-01-31T08:00:00Z"), "2027-04-30")).toBe(9);
    const yearly = rule({ pattern: "YEARLY", maxOccurrences: 5 });
    expect(left(series(yearly), "2029-01-04")).toBe(3);
  });
});

describe("dayIdAfterSave", () => {
  const save = {
    eventId: "series",
    savedId: "saved",
    scope: RecurrenceEditScope.ALL_EVENTS,
    dayKey: "2027-01-19",
    ruleChosen: false,
  };

  it("follows a day of the whole series to its new date", () => {
    expect(dayIdAfterSave(save)).toBe("series__occurrence__2027-01-19");
  });

  it("goes to the first day when the new rule may leave the opened one out", () => {
    expect(dayIdAfterSave({ ...save, ruleChosen: true })).toBe("series");
  });

  it("goes to the series that the following days became", () => {
    expect(dayIdAfterSave({ ...save, scope: RecurrenceEditScope.THIS_AND_FOLLOWING })).toBe(
      "saved",
    );
  });

  it("leaves a single day alone, which the server still finds by its date", () => {
    expect(dayIdAfterSave({ ...save, scope: RecurrenceEditScope.THIS_EVENT })).toBeNull();
  });
});
