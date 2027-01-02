import React from "react";
import { ChatCircle, NotePencil, Robot } from "phosphor-react-native";
import { EmptyState } from "@shared/components/EmptyState";
import type { SerializedChannel } from "@features/chat/chatSerializer";

export function ConversationEmpty({
  channel,
  title,
  agent,
}: {
  channel: SerializedChannel | undefined;
  title: string;
  agent?: { name: string; description: string };
}) {
  if (channel?.isAgentDm) {
    return (
      <EmptyState
        icon={Robot}
        title={agent?.name || title}
        text={agent?.description || "Ask anything. Replies arrive here as messages."}
      />
    );
  }
  if (channel?.isSelfDm) {
    return (
      <EmptyState
        icon={NotePencil}
        title="This is your own space"
        text="Keep links, files, drafts and reminders here. Nobody else can see them."
      />
    );
  }
  return (
    <EmptyState
      icon={ChatCircle}
      title="No messages yet"
      text="Say hello to start the conversation."
    />
  );
}
