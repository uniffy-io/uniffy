import { EventActivityAction } from "@uniffy/proto/cal/v1/calendar_pb";
import { describe, expect, it, vi } from "vitest";
import { activityText } from "@features/calendar/eventActivity";

vi.mock("@core/datetimePrefs", () => ({
  getEffectiveTimeZone: () => "America/New_York",
  getWeekStartsOn: () => 1,
}));

describe("activityText", () => {
  const removed = (previousValue: string) =>
    activityText({
      action: EventActivityAction.RECURRENCE_CHANGED,
      fieldId: "removed_days",
      previousValue,
    });

  it("names the days a new rule took away", () => {
    expect(removed("2027-01-14")).toBe(
      "removed the edited event on Thu, Jan 14, 2027, which the new rule leaves out",
    );
    expect(removed("2027-01-14, 2027-01-21")).toBe(
      "removed the edited events on Thu, Jan 14, 2027; Thu, Jan 21, 2027, which the new rule leaves out",
    );
  });

  it("has words for a change it does not know", () => {
    expect(activityText({ action: EventActivityAction.RECURRENCE_CHANGED })).toBe(
      "changed the recurrence",
    );
    expect(activityText({ action: 99 })).toBe("updated the event");
  });
});
