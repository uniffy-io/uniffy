import { describe, expect, it, vi } from "vitest";
import { formatCallDay } from "@features/calls/historyFormat";

vi.mock("@core/datetimePrefs", () => ({ getEffectiveTimeZone: () => "Europe/Sofia" }));

const NOW = new Date("2026-03-02T21:30:00Z");

describe("formatCallDay", () => {
  it("follows the time zone of the member, not of the device", () => {
    expect(formatCallDay("2026-03-01T22:30:00Z", NOW)).toBe("Today");
    expect(formatCallDay("2026-03-01T21:30:00Z", NOW)).toBe("Yesterday");
  });

  it("names the year only when it is another one", () => {
    expect(formatCallDay("2026-02-10T10:00:00Z", NOW)).not.toContain("2026");
    expect(formatCallDay("2025-12-30T10:00:00Z", NOW)).toContain("2025");
  });
});
