import { create } from "@bufbuild/protobuf";
import { Code, ConnectError } from "@connectrpc/connect";
import { notifyManager, QueryClient, QueryObserver } from "@tanstack/react-query";
import {
  ChatEventType,
  StreamUserChatEventsResponseSchema,
  UserChatEventType,
} from "@uniffy/proto/chat/v1/chat_stream_pb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createChatRecovery } from "@features/chat/chatRecovery";
import type { SerializedMessage } from "@features/chat/chatSerializer";
import { changeMessages, hasHistory } from "@features/chat/messageList";

vi.mock("@features/chat/chatApi", () => ({ chatApi: {} }));
vi.mock("@features/chat/messageAttachments", () => ({ attachAttachments: vi.fn() }));
vi.mock("@features/calls/callsApi", () => ({
  callsApi: { listActiveCalls: vi.fn(async () => ({ calls: [] })) },
}));
vi.mock("@features/calls/useCallsState", () => ({
  activeCallsKey: (orgId: string) => ["calls", "active", orgId],
  syncActiveCalls: vi.fn(),
}));

const ORG = "org";
const CHANNEL = "channel";
const LAG_MS = 300;

/** A server whose answer shows when it was asked, and a screen that reads from it. */
function open(key: unknown[], answer: () => unknown = () => "fresh") {
  const states: string[] = [];
  const read = vi.fn(async () => {
    // The server reads its database at once, and the network takes the rest.
    const [outcome] = await Promise.allSettled([
      Promise.resolve().then(answer),
      new Promise((resolve) => setTimeout(resolve, LAG_MS)),
    ]);
    if (outcome.status === "rejected") throw outcome.reason;
    return outcome.value;
  });
  const observer = new QueryObserver(client, { queryKey: key, queryFn: read });
  const note = () => {
    const { status, isLoading, data } = observer.getCurrentResult();
    const state = status === "pending" && isLoading ? "loading" : `${status} ${String(data)}`;
    if (states.at(-1) !== state) states.push(state);
  };
  // As React does: a render sees the state at the end of a batch.
  const close = observer.subscribe(notifyManager.batchCalls(note));
  note();
  return { read, states, close, now: () => observer.getCurrentResult() };
}

function channelEvent(eventType: ChatEventType) {
  return create(StreamUserChatEventsResponseSchema, {
    eventType: UserChatEventType.CHANNEL_EVENT,
    payload: { case: "channelEvent", value: { channelId: CHANNEL, eventType } },
  });
}

const draftEvent = create(StreamUserChatEventsResponseSchema, {
  eventType: UserChatEventType.DRAFT_CHANGED,
  payload: { case: "draftChanged", value: { channelId: CHANNEL } },
});

let client: QueryClient;
let stream: AbortController;
let recovery: ReturnType<typeof createChatRecovery>;

beforeEach(() => {
  vi.useFakeTimers();
  client = new QueryClient({ defaultOptions: { queries: { retry: 1 } } });
  stream = new AbortController();
  recovery = createChatRecovery(ORG, client, stream.signal);
});

