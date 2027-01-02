import { describe, expect, it } from "vitest";
import { findTimeZones, timeZoneLabel } from "@features/you/timeZones";

describe("findTimeZones", () => {
  it("matches a city typed with a space", () => {
    expect(findTimeZones("new york", null)).toContain("America/New_York");
  });

  it("keeps a saved zone that the engine does not list", () => {
    expect(findTimeZones("", "Etc/Unlisted")[0]).toBe("Etc/Unlisted");
    expect(findTimeZones("sofia", "Etc/Unlisted")).toEqual(["Europe/Sofia"]);
  });

  it("finds nothing for an unknown place", () => {
    expect(findTimeZones("atlantis", null)).toEqual([]);
  });
});

it("reads a zone without underscores", () => {
  expect(timeZoneLabel("America/New_York")).toBe("America/New York");
});
