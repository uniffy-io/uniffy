import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RecurrenceConfig } from "@/features/calendar/types";
import { instantAtClock } from "@/features/calendar/utils/dateUtils";
import { editOfSeries, seriesReach } from "@/features/calendar/utils/seriesEdit";
import { setPreferredTimeZone } from "@/shared/utils/timezone";

const SOFIA = "Europe/Sofia";
const NEW_YORK = "America/New_York";

beforeEach(() => setPreferredTimeZone(SOFIA));
afterEach(() => setPreferredTimeZone(null));

/** "2027-01-25 10:00" on the clock of a zone. */
function at(moment: string, zone = SOFIA): string {
  const [day, clock] = moment.split(" ");
  return instantAtClock(day, `${clock}:00`, zone).toISOString();
}

function series(
  start: string,
  end: string,
  recurrence: Partial<RecurrenceConfig> = {},
  isAllDay = false,
) {
  return {
    startTime: at(start),
    endTime: at(end),
    isAllDay,
    timezone: SOFIA,
    recurrence: { pattern: "weekly", interval: 1, ...recurrence } as RecurrenceConfig,
  };
}

type Series = ReturnType<typeof series>;
type Times = { startTime?: string; endTime?: string; recurrence?: RecurrenceConfig };

const everyEvent = (event: Series, day: string, times: Times) =>
  editOfSeries(event, { ...times, recurrenceEditScope: "all_events", occurrenceDate: day });

const fromHereOn = (event: Series, day: string, times: Times) =>
  editOfSeries(event, { ...times, recurrenceEditScope: "this_and_following", occurrenceDate: day });

const span = (start: string, end: string) => ({ startTime: at(start), endTime: at(end) });

describe("seriesReach", () => {
  const first = { startTime: at("2027-01-11 01:00"), timezone: SOFIA };

  it("names the first event of a series by its day on the clock of the event", () => {
    setPreferredTimeZone(NEW_YORK);
    expect(seriesReach(first, "this_event")).toEqual({
      recurrenceEditScope: "this_event",
      occurrenceDate: "2027-01-11",
    });
  });

  it("takes everything from the first event on as the whole series", () => {
    expect(seriesReach(first, "this_and_following").recurrenceEditScope).toBe("all_events");
    expect(seriesReach({ ...first, occurrenceDate: "2027-01-25" }, "this_and_following")).toEqual({
      recurrenceEditScope: "this_and_following",
      occurrenceDate: "2027-01-25",
    });
  });
});