afterEach(() => {
  recovery.stop();
  client.clear();
  vi.useRealTimers();
});

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe("a screen that is still loading when the stream connects", () => {
  const keys = [
    ["chat", "channels", ORG],
    ["chat", "messages", ORG, CHANNEL],
    ["chat", "thread", ORG, CHANNEL, "root"],
    ["chat", "threadMessages", ORG, CHANNEL, "root"],
    ["chat", "browse", ORG],
  ];

  it("loads until the answer to a question asked after the stream is there", async () => {
    let state = "before the stream";
    const screens = keys.map((key) => open(key, () => state));
    await pass(LAG_MS / 2);
    state = "after the stream";
    recovery.recover();
    await pass(LAG_MS * 4);
    for (const { states, read } of screens) {
      expect(states).toEqual(["loading", "success after the stream"]);
      expect(read).toHaveBeenCalledTimes(2);
    }
  });

  it("shows the error of a server that refuses, and keeps it while the queue asks again", async () => {
    let down = true;
    const screen = open(keys[0], () => {
      if (down) throw new ConnectError("Down", Code.Unavailable);
      return "channels";
    });
    recovery.recover();
    await pass(20_000);
    expect(screen.states).toEqual(["loading", "error undefined"]);
    down = false;
    await pass(40_000);
    expect(screen.states).toEqual(["loading", "error undefined", "success channels"]);
  });

  it("goes on by itself when the stream ends right away", async () => {
    const screens = keys.map((key) => open(key));
    recovery.recover();
    recovery.stop();
    stream.abort();
    await pass(LAG_MS * 2);
    for (const { states } of screens) expect(states).toEqual(["loading", "success fresh"]);
  });

  it("starts over when the stream opens a second time", async () => {
    let state = 1;
    const screen = open(keys[0], () => state);
    recovery.recover();
    await pass(LAG_MS / 2);
    state = 2;
    recovery.recover();
    await pass(LAG_MS * 2);
    expect(screen.states).toEqual(["loading", "success 2"]);
  });

  it("reads once more when a live event crossed the first answer", async () => {
    let state = "old";
    const screen = open(keys[0], () => state);
    recovery.recover();
    await pass(LAG_MS / 2);
    state = "new";
    recovery.changed(channelEvent(ChatEventType.MESSAGE_CREATED));
    await pass(3_000);
    expect(screen.states).toEqual(["loading", "success old", "success new"]);
  });

  it("does not put a first answer over the draft an event wrote", async () => {
    const screen = open(["chat", "drafts", ORG], () => "stale");
    recovery.recover();
    await pass(LAG_MS / 2);
    recovery.changed(draftEvent);
    client.setQueryData(["chat", "drafts", ORG], "live");
    await pass(LAG_MS);
    expect(screen.states).toEqual(["loading", "success live"]);
  });

  it("reads once more when a sent reply was written below the first answer", async () => {
    let state = "replies";
    const screen = open(keys[3], () => state);
    recovery.recover();
    await pass(LAG_MS / 2);
    state = "replies and mine";
    client.setQueryData(keys[3], "mine");
    await pass(3_000);
    expect(screen.states.at(-1)).toBe("success replies and mine");
  });

  it("still counts as unanswered with an own message in the list", async () => {
    const held = { metadata: { optimistic: "1" } } as unknown as SerializedMessage;
    const screen = open(keys[3], () => "history");
    changeMessages(client, keys[3], () => [held]);
    expect(hasHistory(client, keys[3])).toBe(false);
    recovery.recover();
    expect(screen.now().dataUpdatedAt).toBe(0);
    await pass(3_000);
    expect(hasHistory(client, keys[3])).toBe(true);
    expect(screen.states.at(-1)).toBe("success history");
  });

  it("asks nothing for a screen that is gone", async () => {
    const screen = open(keys[1]);
    recovery.recover();
    screen.close();
    await pass(10_000);
    expect(screen.read).toHaveBeenCalledTimes(2);
  });

  it("ends as refused when the reader may not see the channel", async () => {
    const screen = open(keys[1], () => {
      throw new ConnectError("No", Code.PermissionDenied);
    });
    const other = open(keys[2]);
    recovery.recover();
    await pass(10_000);
    expect(screen.now().isError).toBe(true);
    expect(other.now().isError).toBe(true);
  });
});

describe("a screen that shows something when the stream connects again", () => {
  const key = ["chat", "channels", ORG];

  it("keeps it without an error while a running read is replaced", async () => {
    let state = "first";
    const screen = open(key, () => state);
    await pass(LAG_MS);
    state = "stale";
    void client.invalidateQueries({ queryKey: key });
    await pass(LAG_MS / 2);
    state = "second";
    recovery.recover();
    await pass(LAG_MS * 2);
    expect(screen.states).toEqual(["loading", "success first", "success second"]);
    expect(screen.now().isFetching).toBe(false);
  });

  it("keeps what an event wrote while a read was running", async () => {
    const screen = open(key, () => "server");
    await pass(LAG_MS);
    recovery.recover();
    await pass(LAG_MS / 2);
    client.setQueryData(key, "live");
    void client.invalidateQueries({ queryKey: key });
    recovery.changed(channelEvent(ChatEventType.MESSAGE_CREATED));
    await pass(LAG_MS / 2);
    expect(screen.states).toEqual(["loading", "success server", "success live"]);
  });
});
