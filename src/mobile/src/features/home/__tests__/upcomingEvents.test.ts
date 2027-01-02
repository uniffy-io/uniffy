import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SerializedEvent } from "@features/calendar/calendarSerializer";
import { upcomingEvents } from "@features/home/upcomingEvents";

const zone = vi.hoisted(() => ({ display: "" }));
vi.mock("@core/datetimePrefs", () => ({ getEffectiveTimeZone: () => zone.display }));

beforeEach(() => {
  zone.display = "America/New_York";
});

const NOW = new Date("2026-03-11T09:00:00Z");

function event(
  id: string,
  startTime: string,
  endTime: string,
  rest: Partial<SerializedEvent> = {},
) {
  return { id, startTime, endTime, isAllDay: false, timezone: "UTC", ...rest } as SerializedEvent;
}

const placed = (events: SerializedEvent[], { now = NOW, limit = 10 } = {}) =>
  upcomingEvents(events, now, limit).map(({ event: { id }, dayKey }) => `${dayKey} ${id}`);

describe("upcomingEvents", () => {
  it("keeps the day of an all-day event for a reader in another zone", () => {
    const holiday = event("holiday", "2026-03-12T00:00:00Z", "2026-03-12T23:59:00Z", {
      isAllDay: true,
    });
    expect(placed([holiday])).toEqual(["2026-03-12 holiday"]);
  });

  it("keeps an all-day event until its day is over for the reader", () => {
    zone.display = "Asia/Tokyo";
    const holiday = event("holiday", "2026-03-10T11:00:00Z", "2026-03-11T10:59:00Z", {
      isAllDay: true,
      timezone: "Pacific/Auckland",
    });
    const evening = new Date("2026-03-11T12:00:00Z");
    expect(placed([holiday], { now: evening })).toEqual(["2026-03-11 holiday"]);
  });

  it("shows an event that still runs under today, in the order of their start", () => {
    const trip = event("trip", "2026-03-09T15:00:00Z", "2026-03-13T15:00:00Z");
    const call = event("call", "2026-03-11T15:00:00Z", "2026-03-11T15:30:00Z");
    const review = event("review", "2026-03-12T14:00:00Z", "2026-03-12T15:00:00Z");
    const ended = event("ended", "2026-03-11T07:00:00Z", "2026-03-11T08:00:00Z");
    expect(placed([review, call, ended, trip])).toEqual([
      "2026-03-11 trip",
      "2026-03-11 call",
      "2026-03-12 review",
    ]);
    expect(placed([review, call, ended, trip], { limit: 1 })).toEqual(["2026-03-11 trip"]);
  });

  it("shows the next date of a series and leaves the room to other events", () => {
    const daily = (day: number, rest: Partial<SerializedEvent> = {}) =>
      event(
        `standup__occurrence__2026-03-${day}`,
        `2026-03-${day}T15:00:00Z`,
        `2026-03-${day}T15:30:00Z`,
        rest,
      );
    const edited = daily(13, { id: "own-row", recurrenceId: "standup" });
    const review = event("review", "2026-03-14T14:00:00Z", "2026-03-14T15:00:00Z");
    expect(placed([daily(12), daily(11), edited, review])).toEqual([
      "2026-03-11 standup__occurrence__2026-03-11",
      "2026-03-14 review",
    ]);
  });
});
