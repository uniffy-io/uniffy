import { describe, expect, it } from "vitest";
import { initialBillingState } from "@/features/billing/store/billingSlice";
import { automaticLoadDue, retryDelayMs } from "@/features/billing/utils/retry";

describe("retryDelayMs", () => {
  it("doubles from two seconds and stops at a minute", () => {
    expect([0, 1, 2, 3, 6, 7, 20].map(retryDelayMs)).toEqual([
      0, 2_000, 4_000, 8_000, 60_000, 60_000, 60_000,
    ]);
  });
});

describe("automaticLoadDue", () => {
  const idle = { ...initialBillingState };

  it("loads when nothing is stored or loading", () => {
    expect(automaticLoadDue(idle, 1_000)).toBe(true);
  });

  it("waits while any load is in flight, background ones included", () => {
    expect(automaticLoadDue({ ...idle, loading: true }, 1_000)).toBe(false);
    expect(automaticLoadDue({ ...idle, overviewRequestId: "r1" }, 1_000)).toBe(false);
  });

  it("waits out the backoff of a failed load instead of asking on every page", () => {
    expect(automaticLoadDue({ ...idle, backgroundRetryAt: 5_000 }, 4_999)).toBe(false);
    expect(automaticLoadDue({ ...idle, backgroundRetryAt: 5_000 }, 5_000)).toBe(true);
  });
});
