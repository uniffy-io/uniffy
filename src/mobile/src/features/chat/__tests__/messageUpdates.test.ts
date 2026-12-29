import { describe, expect, it } from "vitest";
import { agentRunEnd } from "@features/chat/agentRunEnd";
import type { SerializedMessage } from "@features/chat/chatSerializer";
import { applyMessageUpdate } from "@features/chat/messageUpdates";

const held = {
  id: "question",
  content: "When is the launch?",
  senderName: "Ada Lovelace",
  senderAvatarUrl: "/avatar",
  editedAtSeconds: null,
  replyCount: 2,
  reactions: [{ emoji: "+1", count: 1, userIds: ["u"], currentUserReacted: false }],
  attachments: [{ id: "file" }],
  metadata: { invoked_skill_id: "skill" },
} as unknown as SerializedMessage;

/** What the event decodes to: everything it does not carry comes out empty. */
const event = (values: Partial<SerializedMessage>): SerializedMessage => ({
  ...held,
  senderName: "Unknown",
  senderAvatarUrl: null,
  replyCount: 0,
  reactions: [],
  attachments: [],
  metadata: {},
  ...values,
});

describe("applyMessageUpdate", () => {
  it("marks the question of an interrupted run and keeps who asked it", () => {
    const metadata = { invoked_skill_id: "skill", agent_run_interrupted: "true" };
    const [row] = applyMessageUpdate([held], event({ metadata }));

    expect(agentRunEnd(row)).toBe("interrupted");
    expect(row).toEqual({ ...held, metadata });
  });

  it("applies an edit without dropping the metadata it leaves out", () => {
    const update = event({ content: "When do we launch?", editedAtSeconds: 5 });
    const [row] = applyMessageUpdate([held], update);

    expect(row).toEqual({ ...held, content: "When do we launch?", editedAtSeconds: 5 });
  });

  it("clears the streaming flag when a reply settles", () => {
    const streaming = { ...held, metadata: { streaming: "true" } };
    const [row] = applyMessageUpdate([streaming], event({ metadata: { kind: "final" } }));
    expect(row.metadata).toEqual({ kind: "final" });
  });

  it("leaves a list alone that does not hold the message", () => {
    const rows = [held];
    expect(applyMessageUpdate(rows, event({ id: "another" }))).toBe(rows);
  });
});

describe("agentRunEnd", () => {
  const end = (metadata: Record<string, string>) => agentRunEnd({ ...held, metadata });

  it("tells a stop from an interruption and marks nothing else", () => {
    expect(end({ agent_run_stopped: "true" })).toBe("stopped");
    expect(end({ agent_run_interrupted: "true" })).toBe("interrupted");
    expect(end({})).toBeNull();
  });
});
