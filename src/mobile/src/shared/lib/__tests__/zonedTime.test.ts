import { describe, expect, it } from "vitest";
import { formatDeadline } from "@shared/lib/zonedTime";

describe("formatDeadline", () => {
  const instant = new Date("2027-01-13T23:30:00Z");

  it("gives the day, the time and the zone of the moment", () => {
    expect(formatDeadline(instant, "UTC")).toMatch(/January 13, 2027.*11:30.PM UTC$/);
  });

  it("moves the day with the zone it is read in", () => {
    expect(formatDeadline(instant, "Asia/Tokyo")).toMatch(/January 14, 2027.*8:30.AM GMT\+9$/);
  });
});
