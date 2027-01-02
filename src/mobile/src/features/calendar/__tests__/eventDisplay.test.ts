import { describe, expect, it } from "vitest";
import { recurrenceLabel } from "@features/calendar/eventDisplay";

describe("recurrenceLabel", () => {
  const label = (pattern: string, interval: number) =>
    recurrenceLabel({ pattern, interval, daysOfWeek: ["thursday", "monday"] }, "Europe/Sofia");

  it("says how often the server repeats a rule", () => {
    expect(label("WEEKLY", 1)).toBe("Weekly on Mon, Thu");
    expect(label("WEEKLY", 2)).toBe("Every 2 weeks on Mon, Thu");
    expect(label("BIWEEKLY", 1)).toBe("Every 2 weeks on Mon, Thu");
    expect(label("BIWEEKLY", 2)).toBe("Every 4 weeks on Mon, Thu");
  });

  it("names the last day on the clock of the event", () => {
    const daily = {
      pattern: "DAILY",
      interval: 1,
      daysOfWeek: [],
      endDate: "2027-01-15T22:30:00Z",
    };
    expect(recurrenceLabel(daily, "Europe/Sofia")).toMatch(/16/);
    expect(recurrenceLabel(daily, "America/New_York")).toMatch(/15/);
  });
});
