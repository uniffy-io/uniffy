import React from "react";
import { Hash, Lock, UsersThree } from "phosphor-react-native";
import { Avatar } from "@shared/components/Avatar";
import { IconTile } from "@shared/components/IconTile";
import type { SerializedChannel } from "@features/chat/chatSerializer";

const HEADER_AVATAR = 36;

/** Who or what the conversation is with, in the header. */
export function ConversationAvatar({
  channel,
  person,
  presence,
  agentEmoji,
}: {
  channel: SerializedChannel;
  person: { avatarName: string; avatarUrl?: string } | null;
  presence: string | null;
  agentEmoji?: string;
}) {
  if (channel.isAgentDm) {
    return <Avatar name={channel.displayName} size={HEADER_AVATAR} isAgent emoji={agentEmoji} />;
  }
  if (person) {
    return (
      <Avatar
        name={person.avatarName}
        avatarUrl={person.avatarUrl}
        size={HEADER_AVATAR}
        presence={presence}
      />
    );
  }
  const icon =
    channel.channelType === "PRIVATE" ? Lock : channel.channelType === "PUBLIC" ? Hash : UsersThree;
  return <IconTile icon={icon} size={HEADER_AVATAR} />;
}
