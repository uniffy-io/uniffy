import { createSelector, createSlice, type PayloadAction } from "@reduxjs/toolkit";
import type { RootState } from "@/app/store";
import type { SerializedGroupInfo, SerializedMemberInfo } from "@/features/admin/store/adminSlice";
import {
  deleteGroup,
  removeMember,
  updateGroup,
  updateMemberRole,
} from "@/features/admin/store/adminThunks";

/**
 * People and groups asked for by id because the loaded page lacks them. They stay out of
 * `admin.members` and `admin.groups`, which surfaces render as a list.
 */
export interface DirectoryLookupState {
  members: Record<string, SerializedMemberInfo>;
  groups: Record<string, SerializedGroupInfo>;
  /** Every id asked for. One that resolves to nothing stays here, so it is not asked again. */
  asked: Record<string, true>;
}

const initialState: DirectoryLookupState = { members: {}, groups: {}, asked: {} };

const directoryLookupSlice = createSlice({
  name: "directoryLookup",
  initialState,
  reducers: {
    idsAsked: (state, action: PayloadAction<string[]>) => {
      for (const id of action.payload) state.asked[id] = true;
    },
    membersFound: (state, action: PayloadAction<SerializedMemberInfo[]>) => {
      for (const member of action.payload) state.members[member.userId] = member;
    },
    groupsFound: (state, action: PayloadAction<SerializedGroupInfo[]>) => {
      for (const group of action.payload) state.groups[group.id] = group;
    },
  },
  extraReducers: (builder) => {
    builder.addCase(updateMemberRole.fulfilled, (state, action) => {
      const member = action.payload;
      if (state.members[member.userId]) state.members[member.userId] = member;
    });
    builder.addCase(removeMember.fulfilled, (state, action) => {
      delete state.members[action.meta.arg.userId];
    });
    builder.addCase(updateGroup.fulfilled, (state, action) => {
      const group = action.payload;
      if (state.groups[group.id]) state.groups[group.id] = group;
    });
    builder.addCase(deleteGroup.fulfilled, (state, action) => {
      delete state.groups[action.meta.arg.groupId];
    });
  },
});

export const { idsAsked, membersFound, groupsFound } = directoryLookupSlice.actions;

export const directoryLookupReducer = directoryLookupSlice.reducer;

/**
 * Everyone known by id, built once for all the avatars on a page. The loaded page is the fresher
 * copy, so it wins.
 */
export const selectMembersById = createSelector(
  [(state: RootState) => state.admin.members, (state: RootState) => state.directoryLookup.members],
  (page, lookedUp) =>
    new Map([...Object.values(lookedUp), ...page].map((member) => [member.userId, member])),
);

export const selectGroupsById = createSelector(
  [(state: RootState) => state.admin.groups, (state: RootState) => state.directoryLookup.groups],
  (page, lookedUp) =>
    new Map([...Object.values(lookedUp), ...page].map((group) => [group.id, group])),
);
