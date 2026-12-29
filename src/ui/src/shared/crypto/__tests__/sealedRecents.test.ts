import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  installBrowser,
  openTab,
  sealedRows,
  visibleOnDevice,
  withoutWebCrypto,
} from "@/shared/crypto/__tests__/browserStorage";

interface Item {
  id: string;
  title: string;
}

const scope = { userId: "user", organizationId: "org" };
const elsewhere = { userId: "user", organizationId: "org-2" };

let clock = 1_000;

async function recentsTab({ key = true } = {}) {
  const tab = await openTab();
  const { createSealedRecents } = await import("@/shared/crypto/sealedRecents");
  const recents = createSealedRecents<Item>({ name: "opened", limit: 3, idOf: (item) => item.id });
  if (key) await tab.signIn();
  return {
    ...tab,
    recents,
    open: (id: string, target = scope) => {
      clock += 1;
      return recents.record(target, { id, title: `Secret ${id}` });
    },
    ids: (target = scope) => recents.items(target).map((item) => item.id),
  };
}

beforeEach(() => {
  installBrowser();
  vi.spyOn(Date, "now").mockImplementation(() => clock);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("sealed recents", () => {
  it("lists the newest first, once each and up to the limit", async () => {
    const tab = await recentsTab();
    for (const id of ["a", "b", "c", "a", "d"]) void tab.open(id);
    expect(tab.ids()).toEqual(["d", "a", "c"]);
    expect(tab.ids(elsewhere)).toEqual([]);
  });

  it("shows the list again after a reload and stores titles sealed", async () => {
    const before = await recentsTab();
    await before.open("a");
    await before.open("b");
    expect(await visibleOnDevice()).not.toContain("Secret");

    const after = await recentsTab();
    expect(after.ids()).toEqual([]);
    const shown = vi.fn();
    after.recents.subscribe(shown);
    await after.recents.refresh(scope);
    expect(after.ids()).toEqual(["b", "a"]);
    expect(shown).toHaveBeenCalledOnce();

    const items = after.recents.items(scope);
    await after.recents.refresh(scope);
    expect(after.recents.items(scope)).toBe(items);
    expect(shown).toHaveBeenCalledOnce();
  });

  it("joins what two tabs recorded", async () => {
    const mine = await recentsTab();
    const theirs = await recentsTab();
    await mine.open("a");
    await theirs.open("b");
    await mine.open("c");
    expect(mine.ids()).toEqual(["c", "b", "a"]);
    await theirs.recents.refresh(scope);
    expect(theirs.ids()).toEqual(["c", "b", "a"]);
  });

  it("keeps what was opened before the key arrives and then stores it with the rest", async () => {
    await (await recentsTab()).open("stored");
    const tab = await recentsTab({ key: false });
    await tab.recents.refresh(scope);
    await tab.open("early");
    expect(tab.ids()).toEqual(["early"]);

    await tab.signIn();
    await vi.waitFor(() => expect(tab.ids()).toEqual(["early", "stored"]));
    const next = await recentsTab();
    await next.recents.refresh(scope);
    expect(next.ids()).toEqual(["early", "stored"]);
  });

  it("keeps the list in memory only without Web Crypto", async () => {
    const tab = await recentsTab({ key: false });
    await withoutWebCrypto(async () => {
      await tab.open("a");
      await tab.recents.refresh(scope);
    });
    expect(tab.ids()).toEqual(["a"]);
    expect(await sealedRows()).toEqual([]);
  });

  it("drops the list with a device clear and starts a new one", async () => {
    const tab = await recentsTab();
    await tab.open("a");
    await tab.open("b");
    const shown = vi.fn();
    tab.recents.subscribe(shown);
    await tab.clearDevice();
    expect(tab.ids()).toEqual([]);
    expect(shown).toHaveBeenCalled();
    await tab.recents.refresh(scope);
    expect(tab.ids()).toEqual([]);
    expect(await sealedRows()).toEqual([]);

    await tab.open("c");
    const next = await recentsTab();
    await next.recents.refresh(scope);
    expect(next.ids()).toEqual(["c"]);
  });

  it("keeps what the device never had when the first key wipes it", async () => {
    const tab = await recentsTab({ key: false });
    await tab.open("early");
    await tab.signIn();
    expect(tab.ids()).toEqual(["early"]);
    await vi.waitFor(async () => expect(await sealedRows()).toHaveLength(1));
  });

  it("forgets the cleared organization and every list once the key goes", async () => {
    const tab = await recentsTab();
    await tab.open("a");
    await tab.open("b", elsewhere);
    const reading = tab.recents.refresh(scope);
    await tab.clearSealedValues("user", "org");
    await reading;
    expect(tab.ids()).toEqual([]);
    expect(tab.ids(elsewhere)).toEqual(["b"]);

    await tab.tearDown();
    expect(tab.ids(elsewhere)).toEqual([]);
  });
});
