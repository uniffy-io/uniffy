import { describe, expect, it, vi } from "vitest";
import {
  buildMonthWeeks,
  clockLabel,
  dayHasConflict,
  eventMinutes,
  groupEventsByDay,
  layoutAllDayBars,
  layoutTimedEvents,
  narrowTitle,
  openingHour,
  overlappingIds,
  packEventColumns,
} from "@features/calendar/calendarLayout";
import type { SerializedEvent } from "@features/calendar/calendarSerializer";
import { eventTimeLabel } from "@features/calendar/eventDisplay";
import { localDayKey } from "@shared/lib/zonedTime";

vi.mock("@core/datetimePrefs", () => ({ getEffectiveTimeZone: () => "UTC" }));

const span = (id: string, startMin: number, endMin: number) => ({ id, startMin, endMin });

function event(id: string, start: string, end: string, isAllDay = false): SerializedEvent {
  return { id, startTime: start, endTime: end, isAllDay } as SerializedEvent;
}

describe("packEventColumns", () => {
  it("gives events that do not touch the whole width", () => {
    const placed = packEventColumns([span("a", 60, 120), span("b", 120, 180)]);
    expect(placed.get("a")).toEqual({ colIndex: 0, colCount: 1 });
    expect(placed.get("b")).toEqual({ colIndex: 0, colCount: 1 });
  });

  it("reuses a column that is free again inside one cluster", () => {
    const placed = packEventColumns([
      span("short", 540, 570),
      span("long", 540, 630),
      span("later", 600, 660),
      span("third", 615, 630),
    ]);
    expect(placed.get("short")?.colIndex).not.toBe(placed.get("long")?.colIndex);
    expect(placed.get("later")?.colIndex).toBe(placed.get("short")?.colIndex);
    expect(placed.get("third")).toEqual({ colIndex: 2, colCount: 3 });
    expect(new Set([...placed.values()].map((place) => place.colCount))).toEqual(new Set([3]));
  });

  it("starts a new cluster after a gap", () => {
    const placed = packEventColumns([span("a", 0, 60), span("b", 30, 90), span("c", 90, 120)]);
    expect(placed.get("a")?.colCount).toBe(2);
    expect(placed.get("c")).toEqual({ colIndex: 0, colCount: 1 });
  });

  it("does not depend on the order it is given", () => {
    const spans = [span("a", 0, 60), span("b", 30, 90), span("c", 45, 50)];
    expect(packEventColumns([...spans].reverse())).toEqual(packEventColumns(spans));
  });
});

describe("overlappingIds", () => {
  it("names both sides of an overlap and nobody else", () => {
    const ids = overlappingIds([
      span("long", 0, 300),
      span("inside", 60, 90),
      span("alsoInside", 120, 150),
      span("after", 300, 330),
    ]);
    expect(ids).toEqual(new Set(["long", "inside", "alsoInside"]));
  });
});

describe("day layout", () => {
  const day = "2027-02-15";
  const morning = event("morning", "2027-02-15T09:00:00Z", "2027-02-15T10:00:00Z");
  const overlap = event("overlap", "2027-02-15T09:30:00Z", "2027-02-15T10:30:00Z");
  const night = event("night", "2027-02-15T22:00:00Z", "2027-02-16T00:00:00Z");
  const holiday = event("holiday", "2027-02-15T00:00:00Z", "2027-02-15T23:59:00Z", true);

  it("fills the day to its end when an event ends at midnight", () => {
    expect(eventMinutes(night)).toEqual({ startMin: 1320, endMin: 1440 });
  });

  it("keeps all-day events off the hours", () => {
    const blocks = layoutTimedEvents([morning, holiday], day, () => true);
    expect(blocks.map((block) => block.event.id)).toEqual(["morning"]);
  });

  it("flags double booking only for events that count", () => {
    const flagged = (counts: (candidate: SerializedEvent) => boolean) =>
      layoutTimedEvents([morning, overlap], day, counts).map((block) => block.conflict);
    expect(flagged(() => true)).toEqual([true, true]);
    expect(flagged((candidate) => candidate.id === "morning")).toEqual([false, false]);
    expect(dayHasConflict([morning, overlap, holiday], () => true)).toBe(true);
    expect(dayHasConflict([morning, holiday], () => true)).toBe(false);
  });

  it("puts an event of several days under each of them, in the order of the clock", () => {
    const trip = event("trip", "2027-02-14T08:00:00Z", "2027-02-16T18:00:00Z");
    const byDay = groupEventsByDay([morning, trip]);
    expect([...byDay.keys()].sort()).toEqual(["2027-02-14", "2027-02-15", "2027-02-16"]);
    expect(byDay.get(day)?.map((item) => item.id)).toEqual(["trip", "morning"]);
  });

  it("lists an event that ends at midnight under its own day only", () => {
    expect([...groupEventsByDay([night]).keys()]).toEqual([day]);
    expect(layoutTimedEvents([night], "2027-02-16", () => true)).toEqual([]);
  });

  it("does not walk through years for a broken end date", () => {
    const broken = event("broken", "2027-02-14T08:00:00Z", "2090-01-01T00:00:00Z");
    expect(groupEventsByDay([broken]).size).toBe(62);
  });
});

