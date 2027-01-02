import { describe, expect, it } from "vitest";
import { buildChatSections, mergeAgentChats } from "@features/chat/chatSections";
import type { SerializedChannel } from "@features/chat/chatSerializer";

function channel(id: string, extra: Partial<SerializedChannel> = {}): SerializedChannel {
  return {
    id,
    channelType: "PUBLIC",
    isAgentDm: false,
    isSelfDm: false,
    categoryId: null,
    agentFolderId: null,
    lastMessageAtSeconds: 0,
    ...extra,
  } as SerializedChannel;
}

const agentChat = (id: string, extra: Partial<SerializedChannel> = {}) =>
  channel(id, { channelType: "DIRECT", isAgentDm: true, ...extra });

const input = {
  channels: [] as SerializedChannel[],
  agentChats: [] as SerializedChannel[],
  categories: [{ id: "eng", name: "Engineering", position: 0 }],
  folders: [{ id: "f1", name: "Reports", position: 0 }],
  collapsed: { archived: true } as Record<string, boolean>,
};

describe("buildChatSections", () => {
  it("shows a channel of an unknown category on the top level", () => {
    const items = buildChatSections({
      ...input,
      channels: [channel("a", { categoryId: "eng" }), channel("b", { categoryId: "gone" })],
    });
    const keys = items.map((item) => item.key);
    expect(keys.indexOf("channel-b")).toBeLessThan(keys.indexOf("cat-eng"));
    expect(keys.indexOf("channel-a")).toBeGreaterThan(keys.indexOf("cat-eng"));
  });

  it("hides the rows of a folded section and of a folded folder", () => {
    const chats = [agentChat("c1", { agentFolderId: "f1" }), agentChat("c2")];
    const folded = buildChatSections({
      ...input,
      agentChats: chats,
      collapsed: { "folder-f1": true, dms: true, archived: true },
    });
    const keys = folded.map((item) => item.key);
    expect(keys).toContain("folder-f1");
    expect(keys).toContain("channel-c2");
    expect(keys).not.toContain("channel-c1");
    expect(keys).not.toContain("self");
  });

  it("keeps the own conversation first among the direct messages", () => {
    const items = buildChatSections({
      ...input,
      channels: [
        channel("dm", { channelType: "DIRECT" }),
        channel("me", { channelType: "DIRECT", isSelfDm: true }),
      ],
    });
    const at = items.findIndex((item) => item.key === "dms");
    expect(items.slice(at + 1, at + 3).map((item) => item.key)).toEqual(["self", "channel-dm"]);
  });
});

describe("a chat list without conversations", () => {
  const keysOf = (extra: Partial<typeof input>) =>
    buildChatSections({ ...input, ...extra }).map((item) => item.key);

  it("keeps its sections and offers the first step above the archive", () => {
    const keys = keysOf({});
    expect(keys).toEqual(expect.arrayContaining(["cat-eng", "folder-f1", "self", "archived"]));
    expect(keys.indexOf("start")).toBe(keys.indexOf("archived") - 1);
  });

  it("offers nothing once there is one", () => {
    expect(keysOf({ channels: [channel("a")] })).not.toContain("start");
    expect(keysOf({ agentChats: [agentChat("c")] })).not.toContain("start");
  });
});

describe("mergeAgentChats", () => {
  it("lists a chat of both sources once, newest first", () => {
    const merged = mergeAgentChats(
      [agentChat("a", { lastMessageAtSeconds: 1 }), channel("x")],
      [agentChat("a"), agentChat("b", { lastMessageAtSeconds: 5 })],
    );
    expect(merged.map((chat) => chat.id)).toEqual(["b", "a"]);
  });
});
