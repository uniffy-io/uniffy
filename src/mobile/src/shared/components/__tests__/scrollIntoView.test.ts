import { describe, expect, it } from "vitest";
import { wayIntoSight } from "@shared/components/scrollIntoView";

const SIGHT = { top: 100, height: 600 };

describe("wayIntoSight", () => {
  it("leaves alone what is in sight", () => {
    expect(wayIntoSight({ top: 300, height: 40 }, SIGHT)).toBe(0);
    expect(wayIntoSight({ top: 110, height: 40 }, SIGHT)).toBe(0);
  });

  it("moves only as far as it has to", () => {
    expect(wayIntoSight({ top: 900, height: 40 }, SIGHT)).toBe(264);
    expect(wayIntoSight({ top: -500, height: 40 }, SIGHT)).toBe(-672);
  });

  it("shows the start of what is higher than the page", () => {
    expect(wayIntoSight({ top: 400, height: 2000 }, SIGHT)).toBe(228);
  });
});