describe("a new time for every event of a series", () => {
  const meeting = series("2027-01-11 10:00", "2027-01-11 11:00", { daysOfWeek: ["monday"] });

  it("moves the first event to the new hour and leaves it on its day", () => {
    expect(
      everyEvent(meeting, "2027-01-25", span("2027-01-25 14:00", "2027-01-25 15:00")),
    ).toMatchObject({ ...span("2027-01-11 14:00", "2027-01-11 15:00"), recurrence: undefined });
  });

  it("changes only the end when only the end changed", () => {
    expect(everyEvent(meeting, "2027-01-25", { endTime: at("2027-01-25 12:30") })).toMatchObject({
      startTime: undefined,
      endTime: at("2027-01-11 12:30"),
      recurrence: undefined,
    });
  });

  it("does the same from the first event", () => {
    expect(
      everyEvent(meeting, "2027-01-11", span("2027-01-12 14:00", "2027-01-12 15:00")),
    ).toMatchObject({
      ...span("2027-01-12 14:00", "2027-01-12 15:00"),
      recurrence: { daysOfWeek: ["tuesday"] },
    });
  });

  it("keeps an event over midnight and one of several days as long as it is", () => {
    const night = series("2027-01-11 22:00", "2027-01-12 02:00");
    expect(
      everyEvent(night, "2027-01-25", span("2027-01-25 23:30", "2027-01-26 03:30")),
    ).toMatchObject(span("2027-01-11 23:30", "2027-01-12 03:30"));
    expect(everyEvent(night, "2027-01-25", { endTime: at("2027-01-25 23:30") })).toMatchObject({
      endTime: at("2027-01-11 23:30"),
    });
    const conference = series("2027-01-11 09:00", "2027-01-13 17:00");
    expect(
      everyEvent(conference, "2027-01-25", span("2027-01-25 10:00", "2027-01-27 18:00")),
    ).toMatchObject(span("2027-01-11 10:00", "2027-01-13 18:00"));
  });

  it("keeps the hour of the event over a change of the clocks", () => {
    expect(
      everyEvent(meeting, "2027-04-05", span("2027-04-05 14:00", "2027-04-05 15:00")),
    ).toMatchObject(span("2027-01-11 14:00", "2027-01-11 15:00"));
  });

  it("keeps that hour while only the clock of the viewer has changed", () => {
    setPreferredTimeZone(NEW_YORK);
    // 10:00 in Sofia is 04:00 in New York on this day, and 03:00 in January.
    expect(
      everyEvent(meeting, "2027-03-15", {
        startTime: at("2027-03-15 05:00", NEW_YORK),
        endTime: at("2027-03-15 06:00", NEW_YORK),
      }),
    ).toMatchObject(span("2027-01-11 11:00", "2027-01-11 12:00"));
  });

  it("does not take the longer night of a change of the clocks for a longer event", () => {
    const night = series("2027-03-06 22:00", "2027-03-07 06:00");
    // Eight hours from 22:00 end at 07:00 that night.
    expect(
      everyEvent(night, "2027-03-27", span("2027-03-27 21:00", "2027-03-28 06:00")),
    ).toMatchObject(span("2027-03-06 21:00", "2027-03-07 05:00"));
    expect(everyEvent(night, "2027-03-27", { endTime: at("2027-03-28 05:00") })).toMatchObject({
      endTime: at("2027-03-07 05:00"),
    });
  });

  it("leaves an edit alone that changes no time or only one event", () => {
    const title = { title: "Retro", recurrenceEditScope: "all_events" as const };
    expect(editOfSeries(meeting, { ...title, occurrenceDate: "2027-01-25" })).toEqual({
      ...title,
      occurrenceDate: "2027-01-25",
    });
    const moved = {
      ...span("2027-01-26 10:00", "2027-01-26 11:00"),
      recurrenceEditScope: "this_event" as const,
      occurrenceDate: "2027-01-25",
    };
    expect(editOfSeries(meeting, moved)).toBe(moved);
  });
});

