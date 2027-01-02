import { describe, expect, it } from "vitest";
import { localSend, mergeSendRows } from "@features/chat/sendState";

const pending = localSend(
  { channelId: "channel", content: "hello", clientMessageId: "id" },
  "user",
  false,
);
const confirmed = { ...pending, id: "server-id", metadata: {} };
describe("mobile retry reconciliation", () => {
  it("collapses lost acknowledgement retries into the stream-confirmed row", () => {
    expect(mergeSendRows([pending], [confirmed])).toEqual([confirmed]);
    expect(mergeSendRows([confirmed], [pending])).toEqual([confirmed]);
    expect(mergeSendRows([confirmed], [confirmed])).toEqual([confirmed]);
  });
  it("keeps failed sends across snapshot recovery and reconciles after retry", () => {
    const failed = localSend(
      { channelId: "channel", content: "hello", clientMessageId: "id" },
      "user",
      true,
    );
    expect(mergeSendRows([failed], [])).toEqual([failed]);
    expect(mergeSendRows([failed], [confirmed])).toEqual([confirmed]);
  });
  it("never matches another sender's client identifier", () => {
    const other = { ...confirmed, senderId: "other" };
    expect(mergeSendRows([pending], [other])).toHaveLength(2);
  });
  it("retains thread and attachment identity for failed UI rows", () => {
    const failed = localSend(
      {
        channelId: "channel",
        rootId: "root",
        replyToId: "reply",
        content: "file",
        attachmentFileIds: ["f1", "f2"],
        clientMessageId: "id",
      },
      "user",
      true,
    );
    expect(failed).toMatchObject({
      rootId: "root",
      replyToId: "reply",
      clientMessageId: "id",
      metadata: { failed: "1", attachmentIds: "f1,f2" },
    });
  });
});
describe("order of a conversation", () => {
  const sent = (id: string, at: number) => ({
    ...confirmed,
    id,
    clientMessageId: undefined,
    createdAtSeconds: at,
  });
  const unsent = (id: string, at: number) => ({
    ...localSend({ channelId: "channel", content: id, clientMessageId: id }, "user", true),
    createdAtSeconds: at,
  });
  const ids = (rows: { id: string }[]) => rows.map((row) => row.id.replace("optimistic-", ""));

  it("tells messages of one second apart, whatever order they come in", () => {
    const rows = [sent("one", 10.1), sent("two", 10.2), sent("three", 10.3)];
    expect(ids(mergeSendRows([], rows))).toEqual(["three", "two", "one"]);
    expect(ids(mergeSendRows([rows[2]], [rows[0], rows[1]]))).toEqual(["three", "two", "one"]);
  });
  it("orders messages of one moment by id, as the server does", () => {
    expect(ids(mergeSendRows([], [sent("a", 10), sent("b", 10)]))).toEqual(["b", "a"]);
  });
  it("keeps the order of sends while the first of them arrive", () => {
    const waiting = [unsent("three", 3), unsent("two", 2), unsent("one", 1)];
    const again = unsent("one", 50);
    expect(ids(mergeSendRows(waiting, [again]))).toEqual(["three", "two", "one"]);
    const arrived = { ...sent("first", 60), clientMessageId: "one" };
    expect(ids(mergeSendRows(waiting, [arrived]))).toEqual(["three", "two", "first"]);
  });
  it("puts unsent messages after all others, also with a slow clock on the phone", () => {
    expect(ids(mergeSendRows([sent("before", 100)], [unsent("mine", 40)]))).toEqual([
      "mine",
      "before",
    ]);
  });
});
