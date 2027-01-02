import { describe, expect, it } from "vitest";
import { clockDigits, minutesOfTyped, typedClock } from "@features/calendar/clockInput";

describe("typedClock", () => {
  it.each([
    ["4", "4"],
    ["43", "43"],
    ["430", "4:30"],
    ["1630", "16:30"],
    ["4:305", "43:05"],
    ["16:30 pm", "16:30"],
  ])("writes %s as %s", (text, shown) => expect(typedClock(text)).toBe(shown));
});

describe("minutesOfTyped", () => {
  it("reads a time in the chosen half of the day", () => {
    expect(minutesOfTyped("4:30", false)).toBe(4 * 60 + 30);
    expect(minutesOfTyped("4:30", true)).toBe(16 * 60 + 30);
    expect(minutesOfTyped("12:05", false)).toBe(5);
    expect(minutesOfTyped("12:05", true)).toBe(12 * 60 + 5);
  });

  it("takes an hour of the 24 hour clock as it is", () => {
    expect(minutesOfTyped("16:30", false)).toBe(16 * 60 + 30);
    expect(minutesOfTyped("0:15", true)).toBe(15);
  });

  it("knows what is no time", () => {
    for (const text of ["", "4", "43", "24:00", "4:60"])
      expect(minutesOfTyped(text, false)).toBeNull();
  });

  it("reads back every time it writes", () => {
    for (let minutes = 0; minutes < 24 * 60; minutes++)
      expect(minutesOfTyped(clockDigits(minutes), minutes >= 12 * 60)).toBe(minutes);
  });
});
