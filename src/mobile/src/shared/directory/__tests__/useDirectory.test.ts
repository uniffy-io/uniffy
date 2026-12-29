import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetSessionScope } from "@core/auth/sessionScope";
import { useDirectory } from "@shared/directory/useDirectory";

const api = vi.hoisted(() => ({ listMembers: vi.fn(), listGroups: vi.fn() }));
vi.mock("@shared/directory/directoryApi", () => ({ directoryApi: api }));
const auth = vi.hoisted(() => ({ current: { organizationId: "", isAuthenticated: true } }));
vi.mock("@core/providers/AuthContext", () => ({ useAuth: () => auth.current }));

const uuid = (n: number) => `00000000-0000-7000-8000-${String(n).padStart(12, "0")}`;
const people = (from: number, count: number) =>
  Array.from({ length: count }, (_, i) => uuid(1_000 + from + i));
const PAGE_SIZE = 200;
const [COVERED] = people(0, 1);
const [BEYOND, BEYOND_TOO] = people(PAGE_SIZE, 2);
const STRANGER = uuid(3);
const GROUP = uuid(9_000);
const GROUP_BEYOND = uuid(9_001);

interface ListRequest {
  organizationId: string;
  userIds?: string[];
  groupIds?: string[];
  pagination: { page: number; pageSize: number };
}

async function serveMembers({ organizationId, userIds = [], pagination }: ListRequest) {
  const everyone = people(0, 900);
  const wanted = userIds.length > 0 ? everyone.filter((id) => userIds.includes(id)) : everyone;
  return {
    members: wanted.slice(0, pagination.pageSize).map((userId) => ({
      userId,
      displayName: `Person ${Number(userId.slice(-12))} of ${organizationId}`,
      email: `${userId}@acme.test`,
      avatarUrl: `/api/avatars/${userId}/sm`,
    })),
  };
}

async function serveGroups({ groupIds = [] }: ListRequest) {
  const all = [GROUP, GROUP_BEYOND];
  const wanted = groupIds.length > 0 ? all.filter((id) => groupIds.includes(id)) : [GROUP];
  return { groups: wanted.map((id) => ({ id, name: `Group ${id.slice(-4)}`, memberCount: 2 })) };
}

type Directory = ReturnType<typeof useDirectory>;

let client = new QueryClient();
let shown: Directory;
const report = (directory: Directory) => {
  shown = directory;
};

function Screen({ ids, onRender }: { ids: string[]; onRender: typeof report }) {
  onRender(useDirectory(ids));
  return null;
}

/** Effects do not run on the server, so `load` starts what a mounted hook would fetch. */
function render(...screens: string[][]) {
  renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      ...screens.map((ids, key) => createElement(Screen, { key, ids, onRender: report })),
    ),
  );
  return shown;
}

async function load() {
  for (const query of client.getQueryCache().getAll()) {
    if (query.isStale()) query.fetch().catch(() => undefined);
  }
  await vi.advanceTimersByTimeAsync(60);
}

async function openPage() {
  render([]);
  await load();
}

const names = (...ids: string[]) => ids.map((id) => render(ids).byId.get(id)?.name);
const asked = (list: typeof api.listMembers, key: "userIds" | "groupIds"): string[][] =>
  list.mock.calls.flatMap(([request]) => (request[key] ? [request[key]] : []));
const askedPeople = () => asked(api.listMembers, "userIds");
const askedGroups = () => asked(api.listGroups, "groupIds");

beforeEach(() => {
  vi.useFakeTimers();
  api.listMembers.mockReset().mockImplementation(serveMembers);
  api.listGroups.mockReset().mockImplementation(serveGroups);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  auth.current = { organizationId: "org-a", isAuthenticated: true };
});

afterEach(() => {
  client.clear();
  vi.useRealTimers();
});

describe("useDirectory", () => {
  it("asks once for everything the screens of one moment miss, after the first page", async () => {
    render([BEYOND, COVERED]);
    await load();
    expect(askedPeople()).toEqual([]);

    render([BEYOND, COVERED], [BEYOND_TOO, GROUP], [BEYOND, GROUP_BEYOND]);
    await load();
    expect(askedPeople()).toEqual([[BEYOND, BEYOND_TOO, GROUP_BEYOND]]);
    expect(askedGroups()).toEqual([[GROUP_BEYOND]]);
    expect(names(BEYOND, COVERED, GROUP, GROUP_BEYOND)).toEqual([
      "Person 1200 of org-a",
      "Person 1000 of org-a",
      "Group 9000",
      "Group 9001",
    ]);
    expect(shown.byId.get(BEYOND)?.avatarUrl).toBe(`/api/avatars/${BEYOND}/sm`);
  });

  it("splits a long list into requests of 200", async () => {
    await openPage();
    const ids = people(PAGE_SIZE, 450);
    render(ids);
    await load();
    expect(askedPeople().map((request) => request.length)).toEqual([200, 200, 50]);
    const { byId } = render(ids);
    expect(ids.filter((id) => !byId.has(id))).toEqual([]);
  });

  it("asks once for an id that resolves to nothing, and never for one that is no id", async () => {
    await openPage();
    for (let visit = 0; visit < 3; visit++) {
      expect(names(STRANGER, "__unassigned__", "")).toEqual([undefined, undefined, undefined]);
      await load();
    }
    expect(askedPeople()).toEqual([[STRANGER]]);
    expect(askedGroups()).toEqual([[STRANGER]]);
  });

  it("keeps looked up people through a reload of the first page", async () => {
    await openPage();
    render([BEYOND]);
    await load();
    await client.refetchQueries({ queryKey: ["directory", "org-a"], type: "all" });
    expect(names(BEYOND)).toEqual(["Person 1200 of org-a"]);
    await load();
    expect(askedPeople()).toHaveLength(1);
  });

  it("asks again after a failure, and keeps the people found when the group half fails", async () => {
    await openPage();
    api.listGroups.mockRejectedValueOnce(new Error("network unavailable"));
    render([BEYOND, GROUP_BEYOND]);
    await load();
    expect(names(BEYOND, GROUP_BEYOND)).toEqual(["Person 1200 of org-a", undefined]);
    await load();
    expect(askedPeople()).toEqual([[BEYOND, GROUP_BEYOND], [GROUP_BEYOND]]);
    expect(names(GROUP_BEYOND)).toEqual(["Group 9001"]);
  });

  it("drops a late answer and the waiting ids when the organization changes", async () => {
    await openPage();
    let answerLate = () => {};
    api.listMembers.mockImplementationOnce(
      (request: ListRequest) =>
        new Promise((resolve) => {
          answerLate = () => resolve(serveMembers(request));
        }),
    );
    render([BEYOND, STRANGER]);
    await load();
    render([BEYOND_TOO]);
    for (const query of client.getQueryCache().findAll({ queryKey: ["directory-subject"] })) {
      query.fetch().catch(() => undefined);
    }

    // What AuthContext does on every auth boundary.
    resetSessionScope();
    client.clear();
    auth.current = { organizationId: "org-b", isAuthenticated: true };
    answerLate();
    await openPage();
    expect(askedPeople()).toEqual([[BEYOND, STRANGER]]);
    expect(askedGroups()).toEqual([]);
    expect(names(BEYOND)).toEqual([undefined]);

    await load();
    expect(names(BEYOND)).toEqual(["Person 1200 of org-b"]);
    auth.current = { organizationId: "org-c", isAuthenticated: true };
    await openPage();
    expect(names(BEYOND)).toEqual([undefined]);
  });
});
