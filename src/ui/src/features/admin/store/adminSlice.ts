import { createSlice } from "@reduxjs/toolkit";
import type {
  ContentTypeDefaults,
  OrganizationOverview,
} from "@uniffy/proto/organizations/v1/organizations_pb";
import type {
  MemberInfo,
  GroupInfo,
  GroupMemberInfo,
  DomainAdminInfo,
} from "@uniffy/proto/common/v1/common_pb";
import { OrganizationRole } from "@uniffy/proto/common/v1/common_pb";
import {
  fetchPermissionDefaults,
  updatePermissionDefaults,
  fetchOrganizationOverview,
  fetchMembers,
  fetchMemberRoster,
  refreshMemberRosterQuietly,
  updateMemberRole,
  removeMember,
  fetchGroups,
  createGroup,
  updateGroup,
  deleteGroup,
  fetchGroupMembers,
  addGroupMember,
  removeGroupMember,
  fetchDomainAdmins,
  grantDomainAdmin,
  revokeDomainAdmin,
  fetchOrgStorageQuota,
  setOrgStorageQuota,
  fetchOrgStorageUsage,
  fetchUserStorageQuotaOverrides,
  setUserStorageQuotaOverride,
  removeUserStorageQuotaOverride,
  recalculateStorageUsage,
  type MemberRoster,
} from "@/features/admin/store/adminThunks";

export interface SerializedContentTypeDefaults {
  contentType: number;
  defaultAccessMode: number;
  defaultBaselineRole: number | null;
  updatedAt: { seconds: string; nanos: number } | null;
}

export interface SerializedMemberInfo {
  userId: string;
  displayName: string;
  email: string;
  avatarUrl: string;
  hasAvatar: boolean;
  role: number;
  joinedAt: { seconds: number; nanos: number } | null;
  /** The membership flag; remove, re-add and role edits key on it. */
  isActive: boolean;
  /** The account can sign in. False while it is locked, as during a scheduled deletion. */
  accountActive: boolean;
}

export interface SerializedGroupInfo {
  id: string;
  name: string;
  slug: string;
  description: string;
  memberCount: number;
  organizationId: string;
  isPrivate: boolean;
  kind: number;
  parentGroupId: string | null;
  leadUserId: string | null;
  createdAt: { seconds: number; nanos: number } | null;
  updatedAt: { seconds: number; nanos: number } | null;
}

export interface SerializedGroupMemberInfo {
  userId: string;
  displayName: string;
  email: string;
  avatarUrl: string;
  role: number;
  joinedAt: { seconds: number; nanos: number } | null;
}

export interface SerializedOrgOverview {
  organizationId: string;
  name: string;
  memberCount: number;
  groupCount: number;
  contentCounts: Record<string, number>;
  createdAt: { seconds: number; nanos: number } | null;
}

export function serializeContentTypeDefaults(
  d: ContentTypeDefaults,
): SerializedContentTypeDefaults {
  return {
    contentType: d.contentType,
    defaultAccessMode: d.defaultAccessMode,
    defaultBaselineRole: d.defaultBaselineRole ?? null,
    updatedAt: d.updatedAt
      ? { seconds: String(d.updatedAt.seconds), nanos: d.updatedAt.nanos }
      : null,
  };
}

export function serializeMemberInfo(m: MemberInfo): SerializedMemberInfo {
  return {
    userId: m.userId,
    displayName: m.displayName,
    email: m.email,
    avatarUrl: m.avatarUrl || "",
    hasAvatar: m.hasAvatar,
    role: m.role,
    joinedAt: m.joinedAt ? { seconds: Number(m.joinedAt.seconds), nanos: m.joinedAt.nanos } : null,
    isActive: m.isActive,
    accountActive: m.accountActive,
  };
}

export function serializeGroupInfo(g: GroupInfo): SerializedGroupInfo {
  return {
    id: g.id,
    name: g.name,
    slug: g.slug,
    description: g.description || "",
    memberCount: g.memberCount,
    organizationId: g.organizationId,
    isPrivate: g.isPrivate,
    kind: g.kind,
    parentGroupId: g.parentGroupId ?? null,
    leadUserId: g.leadUserId ?? null,
    createdAt: g.createdAt
      ? { seconds: Number(g.createdAt.seconds), nanos: g.createdAt.nanos }
      : null,
    updatedAt: g.updatedAt
      ? { seconds: Number(g.updatedAt.seconds), nanos: g.updatedAt.nanos }
      : null,
  };
}

