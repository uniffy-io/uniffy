import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Provider } from "react-redux";
import { configureStore } from "@reduxjs/toolkit";
import { describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "@/features/chat/types";
import { chatChannelsReducer } from "@/features/chat/store/chatChannelsSlice";
import { chatUiReducer } from "@/features/chat/store/chatUiSlice";
import { MessageItem } from "@/features/chat/components/channel/MessageItem";

vi.mock("@/components/subject", () => ({
  SubjectAvatarById: () => null,
  PersonHoverCard: () => null,
}));
vi.mock("@/features/chat/components/channel/HoverActionsToolbar", () => ({
  HoverActionsToolbar: () => null,
}));
vi.mock("@/features/chat/components/channel/MessageContent", () => ({
  MessageContent: ({ content }: { content: string }) => content,
}));
vi.mock("@/features/chat/components/channel/AgentMessageBody", () => ({
  AgentMessageBody: () => null,
  AgentToolActivityPane: () => null,
}));
vi.mock("@/features/chat/components/channel/ForwardedMessageCard", () => ({
  ForwardedMessageCard: () => null,
}));
vi.mock("@/features/chat/components/channel/MessageAttachments", () => ({
  MessageAttachments: () => null,
}));
vi.mock("@/features/chat/components/channel/MessageEditHistoryPopover", () => ({
  MessageEditHistoryPopover: () => null,
}));
vi.mock("@/features/chat/components/channel/ThreadFooter", () => ({ ThreadFooter: () => null }));
vi.mock("@/features/chat/components/compose/EmojiPicker", () => ({ EmojiPicker: () => null }));
vi.mock("@/features/chat/components/modals/ForwardMessageDialog", () => ({
  ForwardMessageDialog: () => null,
}));
vi.mock("@/features/chat/components/reactions/ReactionBar", () => ({ ReactionBar: () => null }));
vi.mock("@/features/presence/components/CustomStatusDisplay", () => ({
  CustomStatusDisplay: () => null,
}));
vi.mock("@/features/agents/components/AgentAvatar", () => ({ AgentAvatar: () => null }));
vi.mock("@/features/agents/components/skills/SkillResponseActions", () => ({
  SkillResponseActions: () => null,
  SkillResponseMenuItems: () => null,
}));

function question(metadata: Record<string, unknown>): ChatMessage {
  return {
    id: "question",
    channelId: "channel",
    senderId: "ada",
    senderType: "USER",
    senderName: "Ada",
    content: "When is the launch?",
    rootId: null,
    replyToId: null,
    isForwarded: false,
    editedAt: null,
    isDeleted: false,
    isPinned: false,
    metadata,
    createdAt: "2026-12-29T10:00:00Z",
    updatedAt: "2026-12-29T10:00:00Z",
  };
}

const props = (metadata: Record<string, unknown>) => ({
  message: question(metadata),
  isGrouped: false,
  isFirstInGroup: true,
});

function rendered(metadata: Record<string, unknown>): string {
  const store = configureStore({
    reducer: {
      chatChannels: chatChannelsReducer,
      chatUi: chatUiReducer,
      auth: () => ({ user: { id: "ada" }, currentOrganizationId: "org" }),
      agents: () => ({ agents: {} }),
    },
  });
  return renderToStaticMarkup(
    createElement(Provider, { store, children: createElement(MessageItem, props(metadata)) }),
  );
}

describe("the question an agent did not finish answering", () => {
  it("tells a reply the server cut off from one a person stopped", () => {
    const interrupted = rendered({ agent_run_interrupted: "true" });
    expect(interrupted).toContain("Response interrupted");
    expect(interrupted).not.toContain("Response stopped");

    const stopped = rendered({ agent_run_stopped: "true" });
    expect(stopped).toContain("Response stopped");
    expect(stopped).not.toContain("Response interrupted");
  });

  it("says nothing about a reply that ended by itself", () => {
    expect(rendered({})).not.toMatch(/Response (stopped|interrupted)/);
  });

  it("shows the mark on a message that is already on screen", () => {
    const { compare } = MessageItem as unknown as {
      compare: (before: object, after: object) => boolean;
    };
    expect(compare(props({}), props({}))).toBe(true);
    expect(compare(props({}), props({ agent_run_interrupted: "true" }))).toBe(false);
    expect(compare(props({}), props({ agent_run_stopped: "true" }))).toBe(false);
  });
});
