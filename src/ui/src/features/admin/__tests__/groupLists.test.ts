import { beforeEach, describe, expect, it, vi } from "vitest";
import { combineReducers, configureStore } from "@reduxjs/toolkit";
import { GroupKind } from "@uniffy/proto/common/v1/common_pb";
import type { AppDispatch } from "@/app/store";
import { groupListsReducer } from "@/features/admin/store/groupListsSlice";
import { fetchAccessGroups, fetchTeams } from "@/features/admin/store/groupListsThunks";
import { deleteGroup, updateGroup } from "@/features/admin/store/adminThunks";
import { authReducer, setCredentials } from "@/features/auth/store/authSlice";

const api = vi.hoisted(() => ({ listGroups: vi.fn(), updateGroup: vi.fn(), deleteGroup: vi.fn() }));
vi.mock("@/features/admin/api/adminApi", () => ({ adminApi: api }));
vi.mock("@connectrpc/connect-web", () => ({ createConnectTransport: () => ({}) }));
vi.mock("@/config/env", () => ({ env: { apiBaseUrl: "http://test" } }));

interface ListRequest {
  kind: GroupKind;
  search?: string;
  pagination: { page: number; pageSize: number };
}

const group = (kind: GroupKind, n: number) => ({
  id: `${GroupKind[kind]}-${n}`,
  organizationId: "org-acme",
  name: `${GroupKind[kind]} ${String(n).padStart(4, "0")}`,
  slug: "",
  description: "",
  isPrivate: false,
  memberCount: 3,
  kind,
});

let directory: ReturnType<typeof group>[] = [];

async function serve({ kind, search = "", pagination: { page, pageSize } }: ListRequest) {
  const matches = directory.filter((row) => row.kind === kind && row.name.includes(search));
  return {
    groups: matches.slice((page - 1) * pageSize, page * pageSize),
    pagination: { totalCount: matches.length },
  };
}

function createStore() {
  const store = configureStore({
    reducer: combineReducers({ auth: authReducer, groupLists: groupListsReducer }),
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
const dispatch = () => store.dispatch as AppDispatch;
const lists = () => store.getState().groupLists;

beforeEach(() => {
  api.listGroups.mockReset().mockImplementation(serve);
  const rows = (kind: GroupKind, count: number) =>
    Array.from({ length: count }, (_, n) => group(kind, n));
  directory = [...rows(GroupKind.ACCESS, 120), ...rows(GroupKind.TEAM, 450)];
  store = createStore();
});

describe("teams", () => {
  it("holds every team, however many groups the organization has", async () => {
    await dispatch()(fetchTeams());

    expect(lists().teams.rows).toHaveLength(450);
    expect(lists().teams.rows.every((row) => row.kind === GroupKind.TEAM)).toBe(true);
  });

  it("stops when the last page is exactly full", async () => {
    directory = directory.filter((row) => row.kind === GroupKind.TEAM).slice(0, 400);
    await dispatch()(fetchTeams());
    expect(lists().teams.rows).toHaveLength(400);
  });

  it("does not call a failed load an empty organization", async () => {
    api.listGroups.mockRejectedValueOnce(new Error("network unavailable"));
    await dispatch()(fetchTeams());

    expect(lists().teams).toMatchObject({ loaded: false, failed: true, loading: false });
  });

  it("keeps the teams on screen when a later read fails", async () => {
    await dispatch()(fetchTeams());
    api.listGroups.mockRejectedValueOnce(new Error("network unavailable"));
    await dispatch()(fetchTeams());

    expect(lists().teams).toMatchObject({ loaded: true, failed: true });
    expect(lists().teams.rows).toHaveLength(450);
  });
});

describe("access groups", () => {
  it("reaches the last page and counts only access groups", async () => {
    await dispatch()(fetchAccessGroups({ page: 2 }));

    expect(lists().accessGroups.rows.map((row) => row.id)).toContain("ACCESS-119");
    expect(lists().accessGroups.rows).toHaveLength(20);
    expect(lists().accessGroups.totalCount).toBe(120);
  });

  it("drops the answer to a search that a newer one overtook", async () => {
    let answerFirst!: () => void;
    api.listGroups.mockImplementationOnce(
      (request: ListRequest) =>
        new Promise((resolve) => {
          answerFirst = () => resolve(serve(request));
        }),
    );
    const first = dispatch()(fetchAccessGroups({ page: 0 }));
    await dispatch()(fetchAccessGroups({ page: 0, search: "0007" }));
    answerFirst();
    await first;

    expect(lists().accessGroups.rows.map((row) => row.id)).toEqual(["ACCESS-7"]);
  });

  it("keeps the member count through an edit and forgets a deleted group", async () => {
    await dispatch()(fetchAccessGroups({ page: 0 }));
    api.updateGroup.mockResolvedValueOnce({
      group: { ...group(GroupKind.ACCESS, 0), name: "Renamed", memberCount: 0 },
    });
    await dispatch()(updateGroup({ groupId: "ACCESS-0", name: "Renamed" }));
    api.deleteGroup.mockResolvedValueOnce({});
    await dispatch()(deleteGroup({ groupId: "ACCESS-1" }));

    const { rows, totalCount } = lists().accessGroups;
    expect(rows[0]).toMatchObject({ name: "Renamed", memberCount: 3 });
    expect(rows.map((row) => row.id)).not.toContain("ACCESS-1");
    expect(totalCount).toBe(119);
  });
});