describe("layoutAllDayBars", () => {
  const week = ["15", "16", "17", "18", "19", "20", "21"].map((date) => `2027-02-${date}`);

  it("cuts a bar at the edges of the week and shares rows", () => {
    const { bars, rowCount } = layoutAllDayBars(
      [
        event("before", "2027-02-10T00:00:00Z", "2027-02-16T23:00:00Z", true),
        event("middle", "2027-02-16T00:00:00Z", "2027-02-18T23:00:00Z", true),
        event("after", "2027-02-19T00:00:00Z", "2027-02-25T23:00:00Z", true),
        event("gone", "2027-02-01T00:00:00Z", "2027-02-03T23:00:00Z", true),
      ],
      week,
    );
    expect(
      bars.map(({ event: { id }, startCol, endCol, row }) => [id, startCol, endCol, row]),
    ).toEqual([
      ["before", 0, 1, 0],
      ["middle", 1, 3, 1],
      ["after", 4, 6, 0],
    ]);
    expect(rowCount).toBe(2);
  });
});

describe("buildMonthWeeks", () => {
  it("covers the month with whole weeks", () => {
    const weeks = buildMonthWeeks(new Date(2026, 11, 31), 1);
    expect(weeks).toHaveLength(5);
    expect(localDayKey(weeks[0][0].date)).toBe("2026-11-30");
    expect(localDayKey(weeks[4][6].date)).toBe("2027-01-03");
    expect(weeks.flat().filter((cell) => cell.inMonth)).toHaveLength(31);
  });

  it("needs four weeks for a February that starts them", () => {
    expect(buildMonthWeeks(new Date(2027, 1, 1), 1)).toHaveLength(4);
    expect(buildMonthWeeks(new Date(2027, 1, 1), 0)).toHaveLength(5);
  });
});

describe("times", () => {
  it("opens a little before now, or before the first event of another day", () => {
    expect(openingHour([{ startMin: 540 }], 780)).toBe(12);
    expect(openingHour([{ startMin: 600 }, { startMin: 540 }])).toBe(8);
    expect(openingHour([])).toBe(7);
    expect(openingHour([], 10)).toBe(0);
  });

  it("writes a clock and a range", () => {
    expect([0, 720, 870].map(clockLabel)).toEqual(["12:00 AM", "12:00 PM", "2:30 PM"]);
    const label = (startTimeFormatted: string, endTimeFormatted: string) =>
      eventTimeLabel({ isAllDay: false, startTimeFormatted, endTimeFormatted });
    expect(label("9:00 AM", "9:30 AM")).toBe("9:00 to 9:30 AM");
    expect(label("11:30 AM", "1:00 PM")).toBe("11:30 AM to 1:00 PM");
    expect(label("14:00", "15:00")).toBe("14:00 to 15:00");
  });
});

describe("narrowTitle", () => {
  it("starts lines with whole words only", () => {
    expect(narrowTitle("Weekly retrospective", 7, 4)).toEqual(["Weekly", "retrospective"]);
  });

  it("fills a line while words fit", () => {
    expect(narrowTitle("1:1 with Ana Petrova", 9, 4)).toEqual(["1:1 with", "Ana", "Petrova"]);
  });

  it("leaves the rest on the last line", () => {
    expect(narrowTitle("Mobile design review", 6, 1)).toEqual(["Mobile design review"]);
    expect(narrowTitle("Mobile design review", 6, 2)).toEqual(["Mobile", "design review"]);
  });
});
