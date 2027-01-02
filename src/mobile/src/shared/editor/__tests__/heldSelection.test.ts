import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createHeldSelection } from "@shared/editor/heldSelection";

const FRAME = 16;
const at = (index: number) => ({ start: index, end: index });

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => setTimeout(run, FRAME));
  vi.stubGlobal("cancelAnimationFrame", clearTimeout);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("does not correct a place of the old text before the new one is drawn", () => {
  const select = vi.fn();
  const held = createHeldSelection(select, true);
  held.hold(at(13), 3);
  expect(select.mock.calls).toEqual([[at(10)]]);
  expect(held.accept(at(10))).toBe(false);
  expect(held.accept(at(13))).toBe(true);
  vi.advanceTimersByTime(FRAME * 2);
  expect(select).toHaveBeenCalledTimes(1);
});

it("corrects a place that is still wrong once the text is drawn", () => {
  const select = vi.fn();
  const held = createHeldSelection(select, true);
  held.hold(at(13), 3);
  expect(held.accept(at(20))).toBe(false);
  vi.advanceTimersByTime(FRAME * 2);
  expect(select).toHaveBeenLastCalledWith(at(13));
  expect(held.accept(at(19))).toBe(false);
  expect(select).toHaveBeenCalledTimes(3);
});

it("leaves the input alone when a key came before the text", () => {
  const select = vi.fn();
  const held = createHeldSelection(select, true);
  held.hold(at(13), 3);
  held.expect(at(14));
  expect(held.accept(at(11))).toBe(false);
  vi.advanceTimersByTime(FRAME * 4);
  expect(select).toHaveBeenCalledTimes(1);

  held.release();
  expect(held.accept(at(11))).toBe(true);
});

it("corrects at once where the text is in place before the cursor", () => {
  const select = vi.fn();
  const held = createHeldSelection(select, false);
  held.hold(at(13), 3);
  expect(held.accept(at(10))).toBe(false);
  expect(select.mock.calls).toEqual([[at(13)], [at(13)]]);
});

it("sends nothing when the text itself brings the cursor to its place", () => {
  const select = vi.fn();
  const held = createHeldSelection(select, true);
  held.keyAt(10);
  held.hold(at(13), 3);
  expect(select).not.toHaveBeenCalled();
  expect(held.accept(at(13))).toBe(true);
  // Others wrote behind the cursor, and the text alone would take it along.
  held.hold(at(13), 5);
  expect(select).toHaveBeenLastCalledWith(at(8));
});