export function serializeGroupMemberInfo(m: GroupMemberInfo): SerializedGroupMemberInfo {
  return {
    userId: m.userId,
    displayName: m.displayName,
    email: m.email,
    avatarUrl: m.avatarUrl || "",
    role: m.role,
    joinedAt: m.joinedAt ? { seconds: Number(m.joinedAt.seconds), nanos: m.joinedAt.nanos } : null,
  };
}

export interface SerializedDomainAdminInfo {
  id: string;
  userId: string;
  displayName: string;
  email: string;
  avatarUrl: string;
  domain: number;
  grantedByUserId: string;
  grantedAt: { seconds: number; nanos: number } | null;
}

export function serializeDomainAdminInfo(d: DomainAdminInfo): SerializedDomainAdminInfo {
  return {
    id: d.id,
    userId: d.userId,
    displayName: d.displayName,
    email: d.email,
    avatarUrl: d.avatarUrl || "",
    domain: d.domain,
    grantedByUserId: d.grantedByUserId,
    grantedAt: d.grantedAt
      ? { seconds: Number(d.grantedAt.seconds), nanos: d.grantedAt.nanos }
      : null,
  };
}

export function serializeOrgOverview(o: OrganizationOverview): SerializedOrgOverview {
  const contentCounts: Record<string, number> = {};
  for (const item of o.contentCounts) {
    contentCounts[String(item.contentType)] = item.count;
  }
  return {
    organizationId: o.organization?.id || "",
    name: o.organization?.name || "",
    memberCount: o.memberCount,
    groupCount: o.groupCount,
    contentCounts,
    createdAt: o.organization?.createdAt
      ? {
          seconds: Number(o.organization.createdAt.seconds),
          nanos: o.organization.createdAt.nanos,
        }
      : null,
  };
}

export interface SerializedOrgStorageQuota {
  id: string;
  organizationId: string;
  orgQuotaBytes: number | null;
  defaultUserQuotaBytes: number | null;
  warnAtPercent: number;
  enforce: boolean;
}

export interface SerializedUserQuotaOverride {
  id: string;
  organizationId: string;
  userId: string;
  quotaBytes: number;
  note: string | null;
  createdBy: string;
}

export interface SerializedStorageUsageInfo {
  userId: string;
  displayName: string;
  email: string;
  organizationId: string;
  usedBytes: number;
  fileCount: number;
  effectiveQuotaBytes: number | null;
  usagePercent: number;
  hasOverride: boolean;
}

export interface MemberRoleCounts {
  owners: number;
  admins: number;
  members: number;
}

export interface AdminState {
  permissionDefaults: SerializedContentTypeDefaults[];
  permissionDefaultsLoading: boolean;
  permissionDefaultsError: string | null;

  overview: SerializedOrgOverview | null;
  overviewLoading: boolean;

  members: SerializedMemberInfo[];
  membersLoading: boolean;
  membersFetched: boolean;

  roster: SerializedMemberInfo[];
  rosterLoading: boolean;
  rosterTotalCount: number;
  /** Whole organization; null until the first page arrives. */
  rosterRoleCounts: MemberRoleCounts | null;
  /** The roster request started last; an answer to an older one is dropped. */
  rosterRequestId: string | null;

  groups: SerializedGroupInfo[];
  groupsLoading: boolean;
  groupsFetched: boolean;
  groupsTotalCount: number;

  groupMembers: Record<string, SerializedGroupMemberInfo[]>;
  groupMembersLoading: Record<string, boolean>;

  domainAdmins: SerializedDomainAdminInfo[];
  domainAdminsLoading: boolean;
  domainAdminsFetched: boolean;
  domainAdminsTotalCount: number;

