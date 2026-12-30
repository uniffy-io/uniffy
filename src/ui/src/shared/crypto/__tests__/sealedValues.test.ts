import "fake-indexeddb/auto";
import { openDB } from "idb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  installBrowser,
  openTab,
  sealedRows,
  visibleOnDevice,
  withoutWebCrypto,
  type Tab,
} from "@/shared/crypto/__tests__/browserStorage";

const SECRET = "Acquire the competitor";
const scope = { userId: "user", organizationId: "org" };
const colleague = { userId: "other", organizationId: "org" };
const elsewhere = { userId: "user", organizationId: "org-2" };

let tab: Tab;

beforeEach(async () => {
  installBrowser();
  tab = await openTab();
  await tab.signIn();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
});

const read = (target = scope, name = "note") => tab.readSealedValue(name, target);

describe("sealed values", () => {
  it("reads back what was written, also in the next session", async () => {
    expect(await read()).toBeNull();
    expect(await tab.writeSealedValue("note", scope, { title: SECRET })).toBe(true);
    expect(await read()).toEqual({ title: SECRET });

    tab = await openTab();
    await tab.signIn();
    expect(await read()).toEqual({ title: SECRET });

    expect(await tab.deleteSealedValue("note", scope)).toBe(true);
    expect(await read()).toBeNull();
  });

  it("stores everything but ids sealed", async () => {
    await tab.writeSealedValue("note", scope, { title: SECRET });
    expect(await visibleOnDevice()).not.toContain(SECRET);
    const [row] = await sealedRows();
    expect(row).toEqual({
      key: "user:org:note",
      organization: "user:org",
      userId: "user",
      revision: expect.any(String),
      data: expect.any(ArrayBuffer),
    });
  });

  it("refuses a row copied under another name, user or organization", async () => {
    await tab.writeSealedValue("note", scope, SECRET);
    const [row] = await sealedRows();
    const db = await openDB("uniffy-sealed-values");
    for (const key of ["other:org:note", "user:org-2:note", "user:org:draft"]) {
      await db.put("values", { ...row, key });
    }
    db.close();
    expect(await read(colleague)).toBeNull();
    expect(await read(elsewhere)).toBeNull();
    expect(await read(scope, "draft")).toBeNull();
    expect(await read()).toBe(SECRET);
    // An unreadable row does not block the value that belongs there.
    expect(await tab.writeSealedValue("note", colleague, "theirs")).toBe(true);
    expect(await read(colleague)).toBe("theirs");
  });

  it("clears one organization or everything of one user", async () => {
    const all = [scope, elsewhere, colleague];
    for (const target of all) await tab.writeSealedValue("note", target, SECRET);
    const left = () => Promise.all(all.map(async (target) => (await read(target)) !== null));

    await tab.clearSealedValues("user", "org");
    expect(await left()).toEqual([false, true, true]);
    await tab.clearSealedValues("user");
    expect(await left()).toEqual([false, false, true]);
    expect(await sealedRows()).toHaveLength(1);
  });

  it.each([
    ["the user", () => tab.clearSealedValues("user")],
    ["the organization", () => tab.clearSealedValues("user", "org")],
    ["the device", () => tab.clearDevice()],
  ])("drops a write that a clear of %s overtakes", async (_name, clear) => {
    const writing = tab.writeSealedValue("note", scope, SECRET);
    await clear();
    expect(await writing).toBe(false);
    expect(await sealedRows()).toEqual([]);
    expect(await tab.writeSealedValue("note", scope, "later")).toBe(true);
  });

  it("keeps the changes of two tabs that write at the same time", async () => {
    const other = await openTab();
    await other.signIn();
    const add = (item: string) => (stored: string[] | null) => [...(stored ?? []), item];
    await Promise.all(
      Array.from({ length: 5 }, (_, turn) => [
        tab.updateSealedValue("list", scope, add(`mine ${turn}`)),
        other.updateSealedValue("list", scope, add(`theirs ${turn}`)),
      ]).flat(),
    );
    const list = await tab.readSealedValue<string[]>("list", scope);
    expect(list).toHaveLength(10);
    expect(new Set(list).size).toBe(10);
  });

  it("removes a value that changes to null and leaves one that does not change", async () => {
    await tab.writeSealedValue("note", scope, [1]);
    const [before] = await sealedRows();
    expect(await tab.updateSealedValue("note", scope, (stored) => stored)).toEqual([1]);
    expect((await sealedRows())[0].revision).toBe(before.revision);
    expect(await tab.updateSealedValue("note", scope, () => null)).toBeNull();
    expect(await sealedRows()).toEqual([]);
  });
});

describe("without a key", () => {
  it("stores nothing and tells followers when the key arrives", async () => {
    tab = await openTab();
    const onKey = vi.fn(() => void tab.writeSealedValue("note", scope, SECRET));
    tab.followSealedValues({ onKey, onForget: vi.fn() });
    expect(await tab.writeSealedValue("note", scope, SECRET)).toBe(false);
    expect(await read()).toBeNull();
    expect(await sealedRows()).toEqual([]);
    expect(onKey).not.toHaveBeenCalled();

    await tab.signIn();
    expect(onKey).toHaveBeenCalledOnce();
    await vi.waitFor(async () => expect(await read()).toBe(SECRET));
  });

  it("stores nothing without Web Crypto and does not fail over it", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await withoutWebCrypto(async () => {
      expect(await tab.writeSealedValue("note", scope, SECRET)).toBe(false);
      expect(await tab.deleteSealedValue("note", scope)).toBe(false);
      expect(await read()).toBeNull();
      await tab.clearSealedValues("user");
    });
    expect(await sealedRows()).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
  });
});

it("tells followers what to forget", async () => {
  const forgotten: boolean[][] = [];
  const all = [scope, elsewhere, colleague];
  const onWipe = vi.fn();
  tab.followSealedValues({
    onKey: () => {},
    onWipe,
    onForget: (covers) => void forgotten.push(all.map(covers)),
  });
  await tab.clearSealedValues("user", "org");
  await tab.clearSealedValues("user");
  await tab.clearDevice();
  expect(onWipe).toHaveBeenCalledOnce();
  await tab.tearDown();
  expect(forgotten).toEqual([
    [true, false, false],
    [true, true, false],
    [true, true, true],
  ]);
});
