import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { askUntilAnswered } from "@core/auth/askUntilAnswered";

const LAG_MS = 200;
let up: boolean;
const ask = vi.fn(async () => {
  const answered = up;
  await new Promise((resolve) => setTimeout(resolve, LAG_MS));
  return answered;
});
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
  ask.mockClear();
  up = false;
});
afterEach(() => vi.useRealTimers());

describe("askUntilAnswered", () => {
  it("asks again after growing pauses and stops with the answer", async () => {
    askUntilAnswered(ask);
    await pass(LAG_MS + 3_000);
    expect(ask).toHaveBeenCalledTimes(2);
    await pass(LAG_MS + 3_000);
    expect(ask).toHaveBeenCalledTimes(2);
    await pass(3_000);
    expect(ask).toHaveBeenCalledTimes(3);
    up = true;
    await pass(LAG_MS + 12_000);
    expect(ask).toHaveBeenCalledTimes(4);
    await pass(60_000);
    expect(ask).toHaveBeenCalledTimes(4);
  });

  it("asks at once on a press and resolves with the end of that attempt", async () => {
    const question = askUntilAnswered(ask);
    await pass(LAG_MS + 10);
    const ended = vi.fn();
    void question.askNow().then(ended);
    await pass(LAG_MS - 10);
    expect(ask).toHaveBeenCalledTimes(2);
    expect(ended).not.toHaveBeenCalled();
    await pass(20);
    expect(ended).toHaveBeenCalledOnce();
  });

  it("lets a running attempt end before the one of a press", async () => {
    const question = askUntilAnswered(ask);
    await pass(50);
    const ended = vi.fn();
    void question.askNow().then(ended);
    expect(ask).toHaveBeenCalledOnce();
    await pass(LAG_MS);
    expect(ask).toHaveBeenCalledTimes(2);
    expect(ended).not.toHaveBeenCalled();
    await pass(LAG_MS);
    expect(ended).toHaveBeenCalledOnce();
  });

  it("never asks again once it was stopped", async () => {
    const question = askUntilAnswered(ask);
    await pass(LAG_MS + 10);
    question.stop();
    await pass(60_000);
    expect(ask).toHaveBeenCalledOnce();
    await question.askNow();
    expect(ask).toHaveBeenCalledOnce();
  });
});
