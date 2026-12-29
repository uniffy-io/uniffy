import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setThemeMode } from "@/config/theme/themeSlice";
import {
  openEventModal,
  selectEvent,
  setViewMode,
} from "@/features/calendar/store/calendarUiSlice";
import {
  openCreateChannelModal,
  setDensity,
  setReplyToMessage,
  toggleChannelsSection,
} from "@/features/chat/store/chatUiSlice";
import { AUTH_STORAGE_KEY } from "@/features/auth/store/credentialStorage";
import { writeTabOrganization } from "@/features/auth/store/tabOrganizationStorage";
import { openView, putViewDraft } from "@/features/projects/store/projectsUiSlice";
import { emptyDefinition } from "@/features/projects/utils/viewDraft";

const ROOT_KEY = "persist:root";
// Every tab imports the whole store module graph afresh, which takes seconds on a loaded runner.
const TAB_IMPORT_TIMEOUT_MS = 20_000;

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    key: (index: number) => [...values.keys()][index] ?? null,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  };
}

/** One browser tab: its own module graph and store over the shared localStorage. */
async function openTab() {
  vi.resetModules();
  const tab = await import("@/app/store");
  await new Promise<void>((resolve) => {
    if (tab.persistor.getState().bootstrapped) return resolve();
    const unsubscribe = tab.persistor.subscribe(() => {
      if (!tab.persistor.getState().bootstrapped) return;
      unsubscribe();
      resolve();
    });
  });
  await tab.persistor.flush();
  return tab;
}

beforeEach(() => {
  vi.stubGlobal("localStorage", memoryStorage());
  vi.stubGlobal("sessionStorage", memoryStorage());
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

it(
  "persists layout only and keeps one tab's slices when another tab writes",
  async () => {
    const tabA = await openTab();
    const tabB = await openTab();

    tabA.store.dispatch(setDensity("compact"));
    tabA.store.dispatch(toggleChannelsSection());
    tabA.store.dispatch(openCreateChannelModal("category-a"));
    tabA.store.dispatch(
      setReplyToMessage({
        id: "message-a",
        channelId: "channel-a",
        senderName: "Ada",
        contentPreview: "Org A reply",
      }),
    );
    tabA.store.dispatch(setViewMode("month"));
    tabA.store.dispatch(selectEvent("event-a"));
    tabA.store.dispatch(openEventModal({ mode: "create", prefill: { title: "Org A meeting" } }));
    await tabA.persistor.flush();

    tabB.store.dispatch(setThemeMode("dark"));
    await tabB.persistor.flush();

    const stored = localStorage.getItem(ROOT_KEY)!;
    expect(stored).not.toContain("Org A reply");
    expect(stored).not.toContain("Org A meeting");

    const fresh = await openTab();
    const state = fresh.store.getState();
    expect(state.theme.themeMode).toBe("dark");
    expect(state.chatUi).toMatchObject({
      density: "compact",
      channelsSectionCollapsed: true,
      replyToMessage: null,
      editingMessage: null,
      createChannelModalOpen: false,
      createChannelCategoryId: null,
    });
    expect(state.calendarUi).toMatchObject({
      viewMode: "month",
      selectedEventId: null,
      isEventModalOpen: false,
      eventModalPrefill: null,
    });
  },
  TAB_IMPORT_TIMEOUT_MS,
);

it(
  "drops recording recents an older client persisted",
  async () => {
    localStorage.setItem(
      ROOT_KEY,
      JSON.stringify({
        recording: JSON.stringify({
          source: "window",
          recents: [{ fileId: "file-a", filename: "Org A demo.webm", finishedAt: 1 }],
        }),
        _persist: JSON.stringify({ version: 5, rehydrated: true }),
      }),
    );

    const tab = await openTab();

    expect(tab.store.getState().recording.source).toBe("window");
    expect(tab.store.getState().recording).not.toHaveProperty("recents");
    expect(localStorage.getItem(ROOT_KEY)).not.toContain("Org A demo");
  },
  TAB_IMPORT_TIMEOUT_MS,
);

it(
  "removes entries that moved to the sealed stores and keeps layout",
  async () => {
    const draft = { ...emptyDefinition("table"), filter: "Secret client" };
    localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify({ user: { id: "user" } }));
    writeTabOrganization("user", { id: "org", slug: "acme" });
    localStorage.setItem(
      ROOT_KEY,
      JSON.stringify({
        projectsUi: JSON.stringify({
          activeViewIds: { p: "view" },
          columnWidths: { p: { view: { field_title: 420 } } },
          viewDrafts: { p: { view: draft } },
        }),
        _persist: JSON.stringify({ version: 7, rehydrated: true }),
      }),
    );
    const moved = [
      "uniffy:recent-items:org:user",
      "uniffy:time:recent-picks:org:user",
      "uniffy-files-view:filter:org:user",
    ];
    for (const key of moved) localStorage.setItem(key, "Secret title");
    localStorage.setItem("uniffy-files-view", JSON.stringify({ viewMode: "list" }));
    localStorage.setItem("uniffy:last-org:user", "acme");

    const tab = await openTab();

    for (const key of moved) expect(localStorage.getItem(key)).toBeNull();
    expect(localStorage.getItem(ROOT_KEY)).not.toContain("Secret");
    expect(localStorage.getItem("uniffy-files-view")).not.toBeNull();
    expect(localStorage.getItem("uniffy:last-org:user")).toBe("acme");
    const { projectsUi } = tab.store.getState();
    // Unsaved work waits in memory for the key that seals it.
    expect(projectsUi.viewDrafts).toEqual({ p: { view: draft } });
    expect(projectsUi.activeViewIds).toEqual({ p: "view" });
    expect(projectsUi.columnWidths).toEqual({ p: { view: { field_title: 420 } } });
  },
  TAB_IMPORT_TIMEOUT_MS,
);

it(
  "never writes an unsaved view draft into the persisted blob",
  async () => {
    const tab = await openTab();
    tab.store.dispatch(
      putViewDraft({
        projectId: "p",
        viewId: "view",
        definition: { filter: "Secret client" } as never,
      }),
    );
    tab.store.dispatch(openView({ projectId: "p", viewId: "view" }));
    await tab.persistor.flush();
    expect(tab.store.getState().projectsUi.viewDrafts).toHaveProperty("p");
    expect(localStorage.getItem(ROOT_KEY)).toContain("activeViewIds");
    expect(localStorage.getItem(ROOT_KEY)).not.toContain("Secret");
  },
  TAB_IMPORT_TIMEOUT_MS,
);