  orgQuota: SerializedOrgStorageQuota | null;
  orgQuotaLoading: boolean;
  orgTotalUsedBytes: number;
  orgTotalFileCount: number;
  /** The ceiling the plan puts on the org quota; null while the quota is fully the admin's. */
  orgPlanQuotaBytes: number | null;
  userOverrides: SerializedUserQuotaOverride[];
  userOverridesLoading: boolean;
  userUsageList: SerializedStorageUsageInfo[];
  userUsageListLoading: boolean;

  error: string | null;
}

function applyRoster(state: AdminState, roster: MemberRoster) {
  state.roster = roster.members;
  state.rosterTotalCount = roster.totalCount;
  state.rosterRoleCounts = roster.roleCounts;
}

function shiftRoleCount(counts: MemberRoleCounts, role: number, by: number) {
  if (role === OrganizationRole.OWNER) counts.owners += by;
  else if (role === OrganizationRole.ADMIN) counts.admins += by;
  else counts.members += by;
}

const initialState: AdminState = {
  permissionDefaults: [],
  permissionDefaultsLoading: false,
  permissionDefaultsError: null,
  overview: null,
  overviewLoading: false,
  members: [],
  membersLoading: false,
  membersFetched: false,
  roster: [],
  rosterLoading: false,
  rosterTotalCount: 0,
  rosterRoleCounts: null,
  rosterRequestId: null,
  groups: [],
  groupsLoading: false,
  groupsFetched: false,
  groupsTotalCount: 0,
  groupMembers: {},
  groupMembersLoading: {},
  domainAdmins: [],
  domainAdminsLoading: false,
  domainAdminsFetched: false,
  domainAdminsTotalCount: 0,
  orgQuota: null,
  orgQuotaLoading: false,
  orgTotalUsedBytes: 0,
  orgTotalFileCount: 0,
  orgPlanQuotaBytes: null,
  userOverrides: [],
  userOverridesLoading: false,
  userUsageList: [],
  userUsageListLoading: false,
  error: null,
};

