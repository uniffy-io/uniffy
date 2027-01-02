import React, { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { CheckCircle } from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { Avatar } from "@shared/components/Avatar";
import { useLeaveSheet } from "@shared/components/BottomSheet";
import { IconButton } from "@shared/components/IconButton";
import { MarkdownRenderer } from "@shared/components/MarkdownRenderer";
import { useFills } from "@shared/components/surfaceLevel";
import { Touch } from "@shared/components/Touch";
import { useTheme } from "@shared/hooks/useTheme";
import type {
  CommentPlace,
  SerializedComment,
  SerializedReaction,
} from "@shared/comments/commentSerializer";
import { HEADER_ICONS } from "@shared/components/headerIcons";
import { useQuote } from "@shared/mentions/mentionStore";
import { QUICK_REACTIONS } from "@shared/lib/quickReactions";
import { perPlatform } from "@theme/platform";
import { GUTTER, SPACE, TOUCH } from "@theme/tokens";
import { CHROME_MAX_FONT_SCALE, TYPE } from "@theme/typography";

const AVATAR = 32;
const REPLY_AVATAR = 28;
const CHIP_HEIGHT = 32;
const CHIP_SLOP = (perPlatform(TOUCH) - CHIP_HEIGHT) / 2;
// A text line of the head and the button at its end are centered on each other.
const MORE_OVERHANG = -(perPlatform(TOUCH) - TYPE.headline.lineHeight) / 2;

const PLACE_WORDS = { media: "On a picture or a video", block: "On a part of the page" };

type CommentActions = {
  onReply: (comment: SerializedComment) => void;
  onReact: (comment: SerializedComment, emoji: string) => void;
  onMore: (comment: SerializedComment, isReply: boolean) => void;
  /** Shows the words of a comment in the text. */
  onShow: (comment: SerializedComment) => void;
};

type CommentRowProps = CommentActions & {
  comment: SerializedComment;
  currentUserId: string;
  isReply?: boolean;
  /** Its words as they stand in the text now, mentions included. */
  quote?: string;
  /** The words of this comment have a mark in the text. */
  isPlaced?: boolean;
  /** The reader came for this one. */
  isTarget?: boolean;
};

/** One comment with its replies under it. */
export function CommentRow({
  comment,
  currentUserId,
  isReply = false,
  quote,
  isPlaced = false,
  isTarget = false,
  ...actions
}: CommentRowProps) {
  const { onReply, onReact, onMore } = actions;
  const T = useTheme();
  const [choosing, setChoosing] = useState(false);
  // Someone else's reply can only be answered with a reaction.
  const hasMore = !isReply || comment.authorId === currentUserId;

  return (
    <View
      style={isReply ? styles.reply : [styles.thread, isTarget && { backgroundColor: T.comment }]}
    >
      <View style={styles.row}>
        <Avatar
          name={comment.authorName}
          avatarUrl={comment.authorAvatarUrl ?? undefined}
          size={isReply ? REPLY_AVATAR : AVATAR}
        />
        <View style={styles.content}>
          <View style={styles.head}>
            <AppText variant="headline" numberOfLines={1} style={styles.author}>
              {comment.authorName}
            </AppText>
            <AppText variant="footnote" tone="secondary" numberOfLines={1} style={styles.time}>
              {comment.timeLabel}
              {comment.isEdited ? ", edited" : ""}
            </AppText>
            {hasMore ? (
              <IconButton
                icon={HEADER_ICONS.more.Icon}
                label={`More options for the comment by ${comment.authorName}`}
                tone="secondary"
                onPress={() => onMore(comment, isReply)}
                style={styles.more}
              />
            ) : null}
          </View>

          {comment.isResolved && !isReply ? (
            <View style={styles.resolved}>
              <CheckCircle size={16} color={T.green} weight="fill" />
              <AppText variant="footnote" tone="success" weight="semibold" style={styles.shrink}>
                {comment.resolvedByName ? `Resolved by ${comment.resolvedByName}` : "Resolved"}
              </AppText>
            </View>
          ) : null}

          {comment.place ? (
            <PlaceLine
              place={comment.place}
              quote={quote}
              onPress={isPlaced ? () => actions.onShow(comment) : undefined}
            />
          ) : null}

          <View style={styles.body}>
            <MarkdownRenderer content={comment.body} density="message" place="comments" />
          </View>

          {comment.reactions.length > 0 ? (
            <View style={styles.reactions}>
              {comment.reactions.map((reaction) => (
                <ReactionChip
                  key={reaction.emoji}
                  reaction={reaction}
                  onPress={() => onReact(comment, reaction.emoji)}
                />
              ))}
            </View>
          ) : null}

          {choosing ? (
            <EmojiChoice
              onPick={(emoji) => {
                onReact(comment, emoji);
                setChoosing(false);
              }}
            />
          ) : null}

          <View style={styles.actions}>
            {isReply ? null : <TextAction label="Reply" onPress={() => onReply(comment)} />}
            <TextAction
              label={choosing ? "Cancel" : "React"}
              onPress={() => setChoosing((open) => !open)}
            />
          </View>
        </View>
      </View>

      {comment.replies.map((reply) => (
        <CommentRow
          key={reply.id}
          comment={reply}
          currentUserId={currentUserId}
          isReply
          {...actions}
        />
      ))}
    </View>
  );
}

/** The words a comment is about, or where else it stands. */
function PlaceLine({
  place,
  quote,
  onPress,
}: {
  place: CommentPlace;
  quote?: string;
  onPress?: () => void;
}) {
  const T = useTheme();
  const leaveSheet = useLeaveSheet();
  const words = useQuote(quote ?? (place.kind === "words" ? place.anchor.text : ""));
  if (place.kind !== "words") {
    return (
      <AppText variant="footnote" tone="secondary">
        {PLACE_WORDS[place.kind]}
      </AppText>
    );
  }
  const line = (
    <AppText variant="footnote" tone="secondary" numberOfLines={2}>
      {words}
    </AppText>
  );
  const style = [styles.quote, { borderLeftColor: onPress ? T.yellow : T.outline }];
  if (!onPress) return <View style={style}>{line}</View>;
  return (
    <Touch
      onPress={() => leaveSheet(onPress)}
      hitSlop={{ top: SPACE.xs, bottom: SPACE.xs }}
      accessibilityRole="link"
      accessibilityLabel={`Show in the text: ${words}`}
      style={style}
    >
      {line}
    </Touch>
  );
}

function ReactionChip({
  reaction,
  onPress,
}: {
  reaction: SerializedReaction;
  onPress: () => void;
}) {
  const T = useTheme();
  const fills = useFills();
  const own = reaction.currentUserReacted;
  return (
    <Touch
      onPress={onPress}
      hitSlop={{ top: CHIP_SLOP, bottom: CHIP_SLOP }}
      accessibilityRole="button"
      accessibilityLabel={`${reaction.emoji}, ${reaction.count}`}
      accessibilityState={{ selected: own }}
      style={[styles.reaction, { backgroundColor: own ? T.accentSoft : fills.control }]}
    >
      <Text style={styles.reactionEmoji} maxFontSizeMultiplier={CHROME_MAX_FONT_SCALE}>
        {reaction.emoji}
      </Text>
      <AppText
        variant="footnote"
        tone={own ? "accent" : "secondary"}
        weight="semibold"
        maxFontSizeMultiplier={CHROME_MAX_FONT_SCALE}
      >
        {reaction.count}
      </AppText>
    </Touch>
  );
}

function EmojiChoice({ onPick }: { onPick: (emoji: string) => void }) {
  const fills = useFills();
  return (
    <View style={[styles.choice, { backgroundColor: fills.control }]}>
      {QUICK_REACTIONS.map((emoji) => (
        <Touch
          key={emoji}
          onPress={() => onPick(emoji)}
          accessibilityRole="button"
          accessibilityLabel={`React with ${emoji}`}
          style={styles.choiceCell}
        >
          <Text style={styles.choiceEmoji} allowFontScaling={false}>
            {emoji}
          </Text>
        </Touch>
      ))}
    </View>
  );
}

function TextAction({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Touch
      onPress={onPress}
      hitSlop={{ top: CHIP_SLOP, bottom: CHIP_SLOP, left: SPACE.sm, right: SPACE.sm }}
      accessibilityRole="button"
      style={styles.action}
    >
      <AppText variant="footnote" tone="secondary" weight="semibold">
        {label}
      </AppText>
    </Touch>
  );
}

const styles = StyleSheet.create({
  thread: { paddingHorizontal: GUTTER, paddingVertical: SPACE.sm },
  reply: { marginLeft: AVATAR + SPACE.md, marginTop: SPACE.sm },
  row: { flexDirection: "row", gap: SPACE.md },
  content: { flex: 1, minWidth: 0 },
  head: { flexDirection: "row", alignItems: "center", gap: SPACE.sm },
  author: { flexShrink: 1 },
  time: { flexGrow: 1 },
  more: { marginRight: -SPACE.md, marginVertical: MORE_OVERHANG },
  shrink: { flexShrink: 1 },
  quote: {
    borderLeftWidth: 3,
    paddingLeft: SPACE.sm,
    paddingVertical: SPACE.xs,
    marginVertical: SPACE.xxs,
  },
  resolved: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.xs,
    marginVertical: SPACE.xxs,
  },
  body: { marginTop: SPACE.xxs },
  reactions: { flexDirection: "row", flexWrap: "wrap", gap: SPACE.sm, marginTop: SPACE.sm },
  reaction: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minHeight: CHIP_HEIGHT,
    paddingHorizontal: 10,
    borderRadius: CHIP_HEIGHT / 2,
  },
  reactionEmoji: { fontSize: 16 },
  choice: {
    flexDirection: "row",
    alignSelf: "flex-start",
    maxWidth: "100%",
    marginTop: SPACE.sm,
    paddingHorizontal: SPACE.xs,
    borderRadius: perPlatform(TOUCH) / 2,
  },
  choiceCell: {
    flexShrink: 1,
    width: perPlatform(TOUCH),
    height: perPlatform(TOUCH),
    alignItems: "center",
    justifyContent: "center",
  },
  choiceEmoji: { fontSize: 24 },
  actions: { flexDirection: "row", alignItems: "center", gap: SPACE.lg },
  action: { minHeight: CHIP_HEIGHT, justifyContent: "center" },
});
