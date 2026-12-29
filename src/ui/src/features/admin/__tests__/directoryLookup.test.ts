import { createElement, Fragment, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Provider } from "react-redux";
import { combineReducers, configureStore } from "@reduxjs/toolkit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GroupKind, OrganizationRole } from "@uniffy/proto/common/v1/common_pb";
import type { AppDispatch, RootState } from "@/app/store";
import { withSessionScope } from "@/app/sessionScope";
import { sessionScopeMiddleware } from "@/app/sessionScopeMiddleware";
import { setStoreRef } from "@/app/storeRef";
import { useSubjectResolver } from "@/components/subject/hooks/useSubjectResolver";
import { SubjectAvatar, SubjectAvatarById } from "@/components/subject/SubjectAvatar";
import { SUBJECT_TYPE } from "@/components/subject/types";
import { TeamsPage } from "@/features/admin/pages/TeamsPage";
import { adminReducer } from "@/features/admin/store/adminSlice";
import { deleteGroup, fetchMembers, removeMember } from "@/features/admin/store/adminThunks";
import { directoryLookupReducer } from "@/features/admin/store/directoryLookupSlice";
import { groupListsReducer } from "@/features/admin/store/groupListsSlice";
import { agentsReducer } from "@/features/agents/store/agentsSlice";
import { createAgent, type SerializedAgent } from "@/features/agents/store/agentsThunks";
import { resetOrganizationScope } from "@/features/auth/store/authActions";
import { authReducer, setCredentials } from "@/features/auth/store/authSlice";
import { AgentMessageBody } from "@/features/chat/components/channel/AgentMessageBody";
import type { ChatMessage } from "@/features/chat/types";
import { presenceReducer } from "@/features/presence/store/presenceSlice";
import { projectsUiReducer } from "@/features/projects/store/projectsUiSlice";
import { useAvatarUrl } from "@/shared/hooks/useAvatarUrl";

// The suite renders on the server, where React skips effects. `render` runs the collected ones
// after the markup, so they see what the effects of one commit see.
const commit = vi.hoisted(() => ({ effects: [] as Array<() => void> }));
vi.mock("react", async (importActual) => ({
  ...(await importActual<typeof import("react")>()),
  useEffect: (effect: () => void) => void commit.effects.push(effect),
}));
vi.mock("@connectrpc/connect-web", () => ({ createConnectTransport: () => ({}) }));
vi.mock("@/config/env", () => ({ env: { apiBaseUrl: "http://test" } }));
vi.mock("@/shared/hooks/useDocumentTitle", () => ({ useDocumentTitle: () => undefined }));
vi.mock("@/components/ui/modal", async () => {
  const { createElement: h } = await import("react");
  const Pass = ({ children }: { children?: ReactNode }) => h("div", null, children);
  return { Modal: Pass, ModalBody: Pass, ModalFooter: Pass, ModalHeader: () => null };
});

const api = vi.hoisted(() => ({
  listMembers: vi.fn(),
  listGroups: vi.fn(),
  removeMember: vi.fn(async () => ({})),
  deleteGroup: vi.fn(async () => ({})),
}));
vi.mock("@/features/admin/api/adminApi", () => ({ adminApi: api }));

const uuid = (n: number) => `00000000-0000-7000-8000-${String(n).padStart(12, "0")}`;
const SELF = uuid(1);
const AGENT = uuid(2);
const STRANGER = uuid(3);
const TEAM = uuid(9_000);
const PARENT_TEAM = uuid(9_001);
const PAGE_SIZE = 200;
/** Ids of the organization's people: the first 200 are the loaded page, the rest lie beyond it. */
const people = (from: number, count: number) =>
  Array.from({ length: count }, (_, i) => uuid(1_000 + from + i));
const [COVERED] = people(0, 1);
const [BEYOND, BEYOND_TOO] = people(PAGE_SIZE, 2);

interface ListRequest {
  organizationId: string;
  userIds?: string[];
  groupIds?: string[];
  kind?: GroupKind;
  pagination: { page: number; pageSize: number };
}

