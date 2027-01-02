import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { onlineManager, type MutationOptions } from "@tanstack/react-query";
import {
  OFFLINE_AFTER_MS,
  OFFLINE_MESSAGE,
  OfflineError,
  isOffline,
  subscribeOffline,
  watchOffline,
} from "@core/api/offline";
import { queryClient } from "@core/api/queryClient";

beforeAll(() => {
  vi.useFakeTimers();
  watchOffline();
});
afterAll(() => vi.useRealTimers());

it("tells of a network that stays away, and not of a short loss", () => {
  const told = vi.fn();
  const stop = subscribeOffline(told);
  onlineManager.setOnline(false);
  vi.advanceTimersByTime(OFFLINE_AFTER_MS - 1);
  onlineManager.setOnline(true);
  vi.advanceTimersByTime(OFFLINE_AFTER_MS);
  expect(told).not.toHaveBeenCalled();

  onlineManager.setOnline(false);
  vi.advanceTimersByTime(OFFLINE_AFTER_MS);
  expect(isOffline()).toBe(true);
  onlineManager.setOnline(true);
  expect(isOffline()).toBe(false);
  expect(told).toHaveBeenCalledTimes(2);
  stop();
});

describe("a write without a network", () => {
  afterEach(() => {
    onlineManager.setOnline(true);
    queryClient.clear();
  });

  const write = (options: MutationOptions<string>) => {
    const mutation = queryClient.getMutationCache().build(queryClient, options);
    return { mutation, answer: mutation.execute() };
  };

  it("fails at once, before anything shows on screen, and can be sent again", async () => {
    onlineManager.setOnline(false);
    const mutationFn = vi.fn(async () => "saved");
    const onMutate = vi.fn();
    const onError = vi.fn();
    await expect(write({ mutationFn, onMutate, onError }).answer).rejects.toThrow(OFFLINE_MESSAGE);
    expect(onError.mock.calls[0][0]).toBeInstanceOf(OfflineError);
    expect(onMutate).not.toHaveBeenCalled();
    expect(mutationFn).not.toHaveBeenCalled();

    onlineManager.setOnline(true);
    await expect(write({ mutationFn }).answer).resolves.toBe("saved");
  });

  it("waits when it settles by itself", async () => {
    onlineManager.setOnline(false);
    const mutationFn = vi.fn(async () => "read");
    const { mutation, answer } = write({ mutationFn, networkMode: "online" });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(mutation.state).toMatchObject({ status: "pending", isPaused: true });

    onlineManager.setOnline(true);
    void mutation.continue();
    await vi.advanceTimersByTimeAsync(0);
    await expect(answer).resolves.toBe("read");
  });

  it("runs when the phone does it alone", async () => {
    onlineManager.setOnline(false);
    const mutationFn = async () => "discarded";
    await expect(write({ mutationFn, networkMode: "always" }).answer).resolves.toBe("discarded");
  });
});
