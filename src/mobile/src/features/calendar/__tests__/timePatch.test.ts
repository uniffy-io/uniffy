import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SerializedRecurrence } from "@features/calendar/calendarSerializer";
import {
  allDaySpan,
  occurrenceSpan,
  shiftDays,
  spanOf,
  startAt,
  timeInput,
} from "@features/calendar/eventTimes";
import type { EventSpan } from "@features/calendar/eventTimes";
import { timePatch } from "@features/calendar/timePatch";
import { instantFromZonedWall } from "@shared/lib/zonedTime";

const zone = vi.hoisted(() => ({ display: "Europe/Sofia" }));
vi.mock("@core/datetimePrefs", () => ({ getEffectiveTimeZone: () => zone.display }));

beforeEach(() => {
  zone.display = "Europe/Sofia";
});

const HOUR_MS = 60 * 60_000;

const at = (day: string, time: string, timeZone?: string) =>
  instantFromZonedWall(day, time, timeZone);

function stored(start: Date, end: Date, isAllDay = false, timezone = "Europe/Sofia") {
  return { startTime: start.toISOString(), endTime: end.toISOString(), isAllDay, timezone };
}

type Stored = ReturnType<typeof stored> & { recurrence?: SerializedRecurrence };

/** What a save writes when the form opened on `opened` and holds `next`. */
function edit(event: Stored, next: Partial<EventSpan & { isAllDay: boolean }>, day?: string) {
  const opened = occurrenceSpan(event, day);
  return timePatch({
    stored: event,
    opened,
    next: { ...opened, isAllDay: event.isAllDay, ...next },
    wholeSeries: false,
  });
}

const NOTHING = { startTime: undefined, endTime: undefined, isAllDay: undefined };

describe("what an edit writes", () => {
  const trip = stored(at("2027-02-15", "09:00"), at("2027-02-17", "17:00"));
  const vacation = stored(at("2027-02-15", "00:00"), at("2027-02-19", "23:59"), true);

  it("leaves the time out when only something else changed", () => {
    expect(edit(trip, {})).toEqual(NOTHING);
    expect(edit(vacation, {})).toEqual(NOTHING);
    // Half past three happens twice that night, and the second one has to survive a new title.
    const secondHalfPast = new Date("2027-10-31T01:30:00Z");
    expect(edit(stored(secondHalfPast, at("2027-10-31", "09:00")), {})).toEqual(NOTHING);
  });

  it("writes both ends when the start moved", () => {
    const next = startAt(spanOf(trip), at("2027-02-16", "09:00"));
    expect(edit(trip, next)).toEqual({
      ...NOTHING,
      startTime: at("2027-02-16", "09:00").toISOString(),
      endTime: at("2027-02-18", "17:00").toISOString(),
    });
  });

  it("writes only the end when only the end changed", () => {
    expect(edit(trip, { end: at("2027-02-18", "17:00") })).toEqual({
      ...NOTHING,
      endTime: at("2027-02-18", "17:00").toISOString(),
    });
  });

  it("turns a timed event into whole days in the zone of the event", () => {
    const abroad = { ...trip, timezone: "America/New_York" };
    expect(edit(abroad, { isAllDay: true })).toEqual({
      startTime: at("2027-02-15", "00:00", "America/New_York").toISOString(),
      endTime: at("2027-02-17", "23:59", "America/New_York").toISOString(),
      isAllDay: true,
    });
  });

  it("turns whole days into a timed event without touching its ends", () => {
    expect(edit(vacation, { isAllDay: false })).toEqual({ ...NOTHING, isAllDay: false });
  });
});