const memberRow = (userId: string, organizationId: string) => ({
  userId,
  displayName: `Person ${Number(userId.slice(-12))} of ${organizationId}`,
  email: `${userId}@acme.test`,
  avatarUrl: `/api/users/${userId}/avatar?v=abc`,
  hasAvatar: true,
  role: OrganizationRole.MEMBER,
  isActive: true,
  accountActive: true,
});

const groupRow = (id: string, name: string, parentGroupId?: string) => ({
  id,
  name,
  slug: name,
  memberCount: 3,
  isPrivate: false,
  kind: GroupKind.TEAM,
  parentGroupId,
});

async function serveMembers({ organizationId, userIds = [], pagination }: ListRequest) {
  const everyone = people(0, 900);
  const wanted = userIds.length > 0 ? everyone.filter((id) => userIds.includes(id)) : everyone;
  const members = wanted.slice(0, pagination.pageSize).map((id) => memberRow(id, organizationId));
  return { members, pagination: { totalCount: wanted.length } };
}

/** The first page holds only the child team; its parent answers by id and among all teams. */
async function serveGroups({ groupIds = [], kind }: ListRequest) {
  const child = groupRow(TEAM, "Mobile", PARENT_TEAM);
  const parent = groupRow(PARENT_TEAM, "Platform");
  const asked = groupIds.length > 0;
  const groups = [child, parent].filter((group) =>
    asked ? groupIds.includes(group.id) : kind === GroupKind.TEAM || group === child,
  );
  return { groups, pagination: { totalCount: groups.length } };
}

function credentials(organizationId: string) {
  return setCredentials({
    user: { id: SELF, fullName: "Me" } as Parameters<typeof setCredentials>[0]["user"],
    accessToken: "access",
    refreshToken: "refresh",
    organizationId,
  });
}

function createStore() {
  const store = configureStore({
    reducer: withSessionScope(
      combineReducers({
        auth: authReducer,
        admin: adminReducer,
        directoryLookup: directoryLookupReducer,
        groupLists: groupListsReducer,
        agents: agentsReducer,
        presence: presenceReducer,
        projectsUi: projectsUiReducer,
      }),
    ),
    middleware: (defaults) => defaults().prepend(sessionScopeMiddleware),
  });
  setStoreRef(store as unknown as Parameters<typeof setStoreRef>[0]);
  store.dispatch(credentials("org-a"));
  return store;
}

let store = createStore();
const dispatch = ((action: never) => store.dispatch(action)) as AppDispatch;
const state = () => store.getState() as Pick<RootState, "admin" | "directoryLookup">;

function render(...elements: ReactNode[]): string {
  const html = renderToStaticMarkup(
    createElement(Provider, { store, children: createElement(Fragment, null, ...elements) }),
  );
  for (const effect of commit.effects.splice(0)) effect();
  return html;
}

function Names({ ids }: { ids: string[] }) {
  return useSubjectResolver(ids)
    .subjects.map((subject) => subject.name)
    .join("|");
}
function Picture({ userId }: { userId: string }) {
  return useAvatarUrl(userId) ?? "initials";
}
const names = (...ids: string[]) => render(createElement(Names, { ids })).split("|");
const picture = (userId: string) => render(createElement(Picture, { userId }));

/** Lets the batch window pass and every answer land. */
const settle = () => vi.advanceTimersByTimeAsync(60);

const lookups = (list: typeof api.listMembers, key: "userIds" | "groupIds"): string[][] =>
  list.mock.calls.flatMap(([request]) => (request[key] ? [request[key]] : []));
const askedPeople = () => lookups(api.listMembers, "userIds");
const askedGroups = () => lookups(api.listGroups, "groupIds");

async function openPage() {
  names();
  await settle();
}

beforeEach(async () => {
  vi.useFakeTimers();
  api.listMembers.mockReset().mockImplementation(serveMembers);
  api.listGroups.mockReset().mockImplementation(serveGroups);
  store = createStore();
});

afterEach(async () => {
  store.dispatch(resetOrganizationScope());
  await vi.runAllTimersAsync();
  vi.useRealTimers();
});

