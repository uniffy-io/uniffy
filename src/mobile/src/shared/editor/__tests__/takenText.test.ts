import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createTakenText } from "@shared/editor/takenText";

const FRAME = 16;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => setTimeout(run, FRAME));
  vi.stubGlobal("cancelAnimationFrame", clearTimeout);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** A key that reaches the app some time after it was pressed. */
const pressedAgo = (ms: number) => performance.now() - ms;

it("trusts a text only when the key was pressed after it was drawn", () => {
  const taken = createTakenText();
  taken.given();
  vi.advanceTimersByTime(FRAME * 2 + 50);
  expect(taken.isTakenBy(pressedAgo(10))).toBe(true);
  expect(taken.isTakenBy(pressedAgo(0))).toBe(true);
});

it("needs a new text once a key was pressed too early, also for the keys behind it", () => {
  const taken = createTakenText();
  taken.given();
  vi.advanceTimersByTime(FRAME);
  expect(taken.isTakenBy(pressedAgo(0))).toBe(false);
  vi.advanceTimersByTime(200);
  expect(taken.isTakenBy(pressedAgo(0))).toBe(false);

  taken.given();
  vi.advanceTimersByTime(200);
  expect(taken.isTakenBy(pressedAgo(190))).toBe(false);
  expect(taken.isTakenBy(pressedAgo(0))).toBe(false);
});

it("does not trust a text that another one follows", () => {
  const taken = createTakenText();
  taken.given();
  vi.advanceTimersByTime(200);
  taken.forget();
  expect(taken.isTakenBy(pressedAgo(0))).toBe(false);
});
