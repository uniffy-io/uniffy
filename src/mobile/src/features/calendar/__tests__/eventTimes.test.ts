import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  durationLabel,
  endAfter,
  endAt,
  eventDays,
  firstOccurrenceDate,
  minutesBetween,
  nextHalfHour,
  shiftDays,
  spanDays,
  startAt,
  timeInput,
} from "@features/calendar/eventTimes";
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

describe("event times", () => {
  it("reads the clock of the display zone", () => {
    expect(timeInput(new Date("2027-02-14T22:30:00Z"))).toBe("00:30");
  });

  it("puts an end that is not after the start on the next day", () => {
    const start = at("2027-02-15", "20:00");
    expect(endAt(start, "2027-02-15", "21:30")).toEqual(at("2027-02-15", "21:30"));
    expect(endAt(start, "2027-02-15", "00:00")).toEqual(at("2027-02-16", "00:00"));
    expect(endAt(start, "2027-02-15", "20:00")).toEqual(at("2027-02-16", "20:00"));
  });

  it("keeps the last day of a longer event when its end time changes", () => {
    const start = at("2027-02-15", "09:00");
    expect(endAt(start, "2027-02-17", "08:00")).toEqual(at("2027-02-17", "08:00"));
  });

  it("finds the end after a number of minutes, over midnight too", () => {
    expect(timeInput(endAfter(at("2027-02-15", "23:30"), 60))).toBe("00:30");
  });

  it("starts at the next half hour", () => {
    const minute = (minutes: number) => new Date(2027, 1, 15, 9, minutes);
    expect(nextHalfHour(minute(10))).toEqual(minute(30));
    expect(nextHalfHour(minute(45))).toEqual(new Date(2027, 1, 15, 10));
  });
});

describe("another start", () => {
  it("keeps the length of an event of several days", () => {
    const trip = { start: at("2027-02-15", "09:00"), end: at("2027-02-17", "17:00") };
    expect(startAt(trip, at("2027-02-16", "10:00"))).toEqual({
      start: at("2027-02-16", "10:00"),
      end: at("2027-02-18", "18:00"),
    });
  });

  it("keeps the length of an event over midnight", () => {
    const night = { start: at("2027-02-15", "22:00"), end: at("2027-02-16", "02:00") };
    expect(startAt(night, at("2027-02-15", "20:00")).end).toEqual(at("2027-02-16", "00:00"));
  });

  it("keeps the real length over the night the clocks change", () => {
    const night = { start: at("2027-03-26", "22:00"), end: at("2027-03-27", "06:00") };
    const moved = startAt(night, at("2027-03-27", "22:00"));
    expect(minutesBetween(moved)).toBe(8 * 60);
    expect(timeInput(moved.end)).toBe("07:00");
  });
});

describe("the days of an event", () => {
  it("counts an end on midnight to the day before", () => {
    const party = { start: at("2027-02-15", "20:00"), end: at("2027-02-16", "00:00") };
    expect(spanDays(party)).toEqual({ startKey: "2027-02-15", endKey: "2027-02-15" });
  });

  it.each(["Europe/Sofia", "America/New_York", "Asia/Tokyo"])(
    "keeps an all-day date for a reader in %s",
    (display) => {
      zone.display = display;
      const holiday = stored(
        new Date("2026-12-24T00:00:00Z"),
        new Date("2026-12-26T00:00:00Z"),
        true,
        "UTC",
      );
      expect(eventDays(holiday)).toEqual({ startKey: "2026-12-24", endKey: "2026-12-25" });
    },
  );

  it("reads a timed event on the calendar of the reader", () => {
    const late = stored(at("2027-02-15", "01:00"), at("2027-02-15", "02:00"));
    zone.display = "America/New_York";
    expect(eventDays(late)).toEqual({ startKey: "2027-02-14", endKey: "2027-02-14" });
    expect(firstOccurrenceDate(late)).toBe("2027-02-15");
  });

  it("falls back to the display zone for a zone it does not know", () => {
    const odd = stored(at("2027-02-15", "00:00"), at("2027-02-15", "23:59"), true, "Not/AZone");
    expect(eventDays(odd)).toEqual({ startKey: "2027-02-15", endKey: "2027-02-15" });
  });

  it("does not run backwards when the end is broken", () => {
    const broken = stored(at("2027-02-15", "09:00"), at("2027-02-10", "09:00"));
    expect(eventDays(broken)).toEqual({ startKey: "2027-02-15", endKey: "2027-02-15" });
  });
});

describe("shiftDays", () => {
  it("keeps the clock time over a change of the clocks", () => {
    const before = at("2027-03-27", "09:00");
    const after = shiftDays(before, 1, "Europe/Sofia");
    expect(after).toEqual(at("2027-03-28", "09:00"));
    expect(after.getTime() - before.getTime()).toBe(23 * HOUR_MS);
  });
});

describe("durationLabel", () => {
  it("names the parts that count", () => {
    expect([0, 45, 60, 90, 1440, 56 * 60, 1440 + 5].map(durationLabel)).toEqual([
      "0m",
      "45m",
      "1h",
      "1h 30m",
      "1d",
      "2d 8h",
      "1d 5m",
    ]);
  });
});