describe("what an edit of a series writes", () => {
  const series = stored(at("2027-02-01", "09:00"), at("2027-02-03", "17:00"));
  const openedOn = "2027-02-15";
  const opened = occurrenceSpan(series, openedOn);

  function editSeries(
    next: Partial<EventSpan & { isAllDay: boolean }>,
    event: Stored = series,
    day = openedOn,
  ) {
    const first = occurrenceSpan(event, day);
    return timePatch({
      stored: event,
      opened: first,
      next: { ...first, isAllDay: event.isAllDay, ...next },
      wholeSeries: true,
    });
  }

  it("opens a day of it at the hour and with the length of the first one", () => {
    expect(opened).toEqual({ start: at("2027-02-15", "09:00"), end: at("2027-02-17", "17:00") });
    expect(occurrenceSpan(series, "2027-02-01")).toEqual(spanOf(series));
    expect(timeInput(occurrenceSpan(series, "2027-04-05").start)).toBe("09:00");
  });

  it("compares one day with the day that was open", () => {
    expect(edit(series, {}, openedOn)).toEqual(NOTHING);
    expect(edit(series, startAt(opened, at("2027-02-15", "10:00")), openedOn)).toEqual({
      ...NOTHING,
      startTime: at("2027-02-15", "10:00").toISOString(),
      endTime: at("2027-02-17", "18:00").toISOString(),
    });
  });

  it("leaves the first day alone when no time changed", () => {
    expect(editSeries({})).toEqual(NOTHING);
  });

  it("writes a new hour on the first day, not on the one that was open", () => {
    expect(editSeries(startAt(opened, at("2027-02-15", "10:00")))).toEqual({
      ...NOTHING,
      startTime: at("2027-02-01", "10:00").toISOString(),
      endTime: at("2027-02-03", "18:00").toISOString(),
    });
  });

  it("keeps the clock of the event while only the one of the reader has changed", () => {
    const meeting = stored(at("2027-01-04", "10:00"), at("2027-01-04", "11:00"));
    zone.display = "America/New_York";
    // New York is on summer time by then and Sofia is not.
    const first = occurrenceSpan(meeting, "2027-03-15");
    const written = timePatch({
      stored: meeting,
      opened: first,
      next: { ...startAt(first, new Date(first.start.getTime() + HOUR_MS)), isAllDay: false },
      wholeSeries: true,
    });
    expect(written.startTime).toBe(at("2027-01-04", "11:00", "Europe/Sofia").toISOString());
    expect(written.endTime).toBe(at("2027-01-04", "12:00", "Europe/Sofia").toISOString());
  });

  it("moves the first day by as many days as the open one", () => {
    expect(editSeries(startAt(opened, at("2027-02-17", "09:00")))).toEqual({
      ...NOTHING,
      startTime: at("2027-02-03", "09:00").toISOString(),
      endTime: at("2027-02-05", "17:00").toISOString(),
    });
  });

  it("moves the first day of a monthly or yearly series to the same date, not by days", () => {
    const moveFirst = (
      recurrence: Partial<SerializedRecurrence>,
      days: [string, string, string],
    ) => {
      const [first, from, to] = days;
      const event = {
        ...stored(at(first, "09:00"), at(first, "10:00")),
        recurrence: { interval: 1, daysOfWeek: [], ...recurrence } as SerializedRecurrence,
      };
      return editSeries(startAt(occurrenceSpan(event, from), at(to, "09:00")), event, from);
    };
    const monthly = { pattern: "MONTHLY", dayOfMonth: 25 };
    expect(moveFirst(monthly, ["2026-11-25", "2027-01-25", "2027-02-02"]).startTime).toBe(
      at("2026-12-02", "09:00").toISOString(),
    );
    const last = { pattern: "MONTHLY", dayOfMonth: 31 };
    expect(moveFirst(last, ["2027-01-31", "2027-02-28", "2027-02-26"]).startTime).toBe(
      at("2027-01-26", "09:00").toISOString(),
    );
    const yearly = { pattern: "YEARLY" };
    expect(moveFirst(yearly, ["2027-02-27", "2028-02-27", "2028-03-01"]).startTime).toBe(
      at("2027-03-01", "09:00").toISOString(),
    );
  });

  it("leaves the first day on its date when only the hour changed in a shorter month", () => {
    const monthly = {
      ...stored(at("2027-01-31", "09:00"), at("2027-01-31", "10:00")),
      recurrence: { pattern: "MONTHLY", interval: 1, daysOfWeek: [], dayOfMonth: 31 },
    };
    const day = "2027-02-28";
    const later = startAt(occurrenceSpan(monthly, day), at(day, "14:00"));
    expect(editSeries(later, monthly, day)).toEqual({
      ...NOTHING,
      startTime: at("2027-01-31", "14:00").toISOString(),
      endTime: at("2027-01-31", "15:00").toISOString(),
    });
  });

  it("changes the length of the first day", () => {
    expect(editSeries({ end: at("2027-02-16", "12:00") })).toEqual({
      ...NOTHING,
      endTime: at("2027-02-02", "12:00").toISOString(),
    });
  });

  it("moves both dates of a monthly series of whole days", () => {
    const { start, end } = allDaySpan({ startKey: "2026-11-25", endKey: "2026-11-26" });
    const event = {
      ...stored(start, end, true),
      recurrence: { pattern: "MONTHLY", interval: 1, daysOfWeek: [], dayOfMonth: 25 },
    };
    const first = occurrenceSpan(event, "2027-01-25");
    const next = {
      start: shiftDays(first.start, 8, "Europe/Sofia"),
      end: shiftDays(first.end, 9, "Europe/Sofia"),
    };
    expect(editSeries(next, event, "2027-01-25")).toEqual({
      ...NOTHING,
      startTime: at("2026-12-02", "00:00").toISOString(),
      endTime: at("2026-12-04", "23:59").toISOString(),
    });
  });

  it("keeps whole days whole", () => {
    const { start, end } = allDaySpan({ startKey: "2027-02-01", endKey: "2027-02-02" });
    const weekend = stored(start, end, true);
    const first = occurrenceSpan(weekend, openedOn);
    const longer = shiftDays(first.end, 1, "Europe/Sofia");
    expect(editSeries({ end: longer }, weekend)).toEqual({
      ...NOTHING,
      endTime: at("2027-02-03", "23:59").toISOString(),
    });
    expect(editSeries({ isAllDay: true })).toEqual({
      startTime: at("2027-02-01", "00:00").toISOString(),
      endTime: at("2027-02-03", "23:59").toISOString(),
      isAllDay: true,
    });
  });
});
