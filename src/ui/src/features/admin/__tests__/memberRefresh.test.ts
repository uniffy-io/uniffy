import { beforeEach, describe, expect, it, vi } from "vitest";
import { combineReducers, configureStore } from "@reduxjs/toolkit";
import { OrganizationRole } from "@uniffy/proto/common/v1/common_pb";
import type { AppDispatch } from "@/app/store";
import { adminReducer } from "@/features/admin/store/adminSlice";
import {
  fetchMemberRoster,
  fetchMembers,
  refreshMemberRosterQuietly,
  removeMember,
  updateMemberRole,
} from "@/features/admin/store/adminThunks";
import { authReducer, setCredentials } from "@/features/auth/store/authSlice";

const shared = vi.hoisted(() => ({ list: vi.fn(), updateRole: vi.fn(), remove: vi.fn() }));
vi.mock("@/features/admin/api/adminApi", () => ({
  adminApi: {
    listMembers: shared.list,
    updateMemberRole: shared.updateRole,
    removeMember: shared.remove,
  },
}));
vi.mock("@connectrpc/connect-web", () => ({ createConnectTransport: () => ({}) }));
vi.mock("@/config/env", () => ({ env: { apiBaseUrl: "http://test" } }));

function memberPage(...userIds: string[]) {
  return {
    members: userIds.map((userId) => ({
      userId,
      displayName: userId,
      email: `${userId}@acme.test`,
      avatarUrl: "",
      hasAvatar: false,
      role: OrganizationRole.MEMBER,
      isActive: true,
      accountActive: true,
    })),
    pagination: { totalCount: userIds.length },
    roleCounts: { owners: 1, admins: 2, members: 63 },
  };
}

function createStore() {
  const store = configureStore({
    reducer: combineReducers({ auth: authReducer, admin: adminReducer }),
  });
  store.dispatch(
    setCredentials({
      user: { id: "user" } as Parameters<typeof setCredentials>[0]["user"],
      accessToken: "access",
      refreshToken: "refresh",
      organizationId: "org-acme",
    }),
  );
  return store;
}

let store = createStore();

function dispatch() {
  return store.dispatch as AppDispatch;
}

function memberIds() {
  return store.getState().admin.roster.map((member) => member.userId);
}

beforeEach(() => {
  shared.list.mockReset();
  store = createStore();
});

describe("refreshMemberRosterQuietly", () => {
  it("replaces the rows in place without raising the loading flag", async () => {
    shared.list.mockResolvedValueOnce(memberPage("alice"));
    await dispatch()(fetchMemberRoster({ page: 0 }));
    shared.list.mockResolvedValueOnce(memberPage("alice", "bob"));

    const reload = dispatch()(refreshMemberRosterQuietly({ page: 0, search: "a" }));
    expect(store.getState().admin.rosterLoading).toBe(false);
    await reload;

    expect(memberIds()).toEqual(["alice", "bob"]);
    expect(store.getState().admin.rosterTotalCount).toBe(2);
    expect(shared.list).toHaveBeenLastCalledWith(
      expect.objectContaining({ organizationId: "org-acme", search: "a" }),
    );
  });

  it("keeps the rows and settles without an error when the reload fails", async () => {
    shared.list.mockResolvedValueOnce(memberPage("alice"));
    await dispatch()(fetchMemberRoster({ page: 0 }));
    shared.list.mockRejectedValueOnce(new Error("network unavailable"));

    const result = await dispatch()(refreshMemberRosterQuietly({ page: 0 }));

    expect(refreshMemberRosterQuietly.fulfilled.match(result)).toBe(true);
    expect(memberIds()).toEqual(["alice"]);
    expect(store.getState().admin.error).toBeNull();
  });

  it("drops a reload that an explicit load started after it overtook", async () => {
    let replyQuiet!: (page: ReturnType<typeof memberPage>) => void;
    shared.list.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          replyQuiet = resolve;
        }),
    );
    shared.list.mockResolvedValueOnce(memberPage("carol"));

    const reload = dispatch()(refreshMemberRosterQuietly({ page: 0 }));
    await dispatch()(fetchMemberRoster({ page: 0, search: "carol" }));
    replyQuiet(memberPage("alice", "bob"));
    await reload;

    expect(memberIds()).toEqual(["carol"]);
  });
});

describe("member roster and directory", () => {
  it("keeps names resolvable after a filtered roster page", async () => {
    shared.list.mockResolvedValueOnce(memberPage("alice", "bob"));
    await dispatch()(fetchMembers());
    shared.list.mockResolvedValueOnce(memberPage("carol"));
    await dispatch()(fetchMemberRoster({ page: 1, search: "carol" }));

    expect(store.getState().admin.members.map((member) => member.userId)).toEqual(["alice", "bob"]);
    expect(memberIds()).toEqual(["carol"]);
    expect(shared.list).toHaveBeenLastCalledWith(
      expect.objectContaining({ pagination: { page: 2, pageSize: 50 }, includeRoleCounts: true }),
    );
  });

  it("leaves the directory unfetched when only the roster was loaded", async () => {
    shared.list.mockResolvedValueOnce(memberPage("alice"));
    await dispatch()(fetchMemberRoster({ page: 0 }));

    expect(store.getState().admin.membersFetched).toBe(false);
  });

  it("moves the organization counts with a role change and a removal", async () => {
    shared.list.mockResolvedValueOnce(memberPage("alice", "bob"));
    await dispatch()(fetchMemberRoster({ page: 0 }));
    expect(store.getState().admin.rosterRoleCounts).toEqual({ owners: 1, admins: 2, members: 63 });

    const [alice] = memberPage("alice").members;
    shared.updateRole.mockResolvedValueOnce({
      member: { ...alice, role: OrganizationRole.ADMIN },
    });
    await dispatch()(updateMemberRole({ userId: "alice", role: OrganizationRole.ADMIN }));
    expect(store.getState().admin.rosterRoleCounts).toEqual({ owners: 1, admins: 3, members: 62 });

    shared.remove.mockResolvedValueOnce({});
    await dispatch()(removeMember({ userId: "bob" }));
    expect(store.getState().admin.rosterRoleCounts).toEqual({ owners: 1, admins: 3, members: 61 });
    expect(memberIds()).toEqual(["alice"]);
  });
});
