import "fake-indexeddb/auto";
import { combineReducers, configureStore } from "@reduxjs/toolkit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ViewDefinition } from "@/features/projects/types/views";
import type { ViewDrafts } from "@/features/projects/types/ui";
import type { ProjectsState } from "@/features/projects/store/projectsSlice";
import { emptyDefinition } from "@/features/projects/utils/viewDraft";
import {
  installBrowser,
  openTab,
  sealedRows,
  visibleOnDevice,
  withoutWebCrypto,
} from "@/shared/crypto/__tests__/browserStorage";

const SAVED = emptyDefinition("table");

/** A draft whose content is easy to find again. */
const draft = (secret: string) => ({ ...SAVED, filter: secret }) as unknown as ViewDefinition;

/** Every project p opens with one saved view v. */
const projects = { projects: { p: { views: [{ id: "v", definition: SAVED }] } } };

/** Drafts in the persisted blob, and who is signed in. */
function persistDrafts(viewDrafts: unknown, userId: string | null = "user") {
  localStorage.setItem(
    "persist:root",
    JSON.stringify({
      theme: JSON.stringify({ themeMode: "dark" }),
      projectsUi: JSON.stringify({ sidebarWidth: 300, viewDrafts }),
    }),
  );
  localStorage.setItem("uniffy:auth", JSON.stringify(userId && { user: { id: userId } }));
}

async function projectsTab({ key = true, organizationId = "org-a" } = {}) {
  const tab = await openTab();
  const { viewDraftsMiddleware } = await import("@/features/projects/store/viewDraftsMiddleware");
  const ui = await import("@/features/projects/store/projectsUiSlice");
  const { authReducer, logout, setCredentials } = await import("@/features/auth/store/authSlice");
  const { resetOrganizationScope } = await import("@/features/auth/store/authActions");
  const { withSessionScope } = await import("@/app/sessionScope");
  const store = configureStore({
    reducer: withSessionScope(
      combineReducers({
        auth: authReducer,
        projects: () => projects as unknown as ProjectsState,
        projectsUi: ui.projectsUiReducer,
      }),
    ),
    middleware: (defaults) => defaults().concat(viewDraftsMiddleware),
  });
  const enter = (id: string) => {
    store.dispatch(resetOrganizationScope());
    store.dispatch(
      setCredentials({
        user: { id: "user" } as Parameters<typeof setCredentials>[0]["user"],
        accessToken: "access",
        refreshToken: "refresh",
        organizationId: id,
      }),
    );
  };
  const drafts = () => store.getState().projectsUi.viewDrafts;
  if (key) await tab.signIn();
  enter(organizationId);
  const stored = (id = "org-a") =>
    tab.readSealedValue<ViewDrafts>("view-drafts", { userId: "user", organizationId: id });
  return {
    ...tab,
    enter,
    put: (projectId: string, viewId: string, secret: string) =>
      store.dispatch(ui.putViewDraft({ projectId, viewId, definition: draft(secret) })),
    /** Changes some fields of what the view v of project p shows, as its controls do. */
    edit: (fields: Partial<ViewDefinition>) =>
      store.dispatch(
        ui.putViewDraft({
          projectId: "p",
          viewId: "v",
          definition: { ...(drafts().p?.v ?? SAVED), ...fields },
        }),
      ),
    drop: (projectId: string, viewId: string) =>
      store.dispatch(ui.dropViewDraft({ projectId, viewId })),
    logout: () => store.dispatch(logout()),
    drafts,
    shows: (expected: ViewDrafts) => vi.waitFor(() => expect(drafts()).toEqual(expected)),
    stored,
    stores: (expected: ViewDrafts | null, id = "org-a") =>
      vi.waitFor(async () => expect(await stored(id)).toEqual(expected)),
  };
}

// Every tab imports its module graph afresh, which takes seconds on a loaded runner.
vi.setConfig({ testTimeout: 30_000 });

