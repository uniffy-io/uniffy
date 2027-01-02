import React, { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { EnvelopeSimple, PushPinSlash, Smiley } from "phosphor-react-native";
import { ActionSheet, type ActionItem } from "@shared/components/ActionSheet";
import { HEADER_ICONS } from "@shared/components/headerIcons";
import { IconButton } from "@shared/components/IconButton";
import { useFills } from "@shared/components/surfaceLevel";
import { Touch } from "@shared/components/Touch";
import { useTheme } from "@shared/hooks/useTheme";
import { QUICK_REACTIONS } from "@shared/lib/quickReactions";
import { GUTTER, SPACE } from "@theme/tokens";
import type { SerializedMessage } from "@features/chat/chatSerializer";

const EMOJI_BUTTON = 44;

type MessageAction = (message: SerializedMessage) => void;

type MessageActionSheetProps = {
  message: SerializedMessage | null;
  onClose: () => void;
  onReact: (message: SerializedMessage, emoji: string) => void;
  onMoreEmojis: MessageAction;
  /** An action the screen does not hand in is not offered. */
  onReply?: MessageAction;
  onThread?: MessageAction;
  onPin?: MessageAction;
  onEdit?: MessageAction;
  onCopy: MessageAction;
  onMarkUnread?: MessageAction;
  onDelete?: MessageAction;
};

/** What one message can do, opened by a long press. */
export function MessageActionSheet({ message, ...props }: MessageActionSheetProps) {
  // The sheet slides out after the message is gone from the screen's state.
  const [shown, setShown] = useState(message);
  if (message && message !== shown) setShown(message);
  if (!shown) return null;
  return <MessageActions {...props} message={shown} visible={!!message} />;
}

function MessageActions({
  message,
  visible,
  onClose,
  onReact,
  onMoreEmojis,
  onReply,
  onThread,
  onPin,
  onEdit,
  onCopy,
  onMarkUnread,
  onDelete,
}: Omit<MessageActionSheetProps, "message"> & { message: SerializedMessage; visible: boolean }) {
  const action = (
    run: MessageAction | undefined,
    item: Omit<ActionItem, "onPress">,
  ): ActionItem[] => (run ? [{ ...item, onPress: () => run(message) }] : []);

  const actions: ActionItem[] = [
    ...action(onReply, { icon: HEADER_ICONS.reply, label: "Reply" }),
    ...action(onThread, {
      icon: HEADER_ICONS.comments,
      label: message.replyCount ? "Open thread" : "Reply in thread",
    }),
    ...action(onCopy, { icon: HEADER_ICONS.copy, label: "Copy text" }),
    ...action(onEdit, { icon: HEADER_ICONS.edit, label: "Edit" }),
    ...action(
      onPin,
      message.isPinned
        ? { icon: PushPinSlash, label: "Unpin" }
        : { icon: HEADER_ICONS.pin, label: "Pin" },
    ),
    ...action(onMarkUnread, { icon: EnvelopeSimple, label: "Mark as unread" }),
    ...action(onDelete, { icon: HEADER_ICONS.trash, label: "Delete", isDanger: true }),
  ];

  return (
    <ActionSheet
      visible={visible}
      onClose={onClose}
      title=""
      header={
        <ReactionBar
          message={message}
          onReact={(emoji) => {
            onReact(message, emoji);
            onClose();
          }}
          onMore={() => {
            onClose();
            onMoreEmojis(message);
          }}
        />
      }
      actions={actions}
    />
  );
}

function ReactionBar({
  message,
  onReact,
  onMore,
}: {
  message: SerializedMessage;
  onReact: (emoji: string) => void;
  onMore: () => void;
}) {
  const T = useTheme();
  const { control } = useFills();
  return (
    <View style={styles.emojis}>
      {QUICK_REACTIONS.map((emoji) => {
        const own = message.reactions.some((r) => r.emoji === emoji && r.currentUserReacted);
        return (
          <Touch
            key={emoji}
            style={[styles.emojiButton, { backgroundColor: own ? T.accentSoft : control }]}
            onPress={() => onReact(emoji)}
            accessibilityLabel={`React with ${emoji}`}
            accessibilityState={{ selected: own }}
          >
            <Text style={styles.emoji} allowFontScaling={false}>
              {emoji}
            </Text>
          </Touch>
        );
      })}
      <IconButton
        icon={Smiley}
        label="More reactions"
        kind="soft"
        size={EMOJI_BUTTON}
        iconSize={24}
        onPress={onMore}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  emojis: {
    flexDirection: "row",
    justifyContent: "space-between",
    paddingHorizontal: GUTTER,
    paddingTop: SPACE.xs,
    paddingBottom: SPACE.md,
  },
  emojiButton: {
    width: EMOJI_BUTTON,
    height: EMOJI_BUTTON,
    borderRadius: EMOJI_BUTTON / 2,
    alignItems: "center",
    justifyContent: "center",
  },
  emoji: { fontSize: 24, lineHeight: 30 },
});
