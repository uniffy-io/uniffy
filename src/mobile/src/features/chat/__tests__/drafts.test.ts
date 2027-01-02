import { QueryClient, onlineManager } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  deleteDraftOptions,
  draftTakenByMessage,
  draftsKey,
  removeDraftFromCache,
  saveDraftAgain,
  saveDraftOptions,
  withOwnDrafts,
} from "@features/chat/drafts";

const { saveDraft, deleteDraft, waiting } = vi.hoisted(() => ({
  saveDraft: vi.fn(),
  deleteDraft: vi.fn(),
  waiting: new Set<string>(),
}));
vi.mock("@features/chat/chatApi", () => ({ chatApi: { saveDraft, deleteDraft } }));
vi.mock("@features/chat/pendingSends", () => ({
  isSendWaiting: (_org: string, key: string) => waiting.has(key),
}));

const ORG = "org";
const ROOM = { channelId: "room" };
/** Server time in seconds, far from the clock of the phone. */
const now = 100;
let client: QueryClient;

const field = () =>
  client.getQueryData<Record<string, { content: string }>>(draftsKey(ORG))?.room?.content;
const write = (content: string) =>
  client
    .getMutationCache()
    .build(client, saveDraftOptions(client, ORG))
    .execute({ ...ROOM, content });
const clear = () =>
  client.getMutationCache().build(client, deleteDraftOptions(client, ORG)).execute(ROOM);
const onServer = (content: string) => ({
  room: { channelId: "room", rootMessageId: null, content, updatedAtMs: now * 1000 },
});
const settle = () => vi.advanceTimersByTimeAsync(10);

beforeEach(() => {
  vi.useFakeTimers();
  client = new QueryClient();
  waiting.clear();
  saveDraft.mockReset().mockImplementation(async () => ({
    draft: { updatedAt: { seconds: BigInt(now), nanos: 500_000_000 } },
  }));
  deleteDraft.mockReset().mockResolvedValue({});
});
afterEach(() => {
  onlineManager.setOnline(true);
  client.clear();
  vi.useRealTimers();
});

describe("a draft a message took from the server", () => {
  it("stays while a message of this phone is on its way, and is saved again after it", async () => {
    await write("typed since");
    waiting.add("room");
    draftTakenByMessage(client, ORG, "room", (now + 1) * 1000);
    expect(field()).toBe("typed since");

    saveDraftAgain(client, ORG, ROOM);
    waiting.clear();
    await settle();
    expect(saveDraft).toHaveBeenCalledTimes(2);
    expect(saveDraft).toHaveBeenLastCalledWith({
      organizationId: ORG,
      channelId: "room",
      content: "typed since",
    });
  });

  it("stays when the news of it is older than the draft", async () => {
    await write("typed since");
    draftTakenByMessage(client, ORG, "room", now * 1000);
    expect(field()).toBe("typed since");
  });

  it("goes when another device sent the message", async () => {
    await write("hello");
    draftTakenByMessage(client, ORG, "room", (now + 1) * 1000);
    expect(field()).toBeUndefined();
  });

  it("is not saved again when nothing was written since", async () => {
    await write("sent");
    removeDraftFromCache(client, ORG, "room");
    saveDraftAgain(client, ORG, ROOM);
    await settle();
    expect(saveDraft).toHaveBeenCalledTimes(1);
  });
});

describe("the drafts of the server", () => {
  it("do not replace what waits for the network", async () => {
    onlineManager.setOnline(false);
    void write("written offline");
    await settle();
    expect(withOwnDrafts(client, ORG, client.getQueryData(draftsKey(ORG)), {}).room.content).toBe(
      "written offline",
    );
  });

  it("do not bring back what was deleted without a network", async () => {
    client.setQueryData(draftsKey(ORG), onServer("old"));
    onlineManager.setOnline(false);
    void clear();
    await settle();
    expect(withOwnDrafts(client, ORG, {}, onServer("old"))).toEqual({});
  });

  it("do not replace what was written while they were read", async () => {
    const before = client.getQueryData<never>(draftsKey(ORG));
    await write("newer");
    expect(withOwnDrafts(client, ORG, before, onServer("older")).room.content).toBe("newer");
  });

  it("bring changes of another device", async () => {
    client.setQueryData(draftsKey(ORG), onServer("mine"));
    const before = client.getQueryData<never>(draftsKey(ORG));
    expect(withOwnDrafts(client, ORG, before, onServer("theirs")).room.content).toBe("theirs");
    expect(withOwnDrafts(client, ORG, before, {})).toEqual({});
  });
});

it("writes drafts in order once the network is back", async () => {
  const order: string[] = [];
  saveDraft.mockImplementation(async ({ content }: { content: string }) => {
    if (content === "first") await new Promise((resolve) => setTimeout(resolve, 50));
    order.push(content);
    return {};
  });
  onlineManager.setOnline(false);
  void write("first");
  void write("second");
  await settle();
  client.mount();
  onlineManager.setOnline(true);
  await vi.advanceTimersByTimeAsync(200);
  client.unmount();
  expect(order).toEqual(["first", "second"]);
});
