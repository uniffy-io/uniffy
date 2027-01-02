import React, { useCallback, useMemo, useState } from "react";
import { Keyboard, Pressable, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import type { StyleProp, ViewStyle } from "react-native";
import { PushPin, WarningCircle } from "phosphor-react-native";
import { AppText } from "@shared/components/AppText";
import { Avatar } from "@shared/components/Avatar";
import { MarkdownRenderer } from "@shared/components/MarkdownRenderer";
import { StatusPill } from "@shared/components/StatusPill";
import { SurfaceLevelContext } from "@shared/components/surfaceLevel";
import { Touch } from "@shared/components/Touch";
import { useOffline } from "@shared/hooks/useOffline";
import { useTheme } from "@shared/hooks/useTheme";
import { spokenActionProps } from "@shared/lib/spokenActions";
import { useLiveText } from "@shared/mentions/mentionStore";
import { mentionsIn } from "@shared/mentions/mentionText";
import { useMentionActions } from "@shared/mentions/useMentionActions";
import { GUTTER, RADIUS, SPACE } from "@theme/tokens";
import { AgentMessageBody, isSpecialAgentKind } from "@features/agents/components/AgentMessageBody";
import { ThinkingPane } from "@features/agents/components/ThinkingPane";
import { persistedThinkingBlocks, type ThinkingBlockView } from "@features/agents/thinkingBlocks";
import { agentRunEnd } from "@features/chat/agentRunEnd";
import {
  formatClock,
  type SerializedMessage,
  type SerializedReaction,
} from "@features/chat/chatSerializer";
import type { ChatLayout } from "@features/chat/chatPrefs";
import { AgentRunEndMarker } from "@features/chat/components/AgentRunEndMarker";
import { MessageAttachments } from "@features/chat/components/MessageAttachments";
import { MessageQuote } from "@features/chat/components/MessageQuote";
import { MessageReactions } from "@features/chat/components/MessageReactions";
import { SystemMessage } from "@features/chat/components/SystemMessage";
import { ThreadReplyCaption } from "@features/chat/components/ThreadReplyCaption";
import {
  MESSAGE_AVATAR,
  MESSAGE_CHIP_HEIGHT,
  MESSAGE_CHIP_SLOP,
  MESSAGE_LINE_SLOP,
} from "@features/chat/messageMetrics";
import { messagePreview } from "@features/chat/messagePreview";
import type { AgentThinkingBlock } from "@features/chat/useChatStream";

const THREAD_AVATAR = 20;
const MAX_THREAD_AVATARS = 3;
// One line's worth at the caption's size; the row truncates anything longer.
const THREAD_ROOT_PREVIEW_MAX_CHARS = 90;
// Shared by the bubble's padding and by the width derived from measured text,
// so the two cannot drift apart and leave the last word clipped.
const BUBBLE_PAD_X = SPACE.md;
const BUBBLE_MAX_SHARE = 0.78;

// Three emoji of a family each, with all their joiners.
const JUMBO_MAX_CHARS = 40;
const EMOJI_RE = /\p{Emoji_Presentation}|\p{Emoji}\uFE0F/gu;

/** One to three emoji and nothing else, which is drawn large. */
function isEmojiOnly(text: string): boolean {
  if (text.length > JUMBO_MAX_CHARS) return false;
  const stripped = text.replace(/\s/g, "");
  if (!stripped) return false;
  const matches = stripped.match(EMOJI_RE);
  if (!matches) return false;
  return stripped.replace(EMOJI_RE, "").length === 0 && matches.length <= 3;
}

/** A person as far as a small avatar needs to know. */
export type ThreadPerson = { id: string; name: string; avatarUrl?: string };

type MessageRowProps = {
  message: SerializedMessage;
  toolRun?: SerializedMessage[];
  organizationId: string;
  startsGroup: boolean;
  /** Last message of a run by one sender, so the one that carries the time in bubbles. */
  endsGroup: boolean;
  isOwn: boolean;
  layout: ChatLayout;
  /** In a conversation of two everybody knows whose the bubbles on the left are. */
  namesSenders: boolean;
  hideReplyContext?: boolean;
  /** The thread is already open. */
  hideThread?: boolean;
  agentActive: boolean;
  thinking?: AgentThinkingBlock[];
  agentEmoji?: string | null;
  agentName?: string | null;
  /** Set for a sender who is around. Most are not, and a mark on each would be noise. */
  senderPresence?: string | null;
  toolResultFor: (toolCallId: string) => SerializedMessage | undefined;
  resolveUserName?: (userId: string) => string | undefined;
  resolvePerson?: (userId: string) => ThreadPerson | undefined;
  onLongPress: (message: SerializedMessage) => void;
  /** Present only when this viewer may read the message's edit history. */
  onPressEdited?: (message: SerializedMessage) => void;
  onPressFailed: (message: SerializedMessage) => void;
  onPressThread?: (message: SerializedMessage) => void;
  onPressThreadRoot?: (rootMessageId: string) => void;
  /** Content of the thread root this message's caption quotes, when it is loaded. */
  threadRootContent?: string;
  onPressReplyContext?: (message: SerializedMessage) => void;
  onToggleReaction: (message: SerializedMessage, emoji: string) => void;
  onShowReactors: (reaction: SerializedReaction) => void;
};

/**
 * Memoized because the screen re-renders on every poll, stream event and layout
 * change, and an unmemoized row re-parses its markdown each time - with a
 * screenful mounted that is what turned opening the keyboard into a stutter.
 * Every callback prop is stable and takes the message, so the memo actually
 * holds.
 */
export const MessageRow = React.memo(function MessageRow(props: MessageRowProps) {
  const { message, layout } = props;
  if (message.senderType === "SYSTEM") {
    return (
      <SystemMessage
        content={message.content}
        metadata={message.metadata}
        time={formatClock(message.createdAtSeconds)}
        centered={layout === "bubbles"}
      />
    );
  }
  return layout === "bubbles" ? <BubbleRow {...props} /> : <FlatRow {...props} />;
});

function isFailed(message: SerializedMessage) {
  return message.metadata?.failed === "1";
}

function PressableRow({
  message,
  onLongPress,
  onPressFailed,
  style,
  children,
}: Pick<MessageRowProps, "message" | "onLongPress" | "onPressFailed"> & {
  style: StyleProp<ViewStyle>;
  children: React.ReactNode;
}) {
  const failed = isFailed(message);
  const mentions = useMemo(() => mentionsIn(message.content), [message.content]);
  const mentionActions = useMentionActions(mentions);
  const pending = message.metadata?.optimistic === "1" && !failed;
  return (
    <Pressable
      onLongPress={pending || failed ? undefined : () => onLongPress(message)}
      // A row covers the full width, and keyboardShouldPersistTaps="handled"
      // treats a tap it catches as handled - so without this the keyboard only
      // closes on the gaps between messages, and a wall of agent replies leaves
      // no gap to hit.
      onPress={failed ? () => onPressFailed(message) : () => Keyboard.dismiss()}
      delayLongPress={250}
      {...spokenActionProps(mentionActions)}
      style={style}
    >
      {children}
    </Pressable>
  );
}

function SenderAvatar({ message, agentName, agentEmoji, senderPresence }: MessageRowProps) {
  const isAgent = message.senderType === "AGENT";
  return (
    <Avatar
      name={(isAgent && agentName) || message.senderName}
      avatarUrl={message.senderAvatarUrl ?? undefined}
      size={MESSAGE_AVATAR}
      isAgent={isAgent}
      emoji={isAgent ? (agentEmoji ?? undefined) : undefined}
      presence={senderPresence}
    />
  );
}

/** The local rows of a send carry its state in place of a time. */
function timeOf(message: SerializedMessage): string {
  return message.metadata?.optimistic === "1"
    ? message.timeLabel
    : formatClock(message.createdAtSeconds);
}

function FlatRow(props: MessageRowProps) {
  const { message, startsGroup, agentName, onLongPress, onPressFailed } = props;
  const isAgent = message.senderType === "AGENT";
  return (
    <PressableRow
      message={message}
      onLongPress={onLongPress}
      onPressFailed={onPressFailed}
      style={[styles.row, startsGroup ? styles.flatStart : styles.flatNext]}
    >
      <View style={styles.avatar}>{startsGroup ? <SenderAvatar {...props} /> : null}</View>
      <View style={styles.body}>
        {startsGroup ? (
          <View style={styles.header}>
            <AppText variant="headline" numberOfLines={1} style={styles.name}>
              {(isAgent && agentName) || message.senderName}
            </AppText>
            {isAgent ? <StatusPill label="Agent" style={styles.agentPill} /> : null}
            <AppText variant="footnote" tone="secondary">
              {timeOf(message)}
            </AppText>
          </View>
        ) : null}
        <MessageContent {...props} />
        <MessageExtras {...props} />
      </View>
    </PressableRow>
  );
}

function BubbleRow(props: MessageRowProps) {
  const T = useTheme();
  const { width } = useWindowDimensions();
  const {
    message,
    isOwn,
    startsGroup,
    endsGroup,
    namesSenders,
    hideReplyContext,
    agentName,
    onLongPress,
    onPressFailed,
  } = props;
  const isAgent = message.senderType === "AGENT";
  const withAvatar = !isOwn && namesSenders;
  // An emoji is already its own shape.
  const bubbled = !useJumboEmoji(message);

  // A shrink-wrapped box is as wide as its text would be on one line, clamped
  // to the cap - so a wrapped message keeps the cap's width and wears the whole
  // ragged right edge of the wrap as dead space. The renderer reports what the
  // text actually occupies and the bubble takes that instead. Only prose can be
  // measured, so anything sharing the bubble with it keeps the bubble at its
  // natural width rather than risk squeezing that content.
  const [textWidth, setTextWidth] = useState(0);
  const canHug =
    bubbled &&
    !isAgent &&
    message.attachments.length === 0 &&
    !(!hideReplyContext && message.replyContext) &&
    !message.threadReplyContext &&
    !message.editedAtSeconds &&
    !message.isPinned &&
    !agentRunEnd(message) &&
    !isFailed(message);
  const noteTextWidth = useCallback((next: number) => {
    setTextWidth((prev) => (Math.abs(prev - next) < 1 ? prev : next));
  }, []);

  const tail = isOwn ? styles.tailEnd : styles.tailStart;
  const content = <MessageContent {...props} onMeasureWidth={canHug ? noteTextWidth : undefined} />;

  return (
    <PressableRow
      message={message}
      onLongPress={onLongPress}
      onPressFailed={onPressFailed}
      style={[
        styles.row,
        startsGroup ? styles.bubbleStart : styles.bubbleNext,
        isOwn && styles.rowEnd,
      ]}
    >
      {withAvatar ? (
        <View style={styles.avatar}>{startsGroup ? <SenderAvatar {...props} /> : null}</View>
      ) : null}
      <View
        // Pinned to one edge. Stretched, a bubble would be as wide as the widest thing under it.
        style={[
          { maxWidth: width * BUBBLE_MAX_SHARE },
          isOwn ? styles.itemsEnd : styles.itemsStart,
        ]}
      >
        {startsGroup && !isOwn && (namesSenders || isAgent) ? (
          <View style={[styles.header, styles.bubbleHeader]}>
            <AppText
              variant="footnote"
              weight="semibold"
              tone="secondary"
              numberOfLines={1}
              style={styles.name}
            >
              {(isAgent && agentName) || message.senderName}
            </AppText>
            {isAgent ? <StatusPill label="Agent" style={styles.agentPill} /> : null}
          </View>
        ) : null}
        {bubbled ? (
          <SurfaceLevelContext.Provider value="card">
            <View
              style={[
                styles.bubble,
                { backgroundColor: isOwn ? T.accentSoft : T.surface },
                endsGroup && tail,
                canHug && textWidth > 0 && { width: Math.ceil(textWidth) + BUBBLE_PAD_X * 2 },
              ]}
            >
              {content}
            </View>
          </SurfaceLevelContext.Provider>
        ) : (
          content
        )}
        <MessageExtras {...props} />
        {/* Only under the last one of a run: a time under every "Hi" would be
            louder than the messages. */}
        {endsGroup ? (
          <AppText variant="caption" tone="secondary" weight="regular" style={styles.bubbleTime}>
            {timeOf(message)}
          </AppText>
        ) : null}
      </View>
    </PressableRow>
  );
}

function useJumboEmoji(message: SerializedMessage): boolean {
  const special = message.senderType === "AGENT" && isSpecialAgentKind(message);
  return useMemo(() => !special && isEmojiOnly(message.content), [special, message.content]);
}

/** What the message says: quote, text, files, and small notes about it. */
function MessageContent({
  message,
  toolRun,
  organizationId,
  hideReplyContext,
  agentActive,
  thinking,
  toolResultFor,
  resolveUserName,
  onPressEdited,
  onPressThreadRoot,
  threadRootContent,
  onPressReplyContext,
  onMeasureWidth,
}: MessageRowProps & { onMeasureWidth?: (width: number) => void }) {
  const T = useTheme();
  const isAgent = message.senderType === "AGENT";
  const special = isAgent && isSpecialAgentKind(message);
  const jumbo = useJumboEmoji(message);
  const threadRoot = useLiveText(threadRootContent ?? "");
  const threadRootPreview = useMemo(() => {
    if (!threadRoot) return undefined;
    return messagePreview(threadRoot).slice(0, THREAD_ROOT_PREVIEW_MAX_CHARS);
  }, [threadRoot]);

  // The runtime persists reasoning onto the row, so a reply keeps its pane after
  // a reload; the stream cache only holds replies watched as they arrived, and
  // wins while their blocks are still landing.
  const persisted = useMemo(
    () => persistedThinkingBlocks(message.metadata?.thinking),
    [message.metadata?.thinking],
  );
  const thinkingBlocks: readonly ThinkingBlockView[] =
    thinking && thinking.length > 0 ? thinking : persisted;

  return (
    <>
      {!hideReplyContext && message.replyContext ? (
        <MessageQuote
          quote={message.replyContext}
          onPress={onPressReplyContext ? () => onPressReplyContext(message) : undefined}
        />
      ) : null}
      {isAgent && !special && thinkingBlocks.length > 0 ? (
        <ThinkingPane
          blocks={thinkingBlocks}
          live={agentActive && thinkingBlocks.some((b) => !b.done)}
          answerStarted={message.content.length > 0 || !agentActive}
        />
      ) : null}
      {special ? (
        <AgentMessageBody
          message={message}
          toolRun={toolRun}
          agentActive={agentActive}
          toolResultFor={toolResultFor}
          resolveUserName={resolveUserName}
        />
      ) : jumbo ? (
        <Text style={styles.jumbo}>{message.content.trim()}</Text>
      ) : message.content.length > 0 ? (
        <MarkdownRenderer
          content={message.content}
          density="message"
          place="chat"
          onMeasureWidth={onMeasureWidth}
        />
      ) : null}
      {message.attachments.length > 0 ? (
        <MessageAttachments attachments={message.attachments} organizationId={organizationId} />
      ) : null}
      {message.threadReplyContext && onPressThreadRoot ? (
        <ThreadReplyCaption
          context={message.threadReplyContext}
          rootPreview={threadRootPreview}
          onPress={onPressThreadRoot}
        />
      ) : null}
      {message.isPinned || message.editedAtSeconds ? (
        <View style={styles.notes}>
          {message.isPinned ? (
            <View style={styles.note}>
              <PushPin size={14} color={T.textDim} weight="fill" />
              <AppText variant="footnote" tone="secondary">
                Pinned
              </AppText>
            </View>
          ) : null}
          {message.editedAtSeconds ? (
            <Touch
              onPress={onPressEdited ? () => onPressEdited(message) : undefined}
              disabled={!onPressEdited}
              hitSlop={{ ...MESSAGE_LINE_SLOP, left: SPACE.md, right: SPACE.md }}
              accessibilityHint={onPressEdited ? "Shows the earlier versions" : undefined}
            >
              <AppText variant="footnote" tone="secondary">
                Edited
              </AppText>
            </Touch>
          ) : null}
        </View>
      ) : null}
      <AgentRunEndMarker message={message} />
      {isFailed(message) ? <FailedNote /> : null}
    </>
  );
}

function FailedNote() {
  const T = useTheme();
  const offline = useOffline();
  return (
    <View style={styles.note}>
      <WarningCircle size={16} color={T.red} weight="fill" />
      <AppText variant="footnote" weight="semibold" tone="danger" style={styles.noteText}>
        {offline ? "Not sent. Goes out when you are online" : "Not sent. Tap for options"}
      </AppText>
    </View>
  );
}

/** What others added to the message. */
function MessageExtras({
  message,
  layout,
  isOwn,
  hideThread,
  resolvePerson,
  onPressThread,
  onToggleReaction,
  onShowReactors,
}: MessageRowProps) {
  const T = useTheme();
  const alignEnd = layout === "bubbles" && isOwn;
  const people = (message.replyParticipantIds ?? [])
    .slice(0, MAX_THREAD_AVATARS)
    .flatMap((id) => resolvePerson?.(id) ?? []);
  return (
    <>
      {message.reactions.length > 0 ? (
        <MessageReactions
          reactions={message.reactions}
          alignEnd={alignEnd}
          onToggle={(emoji) => onToggleReaction(message, emoji)}
          onShowReactors={onShowReactors}
        />
      ) : null}
      {message.replyCount > 0 && !hideThread && onPressThread ? (
        <Touch
          style={[styles.thread, alignEnd && styles.threadEnd]}
          onPress={() => onPressThread(message)}
          hitSlop={{ top: MESSAGE_CHIP_SLOP, bottom: MESSAGE_CHIP_SLOP }}
          accessibilityHint="Opens the thread"
        >
          {people.length > 0 ? (
            <View style={styles.people}>
              {people.map((person, index) => (
                <View
                  key={person.id}
                  style={[styles.person, { borderColor: T.pageBg }, index > 0 && styles.personNext]}
                >
                  <Avatar name={person.name} avatarUrl={person.avatarUrl} size={THREAD_AVATAR} />
                </View>
              ))}
            </View>
          ) : null}
          <AppText variant="subhead" weight="semibold" tone="accent">
            {message.replyCount} {message.replyCount === 1 ? "reply" : "replies"}
          </AppText>
        </Touch>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", gap: SPACE.md, paddingHorizontal: GUTTER },
  rowEnd: { justifyContent: "flex-end" },
  flatStart: { paddingTop: SPACE.lg },
  flatNext: { paddingTop: SPACE.sm },
  bubbleStart: { paddingTop: SPACE.md },
  bubbleNext: { paddingTop: 3 },
  avatar: { width: MESSAGE_AVATAR },
  body: { flex: 1, minWidth: 0 },
  header: { flexDirection: "row", alignItems: "center", gap: SPACE.sm, marginBottom: SPACE.xxs },
  name: { flexShrink: 1 },
  agentPill: { alignSelf: "center", minHeight: 20, paddingHorizontal: SPACE.sm },
  itemsEnd: { alignItems: "flex-end" },
  itemsStart: { alignItems: "flex-start" },
  bubbleHeader: { marginBottom: SPACE.xs, marginLeft: BUBBLE_PAD_X },
  bubble: {
    maxWidth: "100%",
    borderRadius: RADIUS.bubble,
    borderCurve: "continuous",
    paddingHorizontal: BUBBLE_PAD_X,
    paddingVertical: SPACE.sm,
  },
  tailEnd: { borderBottomRightRadius: RADIUS.bubbleTail },
  tailStart: { borderBottomLeftRadius: RADIUS.bubbleTail },
  bubbleTime: { marginTop: SPACE.xs, marginHorizontal: SPACE.xs },
  jumbo: { fontSize: 40, lineHeight: 50 },
  notes: { flexDirection: "row", alignItems: "center", gap: SPACE.md, marginTop: SPACE.xs },
  note: { flexDirection: "row", alignItems: "center", gap: SPACE.xs, marginTop: SPACE.xxs },
  noteText: { flexShrink: 1 },
  thread: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: SPACE.sm,
    minHeight: MESSAGE_CHIP_HEIGHT,
    marginTop: SPACE.xs,
  },
  threadEnd: { alignSelf: "flex-end" },
  people: { flexDirection: "row" },
  person: { borderWidth: 2, borderRadius: THREAD_AVATAR },
  personNext: { marginLeft: -SPACE.sm },
});
