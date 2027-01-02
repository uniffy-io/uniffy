import { create } from "@bufbuild/protobuf";
import { QueryObserver } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppQueryClient } from "@core/api/appQueryClient";
import { UnreadCountPayloadSchema } from "@uniffy/proto/chat/v1/chat_stream_pb";
import { applyUnreadCount, receiveUnreadCount, type UnreadMap } from "@features/chat/unreadCounts";

describe("mobile unread events", () => {
  it("replaces absolute totals and preserves both cursor fields through deltas", () => {
    const initial = { channel: { unread: 2, mentions: 1, lastReadMessageId: "prior" } };
    const absolute = applyUnreadCount(
      initial,
      create(UnreadCountPayloadSchema, {
        channelId: "channel",
        absolute: true,
        unreadCount: 3,
        mentionCount: 2,
        lastReadMessageId: "",
        firstUnreadMessageId: "first",
      }),
    );
    const result = applyUnreadCount(
      absolute,
      create(UnreadCountPayloadSchema, {
        channelId: "channel",
        unreadCount: 1,
        mentionCount: 0,
      }),
    );
    expect(result.channel).toEqual({
      unread: 4,
      mentions: 2,
      lastReadMessageId: "",
      firstUnreadMessageId: "first",
    });
    expect(initial.channel.unread).toBe(2);
  });

  it("accepts absolute zero and explicit target clearing", () => {
    const result = applyUnreadCount(
      {
        channel: {
          unread: 3,
          mentions: 2,
          lastReadMessageId: "prior",
          firstUnreadMessageId: "first",
        },
      },
      create(UnreadCountPayloadSchema, {
        channelId: "channel",
        absolute: true,
        unreadCount: 0,
        mentionCount: 0,
        lastReadMessageId: "latest",
        firstUnreadMessageId: "",
      }),
    );
    expect(result.channel).toEqual({
      unread: 0,
      mentions: 0,
      lastReadMessageId: "latest",
      firstUnreadMessageId: "",
    });
  });

  it("starts a channel it does not know and leaves the others unchanged", () => {
    const result = applyUnreadCount(
      {},
      create(UnreadCountPayloadSchema, {
        channelId: "channel",
        unreadCount: 1,
      }),
    );
    const updated = applyUnreadCount(
      result,
      create(UnreadCountPayloadSchema, {
        channelId: "other",
        unreadCount: 2,
      }),
    );
    expect(updated.channel).toBe(result.channel);
    expect(updated.other).toEqual({ unread: 2, mentions: 0 });
  });
});

describe("unread events and reads that cross each other", () => {
  const KEY = ["chat", "unread", "org"];
  const LAG_MS = 300;
  // What the server knows, in the order the messages were sent.
  let sent: string[];
  let client: AppQueryClient;
  let close: () => void;
  const read = vi.fn(async (): Promise<UnreadMap> => {
    const answer = { channel: { unread: sent.length, mentions: 0, latestMessageId: sent.at(-1) } };
    await new Promise((resolve) => setTimeout(resolve, LAG_MS));
    return answer;
  });
  const arrives = (messageId: string) =>
    receiveUnreadCount(
      client,
      "org",
      create(UnreadCountPayloadSchema, { channelId: "channel", messageId, unreadCount: 1 }),
    );
  const shown = () => client.getQueryData<UnreadMap>(KEY)?.channel.unread;
  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

  beforeEach(() => {
    vi.useFakeTimers();
    read.mockClear();
    sent = ["m1", "m2"];
    client = new AppQueryClient();
    close = new QueryObserver(client, { queryKey: KEY, queryFn: read }).subscribe(() => {});
  });
  afterEach(() => {
    close();
    client.clear();
    vi.useRealTimers();
  });

  it("adds a message the counts do not know, without a read", async () => {
    await pass(LAG_MS);
    sent.push("m3");
    arrives("m3");
    expect(shown()).toBe(3);
    await pass(LAG_MS);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("counts a message once when its event comes after the read that saw it", async () => {
    sent.push("m3");
    void client.resetQueries({ queryKey: KEY });
    await pass(LAG_MS);
    expect(shown()).toBe(3);
    arrives("m3");
    expect(shown()).toBe(3);
    await pass(LAG_MS);
    expect(shown()).toBe(3);
  });

  it("shows no count of one message in place of the whole while the first read runs", async () => {
    await pass(LAG_MS / 2);
    sent.push("m3");
    arrives("m3");
    expect(shown()).toBeUndefined();
    await pass(LAG_MS / 2);
    expect(shown()).toBe(2);
    await pass(LAG_MS);
    expect(shown()).toBe(3);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("keeps an event that a running read did not see", async () => {
    await pass(LAG_MS);
    void client.invalidateQueries({ queryKey: KEY });
    await pass(LAG_MS / 2);
    sent.push("m3");
    arrives("m3");
    await pass(LAG_MS / 2);
    expect(shown()).toBe(3);
    await pass(LAG_MS);
    expect(shown()).toBe(3);
  });

  it("adds every event of a server that does not name the message", async () => {
    await pass(LAG_MS);
    arrives("");
    arrives("");
    expect(shown()).toBe(4);
  });
});
