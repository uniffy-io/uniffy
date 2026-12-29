import { createAsyncThunk } from "@reduxjs/toolkit";
import { GroupKind } from "@uniffy/proto/common/v1/common_pb";
import type { RootState } from "@/app/store";
import { adminApi } from "@/features/admin/api/adminApi";
import { serializeGroupInfo, type SerializedGroupInfo } from "@/features/admin/store/adminSlice";

export const ACCESS_GROUPS_PAGE_SIZE = 50;
const TEAMS_PAGE_SIZE = 200;

export interface AccessGroupsQuery {
  /** Zero-based. */
  page: number;
  search?: string;
}

export interface AccessGroupsPage {
  groups: SerializedGroupInfo[];
  /** Matches of the query over all pages. */
  totalCount: number;
}

function requireOrganizationId(state: RootState): string {
  const organizationId = state.auth.currentOrganizationId;
  if (!organizationId) throw new Error("No organization selected");
  return organizationId;
}

/** One page of the access groups, private ones included, so only for an organization admin. */
export const fetchAccessGroups = createAsyncThunk<
  AccessGroupsPage,
  AccessGroupsQuery,
  { state: RootState }
>("groupLists/fetchAccessGroups", async ({ page, search }, { getState }) => {
  const response = await adminApi.listGroups({
    organizationId: requireOrganizationId(getState()),
    kind: GroupKind.ACCESS,
    search: search || undefined,
    includePrivate: true,
    pagination: { page: page + 1, pageSize: ACCESS_GROUPS_PAGE_SIZE },
  });
  return {
    groups: response.groups.map(serializeGroupInfo),
    totalCount: response.pagination?.totalCount ?? 0,
  };
});

/** Every team, because a tree cut into pages would lose the parents that lie on another one. */
export const fetchTeams = createAsyncThunk<SerializedGroupInfo[], void, { state: RootState }>(
  "groupLists/fetchTeams",
  async (_, { getState }) => {
    const organizationId = requireOrganizationId(getState());
    // By id, because a team created between two requests moves one team onto the next page again.
    const teams = new Map<string, SerializedGroupInfo>();
    for (let page = 1; ; page += 1) {
      const { groups } = await adminApi.listGroups({
        organizationId,
        kind: GroupKind.TEAM,
        pagination: { page, pageSize: TEAMS_PAGE_SIZE },
      });
      for (const group of groups) teams.set(group.id, serializeGroupInfo(group));
      if (groups.length < TEAMS_PAGE_SIZE) return [...teams.values()];
    }
  },
);
