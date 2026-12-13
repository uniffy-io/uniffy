import { describe, expect, it } from "vitest";
import { meterPercent } from "@/components/ui/meterPercent";

describe("meterPercent", () => {
  it("measures the share of the limit taken", () => {
    expect(meterPercent(3, 4)).toBe(75);
  });

  it("stays full above the limit", () => {
    expect(meterPercent(12, 10)).toBe(100);
  });

  it("stays empty without a limit", () => {
    expect(meterPercent(5, null)).toBe(0);
  });

  it("reads a zero limit as full once anything is taken", () => {
    expect(meterPercent(1, 0)).toBe(100);
    expect(meterPercent(0, 0)).toBe(0);
  });
});