describe("people and groups beyond the loaded page", () => {
  it("asks once for everything one moment of the page misses", async () => {
    names(BEYOND, COVERED);
    picture(BEYOND);
    await settle();
    expect(askedPeople()).toEqual([]);
    expect(api.listMembers).toHaveBeenCalledTimes(1);
    expect(api.listGroups).toHaveBeenCalledTimes(1);

    expect(names(BEYOND, COVERED)[0]).toBe(BEYOND.slice(-6));
    expect(picture(BEYOND)).toBe("initials");
    picture(BEYOND_TOO);
    picture(COVERED);
    names(PARENT_TEAM);
    await settle();

    expect(askedPeople()).toEqual([[BEYOND, BEYOND_TOO, PARENT_TEAM]]);
    expect(askedGroups()).toEqual([[PARENT_TEAM]]);
    expect(names(BEYOND, COVERED, PARENT_TEAM)).toEqual([
      "Person 1200 of org-a",
      "Person 1000 of org-a",
      "Platform",
    ]);
    expect(picture(BEYOND_TOO)).toContain(`/${BEYOND_TOO}/sm?v=abc`);
  });

  it("loads the first page once for a commit full of names and avatars", async () => {
    render(
      ...people(0, 20).flatMap((id) => [
        createElement(Names, { key: `name-${id}`, ids: [id] }),
        createElement(Picture, { key: id, userId: id }),
      ]),
    );
    await settle();
    expect(api.listMembers).toHaveBeenCalledTimes(1);
    expect(api.listGroups).toHaveBeenCalledTimes(1);
  });

  it("asks for nothing when an avatar brings its own image", async () => {
    await openPage();
    const avatarUrl = "/api/avatars/own/sm";
    render(
      createElement(SubjectAvatarById, { userId: BEYOND, avatarUrl }),
      createElement(SubjectAvatar, {
        subject: { id: BEYOND_TOO, type: SUBJECT_TYPE.USER, name: "Ann", avatarUrl },
      }),
    );
    await settle();
    expect(askedPeople()).toEqual([]);
  });

  it("keeps them out of the lists that surfaces render", async () => {
    await openPage();
    names(BEYOND, PARENT_TEAM);
    await settle();
    expect(state().admin.members.map((member) => member.userId)).toEqual(people(0, PAGE_SIZE));
    expect(state().admin.groups.map((group) => group.id)).toEqual([TEAM]);
  });

  it("splits a long list into requests of 200", async () => {
    await openPage();
    const missing = people(PAGE_SIZE, 450);
    names(...missing);
    await settle();
    expect(askedPeople().map((ids) => ids.length)).toEqual([200, 200, 50]);
    expect(names(...missing).every((name) => name.startsWith("Person "))).toBe(true);
  });

  it("asks once for an id that resolves to nothing", async () => {
    await openPage();
    for (let visit = 0; visit < 3; visit++) {
      expect(names(STRANGER)).toEqual([STRANGER.slice(-6)]);
      expect(picture(STRANGER)).toBe("initials");
      await settle();
    }
    expect(askedPeople()).toEqual([[STRANGER]]);
    expect(askedGroups()).toEqual([[STRANGER]]);
  });

  it("never sends the viewer, a loaded agent or an id the server would refuse", async () => {
    dispatch(
      createAgent.fulfilled({ id: AGENT, name: "Bot" } as SerializedAgent, "request", {} as never),
    );
    await openPage();
    expect(names(SELF, AGENT, "unassigned", "")).toEqual(["Me", "Bot", "signed", ""]);
    picture(SELF);
    await settle();
    expect(askedPeople()).toEqual([]);
  });

  it("survives a reload of the loaded page", async () => {
    await openPage();
    names(BEYOND);
    await settle();
    await dispatch(fetchMembers());
    expect(names(BEYOND)).toEqual(["Person 1200 of org-a"]);
    await settle();
    expect(askedPeople()).toHaveLength(1);
  });

  it("forgets a removed member and a deleted group", async () => {
    await openPage();
    names(BEYOND, PARENT_TEAM);
    await settle();
    await dispatch(removeMember({ userId: BEYOND }));
    await dispatch(deleteGroup({ groupId: PARENT_TEAM }));
    expect(names(BEYOND, PARENT_TEAM)).toEqual([BEYOND.slice(-6), PARENT_TEAM.slice(-6)]);
  });
});

