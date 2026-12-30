import "fake-indexeddb/auto";
import { combineReducers, configureStore } from "@reduxjs/toolkit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  installBrowser,
  openTab,
  sealedRows,
  visibleOnDevice,
  withoutWebCrypto,
} from "@/shared/crypto/__tests__/browserStorage";

const TAGS_A = { tagIds: ["tag-a"], ownerIds: ["owner-a"] };
const budget = { id: "filter-budget", name: "Secret budget", criteria: TAGS_A };
const legal = { id: "filter-legal", name: "Secret legal", criteria: { tagIds: ["tag-l"] } };

/** The Files page of one tab: the slice and the middleware over the browser's storage. */
async function filesTab({ key = true, organizationId = "org-a" } = {}) {
  const tab = await openTab();
  const slice = await import("@/features/files/store/filesSlice");
  const { filesFilterMiddleware } = await import("@/features/files/store/filesFilterMiddleware");
  const { setCredentials } = await import("@/features/auth/store/authSlice");
  const { resetOrganizationScope } = await import("@/features/auth/store/authActions");
  const { withSessionScope } = await import("@/app/sessionScope");
  const { projectsUiReducer } = await import("@/features/projects/store/projectsUiSlice");
  const store = configureStore({
    reducer: withSessionScope(
      combineReducers({ files: slice.filesReducer, projectsUi: projectsUiReducer }),
    ),
    middleware: (defaults) => defaults().concat(filesFilterMiddleware),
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
  if (key) await tab.signIn();
  enter(organizationId);
  return {
    ...tab,
    enter,
    pick: (filter: typeof budget | typeof legal) => store.dispatch(slice.setActiveFilter(filter)),
    clear: () => store.dispatch(slice.clearActiveFilter()),
    active: () => store.getState().files.activeFilter,
    pending: () => store.getState().files.filterPending,
    /** Filters of the lists the Files page would load from now on, in order. */
    loads: () => {
      const loaded: (string | null)[] = [];
      const note = () => {
        const { filterPending, activeFilter } = store.getState().files;
        if (!filterPending && loaded.at(-1) !== activeFilter.id) loaded.push(activeFilter.id);
      };
      note();
      store.subscribe(note);
      return loaded;
    },
    shows: (filter: object | null) =>
      vi.waitFor(() =>
        expect(store.getState().files.activeFilter).toEqual(
          filter ?? { id: null, name: null, criteria: null },
        ),
      ),
    stored: (id = "org-a") =>
      tab.readSealedValue("files-filter", { userId: "user", organizationId: id }),
  };
}

// Every tab imports its module graph afresh, which takes seconds on a loaded runner.
vi.setConfig({ testTimeout: 30_000 });

/** Long enough for a read under way to land. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

beforeEach(() => {
  installBrowser();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("active Files filter", () => {
  it("comes back after a reload and names nothing on the device", async () => {
    const before = await filesTab();
    before.pick(budget);
    await vi.waitFor(async () => expect(await before.stored()).toEqual(budget));
    const visible = await visibleOnDevice();
    for (const secret of ["Secret", "tag-a", "owner-a"]) expect(visible).not.toContain(secret);

    const after = await filesTab({ key: false });
    expect(after.active().id).toBeNull();
    await after.signIn();
    await after.shows(budget);

    after.clear();
    await vi.waitFor(async () => expect(await sealedRows()).toEqual([]));
  });

  it("holds the first list until the stored filter is back", async () => {
    const before = await filesTab();
    before.pick(budget);
    await vi.waitFor(async () => expect(await before.stored()).toEqual(budget));

    const after = await filesTab({ key: false });
    const loads = after.loads();
    await settle();
    expect(loads).toEqual([]);
    await after.signIn();
    await after.shows(budget);
    await settle();
    expect(loads).toEqual([budget.id]);
  });

  it("holds no list once the device has nothing or the user chose", async () => {
    const tab = await filesTab();
    expect(tab.pending()).toBe(true);
    await vi.waitFor(() => expect(tab.pending()).toBe(false));

    tab.enter("org-b");
    expect(tab.pending()).toBe(true);
    tab.pick(legal);
    expect(tab.pending()).toBe(false);
  });

  it("lets the list load when no key comes and still brings the filter in later", async () => {
    const before = await filesTab();
    before.pick(budget);
    await vi.waitFor(async () => expect(await before.stored()).toEqual(budget));

    const tab = await filesTab({ key: false });
    expect(tab.pending()).toBe(true);
    await vi.waitFor(() => expect(tab.pending()).toBe(false), 2_000);
    expect(tab.active().id).toBeNull();
    await tab.signIn();
    await tab.shows(budget);
  });

  it("keeps each organization's filter apart and loads it when the tab returns", async () => {
    const tab = await filesTab();
    tab.pick(budget);
    tab.enter("org-b");
    await settle();
    expect(tab.active().id).toBeNull();
    tab.pick(legal);
    tab.enter("org-a");
    await tab.shows(budget);
    expect(await tab.stored("org-b")).toEqual(legal);
  });

  it("saves a choice made before the key arrived, over the stored one", async () => {
    const earlier = await filesTab();
    earlier.pick(budget);
    await vi.waitFor(async () => expect(await earlier.stored()).toEqual(budget));

    const tab = await filesTab({ key: false });
    tab.pick(legal);
    await tab.signIn();
    await vi.waitFor(async () => expect(await tab.stored()).toEqual(legal));
    await settle();
    expect(tab.active()).toEqual(legal);
  });

  it("does not bring back a filter cleared while the stored one was being read", async () => {
    const earlier = await filesTab();
    earlier.pick(budget);
    await vi.waitFor(async () => expect(await earlier.stored()).toEqual(budget));

    const tab = await filesTab();
    tab.clear();
    await settle();
    expect(tab.active().id).toBeNull();
    expect(await tab.stored()).toBeNull();
  });

  it("saves the choice of an organization left before the key arrived", async () => {
    const tab = await filesTab({ key: false });
    tab.pick(budget);
    tab.enter("org-b");
    await tab.signIn();
    await vi.waitFor(async () => expect(await tab.stored()).toEqual(budget));
    expect(tab.active().id).toBeNull();
  });

  it("stays in memory without Web Crypto, across a switch and back", async () => {
    const tab = await filesTab({ key: false });
    await withoutWebCrypto(async () => {
      tab.pick(budget);
      tab.enter("org-b");
      await settle();
      expect(tab.active().id).toBeNull();
      expect(tab.pending()).toBe(false);
      tab.enter("org-a");
      await tab.shows(budget);
    });
    expect(await sealedRows()).toEqual([]);
  });

  it("holds the filter through a device clear and drops it with the key", async () => {
    const tab = await filesTab();
    tab.pick(budget);
    await vi.waitFor(async () => expect(await tab.stored()).toEqual(budget));
    await tab.clearDevice();
    await settle();
    expect(tab.active()).toEqual(budget);
    expect(await sealedRows()).toEqual([]);

    tab.pick(legal);
    await vi.waitFor(async () => expect(await tab.stored()).toEqual(legal));
    await tab.tearDown();
    expect(tab.active().id).toBeNull();
  });

  it("clearStoredFilesFilters drops the choices of one user that wait for the key", async () => {
    const tab = await filesTab({ key: false });
    const { clearStoredFilesFilters } = await import("@/features/files/store/filesFilterStorage");
    tab.pick(budget);
    clearStoredFilesFilters("someone-else");
    tab.enter("org-b");
    tab.pick(legal);
    clearStoredFilesFilters("user");
    await tab.signIn();
    await settle();
    expect(await sealedRows()).toEqual([]);
  });
});
