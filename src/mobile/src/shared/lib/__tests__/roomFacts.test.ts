import { describe, expect, it } from "vitest";
import { amenityLine, repeatsRoom } from "@shared/lib/roomFacts";

describe("amenityLine", () => {
  it("reads as one sentence", () => {
    expect(amenityLine(["video", "projector", "tv"])).toBe("Video, projector, TV");
    expect(amenityLine([])).toBe("");
  });
});

describe("repeatsRoom", () => {
  const room = { name: "Vitosha", location: "Sofia HQ, Floor 3" };

  it.each(["Vitosha", "vitosha (Floor 3)", "Vitosha, Sofia HQ", ""])("drops %j", (location) =>
    expect(repeatsRoom(location, room)).toBe(true),
  );

  it.each(["Vitosha, next to the lift", "Plovdiv office"])("keeps %j", (location) =>
    expect(repeatsRoom(location, room)).toBe(false),
  );

  it("keeps a place without a room", () => {
    expect(repeatsRoom("Plovdiv office", {})).toBe(false);
  });
});
