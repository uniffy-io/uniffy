import { createSlice, type PayloadAction } from "@reduxjs/toolkit";
import { UsageScope } from "@uniffy/proto/agents/v1/runtime_pb";
import type { RootState } from "@/app/store";
import type { UsageStats } from "@/features/agents/store/agentUsageThunks";
import { fetchUsageStats } from "@/features/agents/store/agentUsageThunks";

interface ScopedUsage {
  stats: UsageStats | null;
  loading: boolean;
  error: string | null;
}

interface AgentUsageState {
  byScope: Partial<Record<UsageScope, ScopedUsage>>;
  selectedDays: number;
  selectedInterval: string;
}

const EMPTY_USAGE: ScopedUsage = { stats: null, loading: false, error: null };

const initialState: AgentUsageState = {
  byScope: {},
  selectedDays: 30,
  selectedInterval: "30m",
};

export const agentUsageSlice = createSlice({
  name: "agentUsage",
  initialState,
  reducers: {
    setSelectedDays: (state, action: PayloadAction<number>) => {
      state.selectedDays = action.payload;
    },
    setSelectedInterval: (state, action: PayloadAction<string>) => {
      state.selectedInterval = action.payload;
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(fetchUsageStats.pending, (state, action) => {
        const { scope } = action.meta.arg;
        const stats = state.byScope[scope]?.stats ?? null;
        state.byScope[scope] = { stats, loading: true, error: null };
      })
      .addCase(fetchUsageStats.fulfilled, (state, action) => {
        state.byScope[action.meta.arg.scope] = {
          stats: action.payload,
          loading: false,
          error: null,
        };
      })
      .addCase(fetchUsageStats.rejected, (state, action) => {
        const { scope } = action.meta.arg;
        state.byScope[scope] = {
          stats: state.byScope[scope]?.stats ?? null,
          loading: false,
          error: action.payload ?? "Failed to fetch usage stats",
        };
      });
  },
});

export const { setSelectedDays, setSelectedInterval } = agentUsageSlice.actions;

export const selectUsage = (state: RootState, scope: UsageScope) =>
  state.agentUsage.byScope[scope] ?? EMPTY_USAGE;
export const selectSelectedDays = (state: RootState) => state.agentUsage.selectedDays;
export const selectSelectedInterval = (state: RootState) => state.agentUsage.selectedInterval;

export const agentUsageReducer = agentUsageSlice.reducer;
