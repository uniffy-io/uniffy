import { describe, expect, it } from "vitest";
import { calendarUiReducer, selectEvent } from "@/features/calendar/store/calendarUiSlice";
import { updateEvent } from "@/features/calendar/store/calendarThunks";
import type { CalendarEvent, RecurrenceConfig } from "@/features/calendar/types";

describe("recurring event selection", () => {
  const saved = { id: "override" } as CalendarEvent;
  const action = updateEvent.fulfilled(saved, "request", {
    eventId: "series_2026-10-19",
    recurrenceEditScope: "this_event",
  });

  it("follows the saved occurrence instead of its expanded ID", () => {
    const state = calendarUiReducer(undefined, selectEvent("series_2026-10-19"));
    expect(calendarUiReducer(state, action).selectedEventId).toBe("override");
  });

  it.each([null, "different-event"])("preserves a selection changed during save: %s", (id) => {
    const state = calendarUiReducer(undefined, selectEvent(id));
    expect(calendarUiReducer(state, action).selectedEventId).toBe(id);
  });

  describe("when the whole series moved", () => {
    const opened = "series__occurrence__2026-10-19";
    const select = (startTime: string | undefined, seriesStart: string) =>
      calendarUiReducer(
        calendarUiReducer(undefined, selectEvent(opened)),
        updateEvent.fulfilled(
          { id: "series", startTime: seriesStart, timezone: "Europe/Sofia" } as CalendarEvent,
          "request",
          {
            eventId: opened,
            startTime,
            recurrenceEditScope: "all_events",
            occurrenceDate: "2026-10-19",
          },
        ),
      ).selectedEventId;

    it("follows the open event to its new day", () => {
      expect(select("2026-10-20T07:00:00.000Z", "2026-10-06T07:00:00.000Z")).toBe(
        "series__occurrence__2026-10-20",
      );
    });

    it("names the first event by the series alone", () => {
      expect(select("2026-10-20T07:00:00.000Z", "2026-10-20T07:00:00.000Z")).toBe("series");
    });

    it("stays where it is when no day changed", () => {
      expect(select(undefined, "2026-10-05T07:00:00.000Z")).toBe(opened);
    });
  });

  describe("when the rule of the series changed", () => {
    const opened = "series__occurrence__2026-10-19";
    const select = (recurrence: RecurrenceConfig, startTime = "2026-10-05T07:00:00.000Z") =>
      calendarUiReducer(
        calendarUiReducer(undefined, selectEvent(opened)),
        updateEvent.fulfilled(
          {
            id: "series",
            startTime,
            timezone: "Europe/Sofia",
            recurrence,
          } as CalendarEvent,
          "request",
          { eventId: opened, recurrence },
        ),
      ).selectedEventId;

    it("stays on the open event while the rule still has it", () => {
      expect(select({ pattern: "biweekly", interval: 1 })).toBe(opened);
    });

    it("goes to the first event when the open one is gone", () => {
      expect(select({ pattern: "none", interval: 1 })).toBe("series");
      expect(select({ pattern: "yearly", interval: 1 })).toBe("series");
    });

    it("names the open event by the series once it is the first one", () => {
      const weekly = { pattern: "weekly", interval: 1 } as const;
      expect(select(weekly, "2026-10-19T07:00:00.000Z")).toBe("series");
    });
  });
});
