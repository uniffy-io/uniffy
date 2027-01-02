import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryObserver } from "@tanstack/react-query";
import { AppQueryClient } from "@core/api/appQueryClient";
import type { SerializedMessage } from "@features/chat/chatSerializer";
import {
  applyThreadReaction,
  changeReactions,
  keepReactions,
  refreshThread,
  removeReply,
} from "@features/chat/threadCache";

const client = new AppQueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
const cleanups: (() => void)[] = [];

/** An open thread screen: both of its queries with an observer. */
async function openThread(rootId: string, replyIds: string[], channelId = "channel") {
  const thread = vi.fn(async () => ({ replyCount: replyIds.length }));
  const replies = vi.fn(async () => replyIds.map((id) => ({ id })));
  for (const [name, queryFn] of Object.entries({ thread, threadMessages: replies })) {
    const queryKey = ["chat", name, "org", channelId, rootId];
    await client.fetchQuery({ queryKey, queryFn: queryFn as () => Promise<unknown> });
    const observer = new QueryObserver(client, {
      queryKey,
      queryFn: queryFn as () => Promise<unknown>,
    });
    cleanups.push(observer.subscribe(() => {}));
  }
  thread.mockClear();
  replies.mockClear();
  return { thread, replies };
}

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  client.clear();
});

describe("open threads and stream events", () => {
  it("asks nothing for messages the thread does not show", async () => {
    const open = await openThread("root", ["a"]);
    refreshThread(client, "org", "channel", "other root");
    removeReply(client, "org", "channel", "elsewhere");
    expect(open.thread).not.toHaveBeenCalled();
    expect(open.replies).not.toHaveBeenCalled();
  });

  it("loads replies and count again for a new reply", async () => {
    const open = await openThread("root", ["a"]);
    refreshThread(client, "org", "channel", "root");
    expect(open.replies).toHaveBeenCalledTimes(1);
    expect(open.thread).toHaveBeenCalledTimes(1);
  });

  it("takes a deleted reply out at once and asks for the count", async () => {
    const open = await openThread("root", ["a", "b"]);
    removeReply(client, "org", "channel", "a");
    expect(client.getQueryData(["chat", "threadMessages", "org", "channel", "root"])).toEqual([
      { id: "b" },
    ]);
    expect(open.thread).toHaveBeenCalledTimes(1);
  });

  it("does not keep a reply that was deleted while the thread loaded", async () => {
    const replies = [{ id: "a" }, { id: "b" }];
    const queryKey = ["chat", "threadMessages", "org", "channel", "root"];
    const read = vi.fn(async () => {
      const answer = [...replies];
      await new Promise((resolve) => setTimeout(resolve, 20));
      return answer;
    });
    cleanups.push(new QueryObserver(client, { queryKey, queryFn: read }).subscribe(() => {}));
    await Promise.resolve();
    replies.pop();
    removeReply(client, "org", "channel", "b");
    await vi.waitFor(() => expect(client.getQueryData(queryKey)).toEqual([{ id: "a" }]));
    expect(read).toHaveBeenCalledTimes(2);
  });
});

describe("reactions in a thread", () => {
  const row = (id: string, reactions: SerializedMessage["reactions"] = []) =>
    ({ id, reactions }) as SerializedMessage;
  const change = (userId: string, added = true) => ({ messageId: "a", emoji: "+1", userId, added });
  const group = (...userIds: string[]) => ({
    emoji: "+1",
    count: userIds.length,
    currentUserReacted: userIds.includes("me"),
    userIds,
  });

  it("shows on a reply and on the root, and nowhere else", () => {
    const repliesKey = ["chat", "threadMessages", "org", "channel", "root"];
    const threadKey = ["chat", "thread", "org", "channel", "root"];
    client.setQueryData(repliesKey, [row("a"), row("b")]);
    client.setQueryData(threadKey, { rootMessage: row("root"), replyCount: 2 });
    applyThreadReaction(client, "org", "channel", change("eve"), "me");
    applyThreadReaction(client, "org", "channel", { ...change("eve"), messageId: "root" }, "me");
    applyThreadReaction(client, "org", "other channel", { ...change("bob") }, "me");
    expect(client.getQueryData(repliesKey)).toEqual([row("a", [group("eve")]), row("b")]);
    expect(client.getQueryData(threadKey)).toEqual({
      rootMessage: row("root", [group("eve")]),
      replyCount: 2,
    });
  });

  it("counts a person once and keeps the others", () => {
    const both = changeReactions([group("eve")], change("me"), "me");
    expect(both).toEqual([group("eve", "me")]);
    expect(changeReactions(both, change("me"), "me")).toBe(both);
    expect(changeReactions(both, change("eve"), "me")).toBe(both);
    expect(changeReactions(both, change("me", false), "me")).toEqual([group("eve")]);
  });

  it("drops an empty group and ignores a second removal", () => {
    expect(changeReactions([group("me")], change("me", false), "me")).toEqual([]);
    expect(changeReactions([], change("me", false), "me")).toEqual([]);
    const others = [group("eve")];
    expect(changeReactions(others, change("me", false), "me")).toBe(others);
  });

  it("removes a reactor the bounded preview does not name", () => {
    const many = [{ ...group("eve"), count: 40 }];
    expect(changeReactions(many, change("zoe", false), "me")).toEqual([{ ...many[0], count: 39 }]);
  });

  it("survives an answer without reactions, and gives way to one that has them", () => {
    const held = [row("a", [group("eve")])];
    expect(keepReactions([row("a"), row("b")], held)).toEqual([held[0], row("b")]);
    expect(keepReactions([row("a", [group("bob")])], held)).toEqual([row("a", [group("bob")])]);
  });
});