describe("switching the organization", () => {
  it("drops ids still waiting for their batch", async () => {
    await openPage();
    names(BEYOND);
    store.dispatch(resetOrganizationScope());
    store.dispatch(credentials("org-b"));
    await settle();
    expect(askedPeople()).toEqual([]);
  });

  it("drops a late answer and asks the new organization itself", async () => {
    await openPage();
    let answerLate = () => {};
    api.listMembers.mockImplementationOnce(
      (request: ListRequest) =>
        new Promise((resolve) => {
          answerLate = () => resolve(serveMembers(request));
        }),
    );
    names(BEYOND, STRANGER);
    await settle();
    store.dispatch(resetOrganizationScope());
    store.dispatch(credentials("org-b"));
    answerLate();
    await openPage();
    expect(names(BEYOND)).toEqual([BEYOND.slice(-6)]);
    expect(state().directoryLookup.members).toEqual({});

    await settle();
    expect(names(BEYOND)).toEqual(["Person 1200 of org-b"]);
    expect(askedPeople()).toEqual([[BEYOND, STRANGER], [BEYOND]]);
    // The leftovers of the old organization are not looked up as groups either.
    expect(askedGroups()).toEqual([]);
  });
});

describe("a lookup that fails", () => {
  it("stays quiet, then asks again later instead of on every render", async () => {
    await openPage();
    api.listMembers.mockRejectedValueOnce(new Error("network unavailable"));
    names(BEYOND);
    await settle();
    for (let visit = 0; visit < 5; visit++) {
      names(BEYOND);
      await settle();
    }
    expect(askedPeople()).toHaveLength(1);
    expect(state().admin.error).toBeNull();

    await vi.advanceTimersByTimeAsync(31_000);
    expect(askedPeople()).toHaveLength(2);
    expect(names(BEYOND)).toEqual(["Person 1200 of org-a"]);
  });

  it("keeps the people it found when the group half fails", async () => {
    await openPage();
    api.listGroups.mockRejectedValueOnce(new Error("network unavailable"));
    names(BEYOND, PARENT_TEAM);
    await settle();
    expect(names(BEYOND, PARENT_TEAM)).toEqual(["Person 1200 of org-a", PARENT_TEAM.slice(-6)]);

    await vi.advanceTimersByTimeAsync(31_000);
    expect(askedPeople()).toEqual([[BEYOND, PARENT_TEAM], [PARENT_TEAM]]);
    expect(names(PARENT_TEAM)).toEqual(["Platform"]);
  });

  it("does not carry a retry into another organization", async () => {
    await openPage();
    api.listMembers.mockRejectedValueOnce(new Error("network unavailable"));
    names(BEYOND);
    await settle();
    store.dispatch(resetOrganizationScope());
    store.dispatch(credentials("org-b"));
    await vi.advanceTimersByTimeAsync(31_000);
    expect(askedPeople()).toHaveLength(1);
  });
});

describe("surfaces that look up one entry themselves", () => {
  it("names who reset an agent conversation", async () => {
    const divider = () =>
      render(
        createElement(AgentMessageBody, {
          message: {
            createdAt: "2026-12-29T10:00:00Z",
            metadata: { kind: "context_reset", reset_by_user_id: BEYOND },
          } as unknown as ChatMessage,
        }),
      );
    expect(divider()).toContain("Someone");
    await settle();
    divider();
    await settle();
    expect(divider()).toContain("Person 1200 of org-a");
  });

  it("lists a team the loaded page lacks and names it on its child", async () => {
    render(createElement(TeamsPage));
    await settle();
    expect(render(createElement(TeamsPage))).toContain("In: Platform");
  });
});
