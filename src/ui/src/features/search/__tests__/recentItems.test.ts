import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SearchResultType } from "@uniffy/proto/search/v1/search_pb";
import {
  installBrowser,
  openTab,
  sealedRows,
  visibleOnDevice,
} from "@/shared/crypto/__tests__/browserStorage";

type RecentItems = typeof import("@/features/search/utils/recentItems");

let recents: RecentItems;

beforeEach(async () => {
  installBrowser();
  const tab = await openTab();
  recents = await import("@/features/search/utils/recentItems");
  await tab.signIn("user-a");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

function record(
  organizationId: string,
  userId: string,
  title: string,
  type = SearchResultType.NOTE,
) {
  recents.recordRecentItem(organizationId, userId, {
    urn: `urn:uniffy:content:NOTE:${organizationId}`,
    title,
    type,
    url: `/notes/${organizationId}`,
  });
}

const titles = (organizationId: string, userId: string) =>
  recents.recentItems.items({ organizationId, userId }).map((item) => item.title);

describe("recent items", () => {
  it("shows a title at once and stores it unreadable", async () => {
    record("org-a", "user-a", "Merger plan");
    expect(titles("org-a", "user-a")).toEqual(["Merger plan"]);
    await vi.waitFor(async () => expect(await sealedRows()).toHaveLength(1));
    expect(await visibleOnDevice()).not.toContain("Merger");
  });

  it("skips untitled content and calls", () => {
    record("org-a", "user-a", "  ");
    record("org-a", "user-a", "Standup", SearchResultType.CALL);
    expect(titles("org-a", "user-a")).toEqual([]);
  });

  it("drops every organization's titles for the signed-out user only", () => {
    record("org-a", "user-a", "Plan");
    record("org-b", "user-a", "Budget");
    record("org-a", "user-b", "Roadmap");

    recents.clearRecentItemsForUser("user-a");

    expect(titles("org-a", "user-a")).toEqual([]);
    expect(titles("org-b", "user-a")).toEqual([]);
    expect(titles("org-a", "user-b")).toEqual(["Roadmap"]);
  });
});