describe("a new day for every event of a series", () => {
  const moveDay = (
    rule: Partial<RecurrenceConfig>,
    [first, from, to]: [first: string, from: string, to: string],
  ) => {
    const event = series(`${first} 10:00`, `${first} 11:00`, rule);
    const edit = everyEvent(event, from, span(`${to} 10:00`, `${to} 11:00`));
    return { ...edit, day: edit.startTime?.slice(0, 10) };
  };

  it("moves the first day by as many days and takes the weekday along", () => {
    expect(
      moveDay({ daysOfWeek: ["monday"] }, ["2027-01-11", "2027-01-25", "2027-01-26"]),
    ).toMatchObject({
      ...span("2027-01-12 10:00", "2027-01-12 11:00"),
      recurrence: { pattern: "weekly", daysOfWeek: ["tuesday"] },
    });
    expect(
      moveDay({ daysOfWeek: ["monday"] }, ["2027-01-11", "2027-01-25", "2027-01-24"]),
    ).toMatchObject({ day: "2027-01-10", recurrence: { daysOfWeek: ["sunday"] } });
  });

  it("moves every weekday of the rule, or the first event would be lost", () => {
    expect(
      moveDay({ daysOfWeek: ["monday", "tuesday"] }, ["2027-01-11", "2027-01-25", "2027-01-26"]),
    ).toMatchObject({ day: "2027-01-12", recurrence: { daysOfWeek: ["tuesday", "wednesday"] } });
    expect(
      moveDay({ daysOfWeek: ["wednesday", "sunday"] }, ["2027-01-13", "2027-01-24", "2027-01-25"]),
    ).toMatchObject({ day: "2027-01-14", recurrence: { daysOfWeek: ["thursday", "monday"] } });
  });

  it("keeps the weekdays when the day stays in its week position", () => {
    expect(
      moveDay({ daysOfWeek: ["monday"] }, ["2027-01-11", "2027-01-25", "2027-02-01"]),
    ).toMatchObject({ day: "2027-01-18", recurrence: { daysOfWeek: ["monday"] } });
  });

  it("moves the last day of the rule too, so no event falls out at the end", () => {
    const { recurrence } = moveDay({ daysOfWeek: ["monday"], endDate: at("2027-02-08 00:00") }, [
      "2027-01-11",
      "2027-01-25",
      "2027-01-26",
    ]);
    expect(recurrence?.endDate).toBe(at("2027-02-09 00:00"));
  });

  it("moves a monthly series to the new date, whatever the length of the months", () => {
    expect(
      moveDay({ pattern: "monthly", dayOfMonth: 25 }, ["2026-11-25", "2027-01-25", "2027-02-02"]),
    ).toMatchObject({ day: "2026-12-02", recurrence: { dayOfMonth: 2 } });
    expect(
      moveDay({ pattern: "monthly" }, ["2027-01-25", "2027-02-25", "2027-02-26"]),
    ).toMatchObject({ day: "2027-01-26", recurrence: { dayOfMonth: 26 } });
  });

  it("knows the last day of a short month as day 31", () => {
    expect(
      moveDay({ pattern: "monthly", dayOfMonth: 31 }, ["2027-01-31", "2027-02-28", "2027-02-26"]),
    ).toMatchObject({ day: "2027-01-26", recurrence: { dayOfMonth: 26 } });
  });

  it("moves the end of a monthly rule like its last event", () => {
    const end = (day: string) => at(`${day} 23:59`);
    const moved = (dayOfMonth: number, last: string, days: [string, string, string]) =>
      moveDay({ pattern: "monthly", dayOfMonth, endDate: end(last) }, days).recurrence?.endDate;
    expect(moved(25, "2027-03-25", ["2026-11-25", "2027-02-25", "2027-03-02"])).toBe(
      end("2027-04-02"),
    );
    // The one of March was past the end before and stays past it.
    expect(moved(25, "2027-03-24", ["2026-11-25", "2027-01-25", "2027-02-02"])).toBe(
      end("2027-03-02"),
    );
    expect(moved(31, "2027-02-28", ["2026-12-31", "2027-01-31", "2027-01-28"])).toBe(
      end("2027-02-28"),
    );
  });

  it("leaves the first event on its date when only the hour changed in a shorter month", () => {
    const monthly = series("2027-01-31 10:00", "2027-01-31 11:00", {
      pattern: "monthly",
      dayOfMonth: 31,
    });
    expect(
      everyEvent(monthly, "2027-02-28", span("2027-02-28 14:00", "2027-02-28 15:00")),
    ).toMatchObject({ ...span("2027-01-31 14:00", "2027-01-31 15:00"), recurrence: undefined });
  });

  it("moves a yearly series over a leap day to the same date", () => {
    expect(
      moveDay({ pattern: "yearly" }, ["2027-02-27", "2028-02-27", "2028-03-01"]),
    ).toMatchObject({ day: "2027-03-01" });
  });

  it("reads the days on the clock of the event, which is the one the server repeats by", () => {
    setPreferredTimeZone(NEW_YORK);
    const early = series("2027-01-12 01:00", "2027-01-12 02:00", { daysOfWeek: ["tuesday"] });
    // Monday evening for the viewer before and after, but another day in Sofia.
    expect(
      everyEvent(early, "2027-01-26", {
        startTime: at("2027-01-25 16:00", NEW_YORK),
        endTime: at("2027-01-25 17:00", NEW_YORK),
      }),
    ).toMatchObject({
      ...span("2027-01-11 23:00", "2027-01-12 00:00"),
      recurrence: { daysOfWeek: ["monday"] },
    });
  });
});

