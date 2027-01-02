import React from "react";
import { StyleSheet, View } from "react-native";
import { Hash, Lock, PencilSimple, Phone, UsersThree } from "phosphor-react-native";
import type { Icon as PhosphorIcon } from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { Avatar } from "@shared/components/Avatar";
import { IconButton } from "@shared/components/IconButton";
import { ListRow } from "@shared/components/ListRow";
import { Touch } from "@shared/components/Touch";
import { useTheme } from "@shared/hooks/useTheme";
import { inkOn } from "@theme/contrast";
import { SPACE } from "@theme/tokens";
import { CHROME_MAX_FONT_SCALE } from "@theme/typography";
import { useActiveCall } from "@features/calls/useCallsState";
import type { SerializedChannel } from "@features/chat/chatSerializer";

/** Width of whatever starts a row, so all names of the list stand in one column. */
export const CHANNEL_GLYPH = 32;

type ChannelPeer = { name: string; avatarName?: string; avatarUrl?: string };

export function channelIcon(channel: Pick<SerializedChannel, "channelType">): PhosphorIcon {
  if (channel.channelType === "GROUP_DM") return UsersThree;
  return channel.channelType === "PRIVATE" ? Lock : Hash;
}

type ChannelRowProps = {
  channel: SerializedChannel;
  /** A name other than the one of the channel, for a group without the reader in it. */
  title?: string;
  /** The person of a direct message. */
  peer?: ChannelPeer | null;
  presence?: string | null;
  agentEmoji?: string | null;
  /** Second line, in lists that say why the conversation is there. */
  subtitle?: string;
  meta?: string;
  /** Button at the end of the row, for example to restore an archived channel. */
  action?: { icon: PhosphorIcon; label: string; disabled?: boolean; onPress: () => void };
  onPress: () => void;
  onLongPress?: () => void;
  onJoinCall?: (channel: SerializedChannel) => void;
};

/** A conversation in a list: a channel, a direct message or a chat with an agent. */
export function ChannelRow({
  channel,
  title,
  peer,
  presence,
  agentEmoji,
  subtitle,
  meta,
  action,
  onPress,
  onLongPress,
  onJoinCall,
}: ChannelRowProps) {
  const T = useTheme();
  const liveCall = useActiveCall(channel.id);
  const size = subtitle ? 40 : CHANNEL_GLYPH;
  const unread = channel.unreadCount > 0;
  const name = title ?? peer?.name ?? channel.displayName;
  const people = liveCall?.participants.length ?? 0;
  const joinLabel = `Join the live call in ${name}, ${people} ${
    people === 1 ? "person" : "people"
  }`;
  const join = liveCall && onJoinCall ? () => onJoinCall(channel) : undefined;
  return (
    <ListRow
      leading={
        <ChannelMark
          channel={channel}
          peer={peer}
          presence={presence}
          agentEmoji={agentEmoji}
          size={size}
          strong={unread}
        />
      }
      title={name}
      subtitle={subtitle}
      meta={meta}
      unread={unread}
      badge={channel.unreadCount}
      badgeTone={channel.mentionCount > 0 ? "alert" : "accent"}
      separator={!!subtitle}
      density={subtitle ? "two" : "compact"}
      onPress={onPress}
      onLongPress={onLongPress}
      titleAccessory={
        channel.hasDraft ? (
          <View accessible accessibilityLabel="Draft">
            <PencilSimple size={16} color={T.textDim} />
          </View>
        ) : undefined
      }
      trailing={
        liveCall ? (
          <Touch
            style={[styles.call, { backgroundColor: T.success }]}
            onPress={join}
            disabled={!join}
            hitSlop={10}
            accessibilityLabel={joinLabel}
          >
            <Phone size={14} color={inkOn(T.success)} weight="fill" />
            <AppText
              variant="caption"
              weight="semibold"
              maxFontSizeMultiplier={CHROME_MAX_FONT_SCALE}
              style={{ color: inkOn(T.success) }}
            >
              {people}
            </AppText>
          </Touch>
        ) : action ? (
          <IconButton
            icon={action.icon}
            iconSize={20}
            tone="secondary"
            label={action.label}
            disabled={action.disabled}
            onPress={action.onPress}
            style={styles.action}
          />
        ) : undefined
      }
      spokenActions={
        join
          ? [{ label: joinLabel, onPress: join }]
          : action && !action.disabled
            ? [{ label: action.label, onPress: action.onPress }]
            : undefined
      }
    />
  );
}

function ChannelMark({
  channel,
  peer,
  presence,
  agentEmoji,
  size,
  strong,
}: Pick<ChannelRowProps, "channel" | "peer" | "presence" | "agentEmoji"> & {
  size: number;
  strong: boolean;
}) {
  const T = useTheme();
  if (channel.isAgentDm) {
    return (
      <Avatar name={channel.displayName} size={size} isAgent emoji={agentEmoji ?? undefined} />
    );
  }
  // Until the directory knows the person, the conversation still is one with a person.
  if (peer || channel.channelType === "DIRECT") {
    return (
      <Avatar
        name={peer?.avatarName ?? peer?.name ?? channel.displayName}
        avatarUrl={peer?.avatarUrl}
        size={size}
        presence={presence}
      />
    );
  }
  return (
    <View style={[styles.glyph, { width: size, height: size }]}>
      {React.createElement(channelIcon(channel), {
        size: size > CHANNEL_GLYPH ? 24 : 20,
        color: strong ? T.text : T.textDim,
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  glyph: { alignItems: "center", justifyContent: "center" },
  action: { marginRight: -SPACE.md },
  call: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.xs,
    height: 26,
    paddingHorizontal: 10,
    borderRadius: 13,
  },
});
