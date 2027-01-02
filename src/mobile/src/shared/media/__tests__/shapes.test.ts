import { describe, expect, it } from "vitest";
import { formatDuration } from "@shared/media/formatDuration";
import { isNear, pictureShare, ratioOf } from "@shared/media/shapes";

describe("pictureShare", () => {
  it.each([
    ["nobody set a size", undefined, 4000, 1],
    ["a large one was made smaller and still fills the page", 0.25, 4000, 1],
    ["it takes half of the page of the web app", 0.5, 720, 0.5],
    ["it became larger than the page", 3, 720, 1],
    ["it would get too small to see", 0.02, 720, 0.2],
    ["its real size is not known yet", 0.5, undefined, 0.5],
  ])("when %s", (_case, scale, width, share) => {
    expect(pictureShare(scale, width)).toBe(share);
  });
});

it("falls back to the usual shape without a size", () => {
  expect(ratioOf({ width: 1920, height: 1080 }, 1)).toBeCloseTo(16 / 9);
  expect(ratioOf({ width: 1920 }, 1.5)).toBe(1.5);
  expect(ratioOf(undefined, 1.5)).toBe(1.5);
});

describe("isNear", () => {
  const SCREEN = 800;
  const at = (top: number) => ({ top, bottom: top + 200 });

  it("loads one screen ahead on both sides", () => {
    expect(isNear(at(1500), SCREEN, false)).toBe(true);
    expect(isNear(at(1700), SCREEN, false)).toBe(false);
    expect(isNear(at(-900), SCREEN, false)).toBe(true);
    expect(isNear(at(-1100), SCREEN, false)).toBe(false);
  });

  it("gives up later than it loads", () => {
    expect(isNear(at(1700), SCREEN, true)).toBe(true);
    expect(isNear(at(3000), SCREEN, true)).toBe(false);
    expect(isNear(at(-2300), SCREEN, true)).toBe(false);
  });
});

it("writes a length in minutes and seconds", () => {
  expect(formatDuration(65.4)).toBe("1:05");
  expect(formatDuration(Number.NaN)).toBe("0:00");
});