describe("whole days of a series", () => {
  const weekend = series(
    "2027-01-16 00:00",
    "2027-01-17 23:59",
    { daysOfWeek: ["saturday"] },
    true,
  );

  it("moves both dates by days, over a change of the clocks too", () => {
    expect(
      everyEvent(weekend, "2027-03-27", span("2027-03-28 00:00", "2027-03-30 00:59")),
    ).toMatchObject({
      ...span("2027-01-17 00:00", "2027-01-18 23:59"),
      recurrence: { daysOfWeek: ["sunday"] },
    });
  });

  it("changes the length by days", () => {
    expect(everyEvent(weekend, "2027-01-30", { endTime: at("2027-02-01 23:59") })).toMatchObject({
      startTime: undefined,
      endTime: at("2027-01-18 23:59"),
    });
  });

  it("changes the hour of one end alone", () => {
    expect(everyEvent(weekend, "2027-01-30", { startTime: at("2027-01-30 09:00") })).toMatchObject(
      span("2027-01-16 09:00", "2027-01-17 23:59"),
    );
  });
});

describe("a new time from one event on", () => {
  const limited = (rule: Partial<RecurrenceConfig>, start = "2027-01-04") =>
    series(`${start} 10:00`, `${start} 11:00`, rule);
  const left = (rule: Partial<RecurrenceConfig>, day: string, next: string, start?: string) =>
    fromHereOn(limited(rule, start), day, span(`${next} 10:00`, `${next} 11:00`)).recurrence
      ?.maxOccurrences;

  it("writes the time of that event and leaves the rule to the server", () => {
    const edit = span("2027-01-25 14:00", "2027-01-25 15:00");
    expect(
      fromHereOn(limited({ daysOfWeek: ["monday"], maxOccurrences: 10 }), "2027-01-25", edit),
    ).toMatchObject({ ...edit, recurrence: undefined });
  });

  it("takes the weekday along to another day", () => {
    const edit = span("2027-01-26 10:00", "2027-01-26 11:00");
    expect(fromHereOn(limited({ daysOfWeek: ["monday"] }), "2027-01-25", edit)).toMatchObject({
      ...edit,
      recurrence: { daysOfWeek: ["tuesday"] },
    });
  });

  it("sends what is left of a limited number of times with a new rule", () => {
    const weekly = { daysOfWeek: ["monday" as const], maxOccurrences: 10 };
    expect(left(weekly, "2027-01-25", "2027-01-26")).toBe(7);
    expect(
      left({ ...weekly, daysOfWeek: ["monday", "thursday"] }, "2027-01-18", "2027-01-19"),
    ).toBe(6);
    expect(left({ ...weekly, pattern: "biweekly" }, "2027-02-01", "2027-02-02")).toBe(8);
    expect(left({ maxOccurrences: 10 }, "2027-01-18", "2027-01-19")).toBe(8);
    expect(
      left(
        { pattern: "daily", daysOfWeek: ["monday", "friday"], maxOccurrences: 9 },
        "2027-01-11",
        "2027-01-12",
      ),
    ).toBe(7);
    expect(
      left(
        { pattern: "monthly", dayOfMonth: 31, maxOccurrences: 12 },
        "2027-04-30",
        "2027-04-29",
        "2027-01-31",
      ),
    ).toBe(9);
    expect(left({ pattern: "yearly", maxOccurrences: 5 }, "2029-01-04", "2029-01-05")).toBe(3);
  });
});
