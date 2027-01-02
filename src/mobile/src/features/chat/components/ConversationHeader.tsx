import React from "react";
import { HEADER_ICONS } from "@shared/components/headerIcons";
import { ScreenHeader } from "@shared/components/ScreenHeader";
import type { HeaderAction, HeaderMenuItem } from "@shared/components/screenHeaderTypes";
import { useCall } from "@features/calls/CallContext";
import { useActiveCall } from "@features/calls/useCallsState";
import type { SerializedChannel } from "@features/chat/chatSerializer";
import { ConversationAvatar } from "@features/chat/components/ConversationAvatar";

type ConversationHeaderProps = {
  channel: SerializedChannel | null | undefined;
  title: string;
  subtitle?: string;
  person: { avatarName: string; avatarUrl?: string } | null;
  presence: string | null;
  agentEmoji?: string;
  onOpenDetails: () => void;
  onOpenPinned: () => void;
  onOpenContext: (agentId: string) => void;
  onPrejoin: () => void;
};

export function ConversationHeader({
  channel,
  title,
  subtitle,
  person,
  presence,
  agentEmoji,
  onOpenDetails,
  onOpenPinned,
  onOpenContext,
  onPrejoin,
}: ConversationHeaderProps) {
  const { session, setMinimized, available, callsDisabledMessage } = useCall();
  const activeCall = useActiveCall(channel?.id ?? "");
  if (!channel) return <ScreenHeader variant="detail" title={title} />;

  const inCallHere = session.channelId === channel.id && session.status !== "idle";
  const canCall = !channel.isAgentDm && !channel.isSelfDm && (available || !!callsDisabledMessage);
  const callAction: HeaderAction = {
    key: "call",
    label: callsDisabledMessage
      ? "Calls unavailable. View details"
      : inCallHere
        ? "Open call"
        : activeCall
          ? "Join live call"
          : "Start call",
    icon: callsDisabledMessage ? HEADER_ICONS.callsOff : HEADER_ICONS.call,
    tone: activeCall && !callsDisabledMessage ? "success" : "default",
    badge: callsDisabledMessage ? undefined : activeCall?.participants.length,
    onPress: () => {
      if (inCallHere) setMinimized(false);
      else onPrejoin();
    },
  };
  const { agentId } = channel;
  const menuItems: HeaderMenuItem[] = [
    { key: "details", label: "Details", icon: HEADER_ICONS.info, onPress: onOpenDetails },
    { key: "pinned", label: "Pinned messages", icon: HEADER_ICONS.pin, onPress: onOpenPinned },
    ...(channel.isAgentDm && agentId
      ? [
          {
            key: "context",
            label: "Context usage",
            icon: HEADER_ICONS.usage,
            onPress: () => onOpenContext(agentId),
          },
        ]
      : []),
  ];

  return (
    <ScreenHeader
      variant="identity"
      title={title}
      subtitle={subtitle}
      identity={{
        avatar: (
          <ConversationAvatar
            channel={channel}
            person={person}
            presence={channel.isSelfDm ? null : presence}
            agentEmoji={agentEmoji}
          />
        ),
        onPress: onOpenDetails,
        accessibilityLabel: subtitle?.trim()
          ? `${title}, ${subtitle}. Open details`
          : `${title}. Open details`,
      }}
      actions={canCall ? [callAction] : undefined}
      menu={[{ items: menuItems }]}
    />
  );
}