const adminSlice = createSlice({
  name: "admin",
  initialState,
  reducers: {
    clearAdminError: (state) => {
      state.error = null;
      state.permissionDefaultsError = null;
    },
    clearAdmin: () => initialState,
  },
  extraReducers: (builder) => {
    builder.addCase(fetchPermissionDefaults.pending, (state) => {
      state.permissionDefaultsLoading = true;
      state.permissionDefaultsError = null;
    });
    builder.addCase(fetchPermissionDefaults.fulfilled, (state, action) => {
      state.permissionDefaultsLoading = false;
      state.permissionDefaults = action.payload;
    });
    builder.addCase(fetchPermissionDefaults.rejected, (state, action) => {
      state.permissionDefaultsLoading = false;
      state.permissionDefaultsError = action.error.message || "Failed to fetch defaults";
    });

    builder.addCase(updatePermissionDefaults.fulfilled, (state, action) => {
      const index = state.permissionDefaults.findIndex(
        (d) => d.contentType === action.payload.contentType,
      );
      if (index !== -1) {
        state.permissionDefaults[index] = action.payload;
      } else {
        state.permissionDefaults.push(action.payload);
      }
    });

    builder.addCase(fetchOrganizationOverview.pending, (state) => {
      state.overviewLoading = true;
    });
    builder.addCase(fetchOrganizationOverview.fulfilled, (state, action) => {
      state.overviewLoading = false;
      state.overview = action.payload;
    });
    builder.addCase(fetchOrganizationOverview.rejected, (state) => {
      state.overviewLoading = false;
    });

    builder.addCase(fetchMembers.pending, (state) => {
      state.membersLoading = true;
    });
    builder.addCase(fetchMembers.fulfilled, (state, action) => {
      state.membersLoading = false;
      state.membersFetched = true;
      state.members = action.payload;
    });
    builder.addCase(fetchMembers.rejected, (state, action) => {
      state.membersLoading = false;
      state.membersFetched = true;
      state.error = action.error.message || "Failed to fetch members";
    });

    builder.addCase(fetchMemberRoster.pending, (state, action) => {
      state.rosterLoading = true;
      state.rosterRequestId = action.meta.requestId;
    });
    builder.addCase(fetchMemberRoster.fulfilled, (state, action) => {
      if (state.rosterRequestId !== action.meta.requestId) return;
      state.rosterLoading = false;
      applyRoster(state, action.payload);
    });
    builder.addCase(fetchMemberRoster.rejected, (state, action) => {
      if (state.rosterRequestId !== action.meta.requestId) return;
      state.rosterLoading = false;
      state.error = action.error.message || "Failed to fetch members";
    });
    builder.addCase(refreshMemberRosterQuietly.pending, (state, action) => {
      // A visible load keeps its claim, or its spinner would never clear.
      if (!state.rosterLoading) state.rosterRequestId = action.meta.requestId;
    });
    builder.addCase(refreshMemberRosterQuietly.fulfilled, (state, action) => {
      if (!action.payload || state.rosterRequestId !== action.meta.requestId) return;
      applyRoster(state, action.payload);
    });

    builder.addCase(updateMemberRole.fulfilled, (state, action) => {
      const member = action.payload;
      const before = state.roster.find((m) => m.userId === member.userId);
      if (before && state.rosterRoleCounts) {
        shiftRoleCount(state.rosterRoleCounts, before.role, -1);
        shiftRoleCount(state.rosterRoleCounts, member.role, 1);
      }
      for (const list of [state.members, state.roster]) {
        const index = list.findIndex((m) => m.userId === member.userId);
        if (index !== -1) list[index] = member;
      }
    });

    builder.addCase(removeMember.fulfilled, (state, action) => {
      const { userId } = action.meta.arg;
      const removed = state.roster.find((m) => m.userId === userId);
      state.members = state.members.filter((m) => m.userId !== userId);
      if (!removed) return;
      state.roster = state.roster.filter((m) => m.userId !== userId);
      state.rosterTotalCount -= 1;
      if (state.rosterRoleCounts) shiftRoleCount(state.rosterRoleCounts, removed.role, -1);
    });

    builder.addCase(fetchGroups.pending, (state) => {
      state.groupsLoading = true;
    });
    builder.addCase(fetchGroups.fulfilled, (state, action) => {
      state.groupsLoading = false;
      state.groupsFetched = true;
      state.groups = action.payload.groups;
      state.groupsTotalCount = action.payload.totalCount;
    });
    builder.addCase(fetchGroups.rejected, (state, action) => {
      state.groupsLoading = false;
      state.groupsFetched = true;
      state.error = action.error.message || "Failed to fetch groups";
    });

    builder.addCase(createGroup.fulfilled, (state, action) => {
      state.groups.push(action.payload);
      state.groupsTotalCount += 1;
    });

    builder.addCase(updateGroup.fulfilled, (state, action) => {
      const index = state.groups.findIndex((g) => g.id === action.payload.id);
      if (index !== -1) {
        state.groups[index] = action.payload;
      }
    });

    builder.addCase(deleteGroup.fulfilled, (state, action) => {
      state.groups = state.groups.filter((g) => g.id !== action.meta.arg.groupId);
      state.groupsTotalCount -= 1;
    });

    builder.addCase(fetchGroupMembers.pending, (state, action) => {
      state.groupMembersLoading[action.meta.arg.groupId] = true;
    });
    builder.addCase(fetchGroupMembers.fulfilled, (state, action) => {
      const { groupId } = action.meta.arg;
      state.groupMembersLoading[groupId] = false;
      state.groupMembers[groupId] = action.payload.members;
    });
    builder.addCase(fetchGroupMembers.rejected, (state, action) => {
      state.groupMembersLoading[action.meta.arg.groupId] = false;
    });

    builder.addCase(addGroupMember.fulfilled, (state, action) => {
      const { groupId } = action.meta.arg;
      const members = state.groupMembers[groupId] || [];
      state.groupMembers[groupId] = [...members, action.payload];
      const group = state.groups.find((g) => g.id === groupId);
      if (group) {
        group.memberCount += 1;
      }
    });

    builder.addCase(removeGroupMember.fulfilled, (state, action) => {
      const { groupId, userId } = action.meta.arg;
      const members = state.groupMembers[groupId] || [];
      state.groupMembers[groupId] = members.filter((m) => m.userId !== userId);
      const group = state.groups.find((g) => g.id === groupId);
      if (group && group.memberCount > 0) {
        group.memberCount -= 1;
      }
    });

    builder.addCase(fetchDomainAdmins.pending, (state) => {
      state.domainAdminsLoading = true;
    });
    builder.addCase(fetchDomainAdmins.fulfilled, (state, action) => {
      state.domainAdminsLoading = false;
      state.domainAdminsFetched = true;
      state.domainAdmins = action.payload.domainAdmins;
      state.domainAdminsTotalCount = action.payload.totalCount;
    });
    builder.addCase(fetchDomainAdmins.rejected, (state, action) => {
      state.domainAdminsLoading = false;
      state.domainAdminsFetched = true;
      state.error = action.error.message || "Failed to fetch domain admins";
    });

    builder.addCase(grantDomainAdmin.fulfilled, (state, action) => {
      state.domainAdmins.push(action.payload);
      state.domainAdminsTotalCount += 1;
    });

    builder.addCase(revokeDomainAdmin.fulfilled, (state, action) => {
      const { userId, domain } = action.meta.arg;
      state.domainAdmins = state.domainAdmins.filter(
        (da) => !(da.userId === userId && da.domain === domain),
      );
      state.domainAdminsTotalCount = Math.max(0, state.domainAdminsTotalCount - 1);
    });

    builder.addCase(fetchOrgStorageQuota.pending, (state) => {
      state.orgQuotaLoading = true;
    });
    builder.addCase(fetchOrgStorageQuota.fulfilled, (state, action) => {
      state.orgQuotaLoading = false;
      state.orgQuota = action.payload.quota;
      state.orgTotalUsedBytes = action.payload.totalUsedBytes;
      state.orgTotalFileCount = action.payload.totalFileCount;
      state.orgPlanQuotaBytes = action.payload.planQuotaBytes;
    });
    builder.addCase(fetchOrgStorageQuota.rejected, (state, action) => {
      state.orgQuotaLoading = false;
      state.error = action.error.message || "Failed to fetch storage quota";
    });

    builder.addCase(setOrgStorageQuota.fulfilled, (state, action) => {
      state.orgQuota = action.payload;
    });

    builder.addCase(fetchUserStorageQuotaOverrides.pending, (state) => {
      state.userOverridesLoading = true;
    });
    builder.addCase(fetchUserStorageQuotaOverrides.fulfilled, (state, action) => {
      state.userOverridesLoading = false;
      state.userOverrides = action.payload;
    });
    builder.addCase(fetchUserStorageQuotaOverrides.rejected, (state, action) => {
      state.userOverridesLoading = false;
      state.error = action.error.message || "Failed to fetch quota overrides";
    });

    builder.addCase(setUserStorageQuotaOverride.fulfilled, (state, action) => {
      const idx = state.userOverrides.findIndex((o) => o.userId === action.payload.userId);
      if (idx !== -1) {
        state.userOverrides[idx] = action.payload;
      } else {
        state.userOverrides.push(action.payload);
      }
    });

    builder.addCase(removeUserStorageQuotaOverride.fulfilled, (state, action) => {
      state.userOverrides = state.userOverrides.filter((o) => o.userId !== action.meta.arg.userId);
    });

    builder.addCase(fetchOrgStorageUsage.pending, (state) => {
      state.userUsageListLoading = true;
    });
    builder.addCase(fetchOrgStorageUsage.fulfilled, (state, action) => {
      state.userUsageListLoading = false;
      state.userUsageList = action.payload.users;
      state.orgTotalUsedBytes = action.payload.totalUsedBytes;
      state.orgTotalFileCount = action.payload.totalFileCount;
    });
    builder.addCase(fetchOrgStorageUsage.rejected, (state, action) => {
      state.userUsageListLoading = false;
      state.error = action.error.message || "Failed to fetch storage usage";
    });

    builder.addCase(recalculateStorageUsage.fulfilled, (state, action) => {
      for (const recalc of action.payload) {
        const idx = state.userUsageList.findIndex((u) => u.userId === recalc.userId);
        if (idx !== -1) {
          state.userUsageList[idx] = { ...state.userUsageList[idx], ...recalc };
        }
      }
    });
  },
});

export const { clearAdminError, clearAdmin } = adminSlice.actions;

export const adminReducer = adminSlice.reducer;
