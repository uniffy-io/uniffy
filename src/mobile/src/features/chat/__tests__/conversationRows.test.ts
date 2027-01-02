import { describe, expect, it } from "vitest";
import {
  buildConversationRows,
  buildThreadRows,
  rowIndexOf,
  withoutAbsorbedResults,
} from "@features/chat/conversationRows";
import type { SerializedMessage } from "@features/chat/chatSerializer";

const NOON = new Date(2026, 5, 10, 12, 0, 0).getTime() / 1000;
const DAY = 86_400;

function message(id: string, senderId: string, at: number, extra: Partial<SerializedMessage> = {}) {
  return {
    id,
    senderId,
    senderType: "USER",
    createdAtSeconds: at,
    metadata: {},
    ...extra,
  } as SerializedMessage;
}

const toolCall = (id: string, at: number) =>
  message(id, "agent", at, {
    senderType: "AGENT",
    metadata: { kind: "tool_call", tool_call_id: `call-${id}` },
  });

describe("buildConversationRows", () => {
  it("groups messages of one sender within five minutes", () => {
    const rows = buildConversationRows([
      message("c", "bob", NOON + 700),
      message("b", "bob", NOON + 100),
      message("a", "bob", NOON),
    ]);
    expect(rows.map((row) => row.startsGroup)).toEqual([true, false, true]);
    expect(rows.map((row) => row.endsGroup)).toEqual([true, true, false]);
  });

  it("opens a day and a group at midnight", () => {
    const midnight = new Date(2026, 5, 11, 0, 0, 0).getTime() / 1000;
    const [newer, older] = buildConversationRows([
      message("b", "bob", midnight + 30),
      message("a", "bob", midnight - 30),
    ]);
    expect(newer).toMatchObject({ startsDay: true, startsGroup: true });
    expect(older).toMatchObject({ startsDay: true, endsGroup: true });
  });

  it("opens no day at an unsent message that is older than the sent ones above it", () => {
    const [unsent] = buildConversationRows([
      message("unsent", "bob", NOON - DAY),
      message("a", "alice", NOON),
    ]);
    expect(unsent).toMatchObject({ startsDay: false, startsGroup: true });
  });

  it("folds a run of tool calls into its oldest message", () => {
    const rows = buildConversationRows([
      toolCall("3", NOON + 2),
      toolCall("2", NOON + 1),
      message("1", "bob", NOON),
    ]);
    expect(rows).toHaveLength(2);
    expect(rows[0].message.id).toBe("2");
    expect(rows[0].toolRun?.map((m) => m.id)).toEqual(["2", "3"]);
  });
});

describe("withoutAbsorbedResults", () => {
  it("keeps a result whose call is not loaded", () => {
    const result = (callId: string) =>
      message(`r-${callId}`, "agent", NOON, {
        senderType: "AGENT",
        metadata: { kind: "tool_result", tool_call_id: callId },
      });
    const kept = withoutAbsorbedResults([result("call-1"), result("call-9"), toolCall("1", NOON)]);
    expect(kept.map((m) => m.id)).toEqual(["r-call-9", "1"]);
  });
});

describe("buildThreadRows", () => {
  it("ends with the root and names a day only when it changes", () => {
    const root = message("root", "bob", NOON);
    const rows = buildThreadRows(root, [
      message("2", "bob", NOON + DAY),
      message("1", "bob", NOON + 60),
    ]);
    expect(rows.map((row) => row.message.id)).toEqual(["2", "1", "root"]);
    expect(rows.map((row) => row.startsDay)).toEqual([true, false, true]);
    expect(rows[1].startsGroup).toBe(true);
  });
});

describe("rowIndexOf", () => {
  it("finds a message, also in a folded run of tool calls", () => {
    const rows = buildConversationRows([
      message("m2", "ada", NOON + 30),
      toolCall("t2", NOON + 20),
      toolCall("t1", NOON + 10),
      message("m1", "ada", NOON),
    ]);
    expect(rowIndexOf(rows, "m1")).toBe(rows.length - 1);
    expect(rowIndexOf(rows, "t1")).toBe(rowIndexOf(rows, "t2"));
    expect(rowIndexOf(rows, "gone")).toBe(-1);
  });
});
