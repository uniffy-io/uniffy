import { nativeStorage } from "@shared/realtime/__tests__/storageHarness";
import { beforeEach, expect, it, vi } from "vitest";
import {
  clearUserDrafts,
  isDrainableGeneration,
  listDraftKeys,
  resumeDraftStorage,
  settleDraftWrites,
  storedGenerations,
} from "@shared/realtime/draftStorage";
import {
  createKeptText,
  keptKind,
  listKeptTexts,
  newNoteKey,
  seriesKey,
} from "@shared/realtime/keptTexts";

type Shopping = { title: string; content: string };
const SHOPPING: Shopping = { title: "Shopping", content: "Sugar\n\nMilk" };
const KEY = newNoteKey("alice", "org");

const kept = (key: string, id: string) => createKeptText<Shopping>(key, id);
const contentsOf = async (key: string) =>
  (await kept(key, "reader").others()).map(({ content }) => content);

beforeEach(async () => {
  nativeStorage.failInsert = false;
  for (const user of ["alice", "bob"]) {
    await clearUserDrafts(user);
    resumeDraftStorage(user);
  }
});

it("offers what was written to the next page for the same thing, person and organization", async () => {
  const text = kept(KEY, "one");
  text.keep(SHOPPING);
  await text.flush();
  expect(await text.others()).toEqual([]);
  const [found] = await kept(KEY, "two").others();
  expect(found).toMatchObject(SHOPPING);
  expect(await contentsOf(newNoteKey("alice", "other"))).toEqual([]);
  expect(await contentsOf(newNoteKey("bob", "org"))).toEqual([]);
  expect(await contentsOf(seriesKey("alice", "org", "e1"))).toEqual([]);
});

it("stores the newest text a moment after a key", async () => {
  vi.useFakeTimers();
  const text = kept(KEY, "one");
  text.keep({ ...SHOPPING, content: "S" });
  text.keep({ ...SHOPPING, content: "Su" });
  vi.advanceTimersByTime(500);
  vi.useRealTimers();
  await settleDraftWrites();
  expect(await contentsOf(KEY)).toEqual(["Su"]);
});

it("goes when it was saved or thrown away, and a late key does not bring it back", async () => {
  const text = kept(KEY, "one");
  text.keep(SHOPPING);
  await text.flush();
  text.keep({ ...SHOPPING, content: "late" });
  await text.forget();
  text.keep(SHOPPING);
  await text.flush();
  expect(await contentsOf(KEY)).toEqual([]);
});

it("goes when everything written was deleted again", async () => {
  const text = kept(KEY, "one");
  text.keep(SHOPPING);
  await text.flush();
  text.keep(null);
  await text.flush();
  expect(await contentsOf(KEY)).toEqual([]);
});

it("is no document that waits for the server, and nothing is left after sign-out", async () => {
  const text = kept(seriesKey("alice", "org", "e1"), "one");
  text.keep(SHOPPING);
  await text.flush();
  const [key] = await listDraftKeys("alice");
  expect((await storedGenerations(key)).some(isDrainableGeneration)).toBe(false);
  await clearUserDrafts("alice");
  resumeDraftStorage("alice");
  expect(await listDraftKeys("alice")).toEqual([]);
});

it("tries again after the device could not store it", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const text = kept(KEY, "one");
  nativeStorage.failInsert = true;
  text.keep(SHOPPING);
  await expect(text.flush()).rejects.toThrow();
  nativeStorage.failInsert = false;
  await text.flush();
  expect(await contentsOf(KEY)).toEqual([SHOPPING.content]);
  warn.mockRestore();
});

it("tells kept texts from the drafts of live documents", async () => {
  expect(keptKind(KEY)).toBe("note");
  expect(keptKind(seriesKey("alice", "org", "e1"))).toBe("description");
  expect(keptKind("realtime.alice.org.NOTE.n1")).toBeNull();
  expect(keptKind("realtime.alice.org.CALENDAR_EVENT.e1")).toBeNull();

  for (const id of ["one", "two"]) {
    const text = kept(KEY, id);
    text.keep(SHOPPING);
    await text.flush();
  }
  const description = kept(seriesKey("alice", "other", "e1"), "three");
  description.keep(SHOPPING);
  await description.flush();
  const texts = await listKeptTexts("alice");
  expect(texts).toHaveLength(3);
  expect(texts).toEqual(
    expect.arrayContaining([
      { organizationId: "org", kind: "note" },
      { organizationId: "org", kind: "note" },
      { organizationId: "other", kind: "description" },
    ]),
  );
});
