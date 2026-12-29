import { createSlice } from "@reduxjs/toolkit";
import type { SerializedGroupInfo } from "@/features/admin/store/adminSlice";
import {
  addGroupMember,
  deleteGroup,
  removeGroupMember,
  updateGroup,
} from "@/features/admin/store/adminThunks";
import { fetchAccessGroups, fetchTeams } from "@/features/admin/store/groupListsThunks";

interface GroupList {
  rows: SerializedGroupInfo[];
  loading: boolean;
  /** False until the first answer, when an empty list does not yet mean that there is none. */
  loaded: boolean;
  failed: boolean;
  /** The request started last; an answer to an older one is dropped. */
  requestId: string | null;
}

/** The lists people browse. `admin.groups` only holds enough of the directory to name things. */
export interface GroupListsState {
  accessGroups: GroupList & { totalCount: number };
  teams: GroupList;
}

const EMPTY: GroupList = {
  rows: [],
  loading: false,
  loaded: false,
  failed: false,
  requestId: null,
};

const initialState: GroupListsState = {
  accessGroups: { ...EMPTY, totalCount: 0 },
  teams: EMPTY,
};

function started(list: GroupList, requestId: string) {
  list.loading = true;
  list.requestId = requestId;
}

/** Whether the answer is for the request started last. */
function settled(list: GroupList, requestId: string, failed: boolean): boolean {
  if (list.requestId !== requestId) return false;
  list.loading = false;
  list.failed = failed;
  if (!failed) list.loaded = true;
  return true;
}

function changeMemberCount(state: GroupListsState, groupId: string, by: number) {
  for (const { rows } of [state.accessGroups, state.teams]) {
    const group = rows.find((row) => row.id === groupId);
    if (group) group.memberCount = Math.max(0, group.memberCount + by);
  }
}

const groupListsSlice = createSlice({
  name: "groupLists",
  initialState,
  reducers: {},
  extraReducers: (builder) => {
    builder.addCase(fetchAccessGroups.pending, (state, { meta }) => {
      started(state.accessGroups, meta.requestId);
    });
    builder.addCase(fetchAccessGroups.fulfilled, (state, { meta, payload }) => {
      if (!settled(state.accessGroups, meta.requestId, false)) return;
      state.accessGroups.rows = payload.groups;
      state.accessGroups.totalCount = payload.totalCount;
    });
    builder.addCase(fetchAccessGroups.rejected, (state, { meta }) => {
      settled(state.accessGroups, meta.requestId, true);
    });

    builder.addCase(fetchTeams.pending, (state, { meta }) => {
      started(state.teams, meta.requestId);
    });
    builder.addCase(fetchTeams.fulfilled, (state, { meta, payload }) => {
      if (settled(state.teams, meta.requestId, false)) state.teams.rows = payload;
    });
    builder.addCase(fetchTeams.rejected, (state, { meta }) => {
      settled(state.teams, meta.requestId, true);
    });

    builder.addCase(updateGroup.fulfilled, (state, { payload }) => {
      for (const { rows } of [state.accessGroups, state.teams]) {
        const index = rows.findIndex((row) => row.id === payload.id);
        // The answer to an edit carries no member count.
        if (index !== -1) rows[index] = { ...payload, memberCount: rows[index].memberCount };
      }
    });
    builder.addCase(deleteGroup.fulfilled, (state, { meta }) => {
      const { groupId } = meta.arg;
      const { accessGroups, teams } = state;
      if (accessGroups.rows.some((row) => row.id === groupId)) accessGroups.totalCount -= 1;
      accessGroups.rows = accessGroups.rows.filter((row) => row.id !== groupId);
      teams.rows = teams.rows.filter((row) => row.id !== groupId);
    });
    builder.addCase(addGroupMember.fulfilled, (state, { meta }) => {
      changeMemberCount(state, meta.arg.groupId, 1);
    });
    builder.addCase(removeGroupMember.fulfilled, (state, { meta }) => {
      changeMemberCount(state, meta.arg.groupId, -1);
    });
  },
});

export const groupListsReducer = groupListsSlice.reducer;