/** Long enough for work under way to land. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

beforeEach(() => {
  installBrowser();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("stored view drafts", () => {
  it("survive a reload and rest sealed", async () => {
    const before = await projectsTab();
    before.put("p", "v1", "Secret client");
    before.put("p", "v2", "Secret supplier");
    before.drop("p", "v2");
    const expected = { p: { v1: draft("Secret client") } };
    await before.stores(expected);
    expect(await visibleOnDevice()).not.toContain("Secret");

    const after = await projectsTab({ key: false });
    expect(after.drafts()).toEqual({});
    await after.signIn();
    await after.shows(expected);

    after.drop("p", "v1");
    await vi.waitFor(async () => expect(await sealedRows()).toEqual([]));
  });

  it("join what the user did before the key arrived without undoing any of it", async () => {
    const before = await projectsTab();
    before.put("p", "changed", "old");
    before.put("p", "dropped", "old");
    before.put("p", "untouched", "old");
    await before.stores({
      p: { changed: draft("old"), dropped: draft("old"), untouched: draft("old") },
    });

    const tab = await projectsTab({ key: false });
    tab.put("p", "changed", "new");
    tab.put("p", "dropped", "new");
    tab.drop("p", "dropped");
    tab.put("q", "v", "new");
    await tab.signIn();
    const expected = {
      p: { changed: draft("new"), untouched: draft("old") },
      q: { v: draft("new") },
    };
    await tab.shows(expected);
    await tab.stores(expected);
  });

  it("keep a change made while the stored drafts were being read", async () => {
    const before = await projectsTab();
    before.put("p", "v", "old");
    await before.stores({ p: { v: draft("old") } });

    const tab = await projectsTab();
    tab.put("p", "v", "new");
    await tab.stores({ p: { v: draft("new") } });
    await settle();
    expect(tab.drafts()).toEqual({ p: { v: draft("new") } });
  });

  it("of two tabs do not overwrite each other", async () => {
    const mine = await projectsTab();
    const theirs = await projectsTab();
    await settle();
    mine.put("p", "v1", "mine");
    theirs.put("p", "v2", "theirs");
    theirs.put("q", "v1", "theirs");
    await mine.stores({
      p: { v1: draft("mine"), v2: draft("theirs") },
      q: { v1: draft("theirs") },
    });
    mine.drop("p", "v1");
    await mine.stores({ p: { v2: draft("theirs") }, q: { v1: draft("theirs") } });
    expect(theirs.drafts()).toEqual({ p: { v2: draft("theirs") }, q: { v1: draft("theirs") } });
  });

  it("stay with the user across a switch and rest under the organization they belong to", async () => {
    const tab = await projectsTab();
    tab.put("p", "v", "of A");
    tab.enter("org-b");
    tab.put("q", "v", "of B");
    expect(tab.drafts()).toEqual({ p: { v: draft("of A") }, q: { v: draft("of B") } });
    await tab.stores({ p: { v: draft("of A") } }, "org-a");
    await tab.stores({ q: { v: draft("of B") } }, "org-b");

    await tab.clearSealedValues("user", "org-a");
    expect(tab.drafts()).toEqual({ q: { v: draft("of B") } });
    expect(await tab.stored("org-a")).toBeNull();
    expect(await tab.stored("org-b")).toEqual({ q: { v: draft("of B") } });
  });

  it("stay in memory without Web Crypto", async () => {
    const tab = await projectsTab({ key: false });
    await withoutWebCrypto(async () => {
      tab.put("p", "v", "of A");
      tab.enter("org-b");
      tab.enter("org-a");
      await settle();
    });
    expect(tab.drafts()).toEqual({ p: { v: draft("of A") } });
    expect(await sealedRows()).toEqual([]);
  });

  it("are held through a device clear and stored again at once", async () => {
    const tab = await projectsTab();
    tab.put("p", "v1", "one");
    tab.put("q", "v2", "two");
    const expected = { p: { v1: draft("one") }, q: { v2: draft("two") } };
    await tab.stores(expected);
    await tab.clearDevice();
    expect(tab.drafts()).toEqual(expected);
    await tab.stores(expected);
  });

  it("take only the fields changed before the key arrived over the stored ones", async () => {
    const before = await projectsTab();
    const filter = draft("Secret client").filter;
    before.edit({ filter, visibleFields: [{ kind: "field", fieldId: "field_status" }] });
    const early = before.drafts().p.v;
    await before.stores({ p: { v: early } });

    const tab = await projectsTab({ key: false });
    tab.edit({ collapsedGroupKeys: ["one"] });
    tab.edit({ collapsedGroupKeys: ["one", "two"] });
    await tab.signIn();
    const expected = { p: { v: { ...early, collapsedGroupKeys: ["one", "two"] } } };
    await tab.shows(expected);
    await tab.stores(expected);

    tab.edit({ filter: null });
    await tab.stores({ p: { v: { ...expected.p.v, filter: null } } });
  });

  it("leave memory with the key", async () => {
    const tab = await projectsTab();
    tab.put("p", "v", "one");
    await tab.stores({ p: { v: draft("one") } });
    await tab.tearDown();
    expect(tab.drafts()).toEqual({});
  });

  it("are not dropped on the device because signing out empties the store", async () => {
    const tab = await projectsTab();
    tab.put("p", "v", "one");
    await tab.stores({ p: { v: draft("one") } });
    tab.logout();
    await settle();
    expect(tab.drafts()).toEqual({});
    expect(await tab.stored()).toEqual({ p: { v: draft("one") } });
  });
});

describe("view drafts in the persisted blob", () => {
  const persisted = {
    p: { v: { ...draft("Secret client"), columnWidths: [] }, w: { filter: "Secret" } },
  };
  const layout = { theme: '{"themeMode":"dark"}', projectsUi: '{"sidebarWidth":300}' };
  const blob = () => JSON.parse(localStorage.getItem("persist:root")!);

  it("leave the blob at once, show again and are sealed when the key opens", async () => {
    persistDrafts(persisted);
    const tab = await projectsTab({ key: false });
    expect(blob()).toEqual(layout);
    expect(tab.drafts()).toEqual({ p: { v: draft("Secret client") } });
    expect(await sealedRows()).toEqual([]);

    await tab.signIn();
    await tab.stores({ p: { v: draft("Secret client") } });
    expect(await visibleOnDevice()).not.toContain("Secret");
  });

  it("give way to a sealed draft of the same view", async () => {
    const before = await projectsTab();
    before.put("p", "v", "newer");
    await before.stores({ p: { v: draft("newer") } });

    persistDrafts({ p: { v: draft("older"), v2: draft("older") } });
    const tab = await projectsTab({ key: false });
    await tab.signIn();
    const expected = { p: { v: draft("newer"), v2: draft("older") } };
    await tab.shows(expected);
    await tab.stores(expected);
  });

  it.each([null, "someone-else"])("never reach another account (left by %s)", async (userId) => {
    persistDrafts(persisted, userId);
    const tab = await projectsTab();
    await settle();
    expect(blob()).toEqual(layout);
    expect(tab.drafts()).toEqual({});
    expect(await sealedRows()).toEqual([]);
  });

  it("go with a blob nothing can read", async () => {
    localStorage.setItem("persist:root", '{"projectsUi":"{\\"viewDrafts\\":Secret');
    await projectsTab();
    expect(localStorage.getItem("persist:root")).toBeNull();
  });
});
