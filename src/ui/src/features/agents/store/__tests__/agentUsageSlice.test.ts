import { describe, expect, it } from "vitest";
import { UsageScope } from "@uniffy/proto/agents/v1/runtime_pb";
import type { RootState } from "@/app/store";
import { agentUsageReducer as reduce, selectUsage } from "@/features/agents/store/agentUsageSlice";
import { fetchUsageStats, type UsageStats } from "@/features/agents/store/agentUsageThunks";

const personal = { scope: UsageScope.PERSONAL } as const;
const organization = { scope: UsageScope.ORGANIZATION } as const;
const statsWithRuns = (totalRuns: number) => ({ totalRuns }) as UsageStats;

const start = () => reduce(undefined, { type: "@@init" });
const read = (state: ReturnType<typeof start>, scope: UsageScope) =>
  selectUsage({ agentUsage: state } as RootState, scope);

describe("agentUsageSlice", () => {
  it("keeps personal and organization usage apart", () => {
    let state = reduce(start(), fetchUsageStats.fulfilled(statsWithRuns(900), "org", organization));
    expect(read(state, UsageScope.PERSONAL).stats).toBeNull();

    state = reduce(state, fetchUsageStats.fulfilled(statsWithRuns(3), "own", personal));
    expect(read(state, UsageScope.PERSONAL).stats?.totalRuns).toBe(3);
    expect(read(state, UsageScope.ORGANIZATION).stats?.totalRuns).toBe(900);
  });

  it("reports a refused organization read without touching personal usage", () => {
    let state = reduce(start(), fetchUsageStats.fulfilled(statsWithRuns(3), "own", personal));
    state = reduce(state, fetchUsageStats.pending("org", organization));
    state = reduce(state, fetchUsageStats.rejected(null, "org", organization, "denied"));

    expect(read(state, UsageScope.ORGANIZATION)).toEqual({
      stats: null,
      loading: false,
      error: "denied",
    });
    expect(read(state, UsageScope.PERSONAL).stats?.totalRuns).toBe(3);
  });

  it("keeps the last numbers on screen while a new range loads", () => {
    let state = reduce(start(), fetchUsageStats.fulfilled(statsWithRuns(3), "own", personal));
    state = reduce(state, fetchUsageStats.pending("next", personal));

    expect(read(state, UsageScope.PERSONAL)).toMatchObject({
      stats: { totalRuns: 3 },
      loading: true,
    });
  });
});
