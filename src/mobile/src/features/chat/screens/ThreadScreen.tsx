import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, FlatList, StyleSheet, View } from "react-native";
import * as Clipboard from "expo-clipboard";
import { Archive } from "phosphor-react-native";
import { router, Stack, useFocusEffect, useLocalSearchParams, useNavigation } from "expo-router";
import { AppText } from "@shared/components/AppText";
import { ErrorState } from "@shared/components/ErrorState";
import { HEADER_ICONS } from "@shared/components/headerIcons";
import { LoadingState } from "@shared/components/LoadingState";
import { NextPage } from "@shared/components/NextPage";
import { RetryLine } from "@shared/components/RetryLine";
import { Screen } from "@shared/components/Screen";
import { ScreenHeader } from "@shared/components/ScreenHeader";
import { useDirectory } from "@shared/directory/useDirectory";
import { liveText } from "@shared/mentions/mentionStore";
import { mentionsAsWords } from "@shared/mentions/mentionText";
import { useAuth } from "@core/providers/AuthContext";
import { failedWithoutData } from "@shared/lib/failedRead";
import { createValueStore } from "@shared/lib/valueStore";
import { SPACE } from "@theme/tokens";
import { useTheme } from "@shared/hooks/useTheme";
import { useAgents, useAgentTools } from "@features/agents/useAgents";
import { MentionSuggestionsBar } from "@features/mentions/MentionSuggestionsBar";
import { useChatLayout } from "@features/chat/chatPrefs";
import {
  resolveChannelTitle,
  type SerializedMessage,
  type SerializedReaction,
} from "@features/chat/chatSerializer";
import { ChatComposer } from "@features/chat/components/ChatComposer";
import { ComposerCard } from "@features/chat/components/ComposerCard";
import {
  CONVERSATION_SCREEN_OPTIONS,
  ConversationFooter,
  ConversationList,
  ConversationState,
  ConversationTopFade,
  useComposerSpace,
} from "@features/chat/components/ConversationList";
import { DaySeparator } from "@features/chat/components/DaySeparator";
import { EmojiPickerSheet } from "@features/chat/components/EmojiPickerSheet";
import { JumpLight } from "@features/chat/components/JumpLight";
import { JumpToLatest } from "@features/chat/components/JumpToLatest";
import { MessageActionSheet } from "@features/chat/components/MessageActionSheet";
import { MessageRow } from "@features/chat/components/MessageRow";
import { ReactorsSheet } from "@features/chat/components/ReactorsSheet";
import { buildThreadRows, dayLabel, type ConversationRow } from "@features/chat/conversationRows";
import {
  useChannel,
  useChannelMembers,
  useChatPolicy,
  useThread,
  useThreadMessages,
} from "@features/chat/useChat";
import {
  useDeleteMessage,
  useDiscardFailedMessage,
  useMarkThreadRead,
  useRetryFailedMessage,
  useSendThreadReply,
  useToggleReaction,
} from "@features/chat/useChatMutations";
import { useAgentThinking, useChatStream, useRunningAgents } from "@features/chat/useChatStream";
import { useComposerAttachments } from "@features/chat/useComposerAttachments";
import { confirmBroadcast, useComposerDraft } from "@features/chat/useComposerDraft";
import { useConversationRows } from "@features/chat/useConversationRows";
import { useDraftSync } from "@features/chat/useDraftSync";
import { useRowJumps } from "@features/chat/useRowJumps";

const AWAY_PX = 400;
const NO_MESSAGES: SerializedMessage[] = [];

function repliesLabel(count: number): string {
  if (count === 0) return "No replies yet";
  return `${count} ${count === 1 ? "reply" : "replies"}`;
}

export function ChatThreadScreen() {
  const {
    id,
    channelId: channelIdParam,
    message: linkedId,
  } = useLocalSearchParams<{ id: string; channelId: string; message?: string }>();
  const navigation = useNavigation();
  const rootMessageId = id ?? "";
  const channelId = channelIdParam ?? "";
  const T = useTheme();
  const chatLayout = useChatLayout();
  const space = useComposerSpace();
  const { user, organizationId } = useAuth();

  useChatStream();
  const threadQuery = useThread(channelId, rootMessageId);
  const repliesQuery = useThreadMessages(channelId, rootMessageId);
  const channelQuery = useChannel(channelId);
  const channel = channelQuery.data;
  const membersQuery = useChannelMembers(channelId);
  const chatPolicy = useChatPolicy().data;
  const sendReply = useSendThreadReply(channelId, rootMessageId);
  const { mutate: markRead } = useMarkThreadRead();
  const deleteMessage = useDeleteMessage(channelId);
  const { mutate: toggleReaction } = useToggleReaction(channelId);
  const agentsQuery = useAgents();
  // Fills the label store the tool panes subscribe to; nothing here renders it.
  useAgentTools();
  const agentRunning = (useRunningAgents(channelId) ?? []).length > 0;
  const thinkingByMessage = useAgentThinking(channelId);

  const compose = useComposerDraft(channel, chatPolicy);
  const { draft, shown, load, getSource, takeDraft, inputRef, typeahead } = compose;
  // Deliberately not persisted with the draft: broadcasting to the channel is a
  // decision about one reply, not a standing preference.
  const [alsoSendToChannel, setAlsoSendToChannel] = useState(false);
  const [emojiTarget, setEmojiTarget] = useState<SerializedMessage | "compose" | null>(null);
  const [actionMessage, setActionMessage] = useState<SerializedMessage | null>(null);
  const [reactorsTarget, setReactorsTarget] = useState<SerializedReaction | null>(null);
  const attachments = useComposerAttachments();

  const channelTitle = channel
    ? resolveChannelTitle(channel, membersQuery.data, user?.id ?? "")
    : undefined;
  // A DM carries no channel name worth prefixing with a hash, so it is named
  // the way every other surface names it.
  const place = !channel
    ? undefined
    : channel.channelType === "DIRECT" || channel.channelType === "GROUP_DM"
      ? channelTitle
      : `#${channel.name}`;
  const alsoSendLabel = channel?.isSelfDm
    ? "Also send to your own conversation"
    : `Also send to ${place ?? "channel"}`;

  const { flushOnSend } = useDraftSync({ channelId, rootMessageId, shown, load });

  // On each visit, since a thread stays open in its tab while replies arrive.
  useFocusEffect(
    useCallback(() => {
      if (rootMessageId) markRead(rootMessageId);
    }, [markRead, rootMessageId]),
  );

  const { messages: replies, toolResultFor } = useConversationRows(
    repliesQuery.data ?? NO_MESSAGES,
  );
  const root = threadQuery.data?.rootMessage ?? null;
  const counted = threadQuery.data?.replyCount ?? 0;
  // An own reply can stand in the list before the others arrive.
  const repliesMissing = repliesQuery.dataUpdatedAt === 0;
  const repliesFailed = repliesMissing && (repliesQuery.isError || failedWithoutData(repliesQuery));
  // Two answers: the count may know of replies that the list does not have yet.
  const countIsAhead =
    replies.length === 0 &&
    counted > 0 &&
    repliesQuery.isFetching &&
    repliesQuery.dataUpdatedAt < threadQuery.dataUpdatedAt;
  const repliesDue = !repliesFailed && (repliesMissing || countIsAhead);
  const replyCount =
    replies.length > 0 || repliesFailed || repliesDue ? Math.max(counted, replies.length) : 0;
  const rows = useMemo(() => buildThreadRows(root, replies), [root, replies]);

  const agentById = useMemo(
    () => new Map((agentsQuery.data ?? []).map((agent) => [agent.id, agent])),
    [agentsQuery.data],
  );

  const directory = useDirectory(reactorsTarget?.userIds);
  const resolveUserName = useCallback(
    (userId: string) =>
      userId === user?.id
        ? "you"
        : (directory.byId.get(userId)?.name ??
          membersQuery.data?.find((m) => m.subjectId === userId)?.displayName),
    [user?.id, directory.byId, membersQuery.data],
  );

  const { refetch: refetchReplies } = repliesQuery;
  const { refetch: refetchThread } = threadQuery;
  // Deleting refreshes the channel, and the thread reads its own lists.
  const refreshThread = useCallback(
    () => Promise.all([refetchReplies(), refetchThread()]),
    [refetchReplies, refetchThread],
  );

  const handleReact = useCallback(
    (message: SerializedMessage, emoji: string) => {
      const existing = message.reactions.find((r) => r.emoji === emoji);
      toggleReaction({ messageId: message.id, emoji, add: !existing?.currentUserReacted });
    },
    [toggleReaction],
  );

  const dispatchSend = useCallback(
    (content: string, attachmentFileIds: string[]) => {
      if (attachments.uploading) return;
      const files = attachments.take();
      const returnDraft = takeDraft();
      flushOnSend();
      setAlsoSendToChannel(false);
      sendReply.mutate({
        content,
        attachmentFileIds,
        alsoSendToChannel,
        composer: {
          onStored: files.discard,
          giveBack: () => {
            if (!returnDraft()) return false;
            files.giveBack();
            setAlsoSendToChannel(alsoSendToChannel);
            return true;
          },
        },
      });
    },
    [attachments, sendReply, flushOnSend, takeDraft, alsoSendToChannel],
  );

  const handleSend = useCallback(() => {
    if (attachments.uploading) return;
    const text = draft.trim();
    const attachmentFileIds = attachments.readyFileIds;
    if (!text && attachmentFileIds.length === 0) return;
    const content = getSource();

    // Nothing is cleared before the user confirms, so cancelling leaves the
    // composer exactly as it was.
    confirmBroadcast(content, channel?.memberCount ?? 0, chatPolicy, () =>
      dispatchSend(content, attachmentFileIds),
    );
  }, [draft, attachments, dispatchSend, channel?.memberCount, chatPolicy, getSource]);

  const discardFailed = useDiscardFailedMessage(channelId, rootMessageId);
  const { mutate: retryFailed } = useRetryFailedMessage();
  const promptFailedSend = useCallback(
    (message: SerializedMessage) =>
      Alert.alert("Message not sent", "It stays on this phone until you send or discard it.", [
        { text: "Cancel", style: "cancel" },
        { text: "Discard", style: "destructive", onPress: () => discardFailed(message.id) },
        { text: "Try again", onPress: () => retryFailed(message.id) },
      ]),
    [discardFailed, retryFailed],
  );

  const listRef = useRef<FlatList<ConversationRow>>(null);
  const [isAway] = useState(() => createValueStore(false));
  const noteScrollOffset = useCallback((offset: number) => isAway.set(offset > AWAY_PX), [isAway]);

  // An agent quotes the message it answers, which is in the thread most of the time.
  const indexById = useMemo(
    () => new Map(rows.map((row, index) => [row.message.id, index])),
    [rows],
  );
  const { jumpTo, onScrollToIndexFailed, lit } = useRowJumps(listRef, rows);
  const jumpToQuoted = useCallback(
    (message: SerializedMessage) => void jumpTo(message.replyContext?.id),
    [jumpTo],
  );
  // The link that opened the thread names one of its replies. It counts once.
  useEffect(() => {
    if (linkedId && jumpTo(linkedId)) router.setParams({ message: undefined });
  }, [linkedId, jumpTo]);

  const isPair = channel?.channelType === "DIRECT";
  const renderItem = useCallback(
    ({ item }: { item: ConversationRow }) => {
      const { message } = item;
      const agent = message.senderType === "AGENT" ? agentById.get(message.senderId) : undefined;
      return (
        <View>
          <JumpLight lit={lit} messageId={message.id} />
          {item.startsDay ? <DaySeparator label={dayLabel(message.createdAtSeconds)} /> : null}
          <MessageRow
            message={message}
            toolRun={item.toolRun}
            organizationId={organizationId ?? ""}
            startsGroup={item.startsGroup}
            endsGroup={item.endsGroup}
            isOwn={message.senderId === user?.id}
            layout={chatLayout}
            namesSenders={!isPair}
            hideReplyContext={channel?.isAgentDm}
            hideThread
            agentActive={agentRunning}
            thinking={thinkingByMessage?.[message.id]}
            agentEmoji={agent?.avatarEmoji ?? null}
            agentName={agent?.name ?? null}
            toolResultFor={toolResultFor}
            resolveUserName={resolveUserName}
            onLongPress={setActionMessage}
            onPressFailed={promptFailedSend}
            onToggleReaction={handleReact}
            onShowReactors={setReactorsTarget}
            onPressReplyContext={
              message.replyContext && indexById.has(message.replyContext.id)
                ? jumpToQuoted
                : undefined
            }
          />
          {message.id === rootMessageId ? (
            <>
              <DaySeparator label={repliesLabel(replyCount)} />
              {repliesFailed ? (
                <RetryLine text="Replies could not be loaded" onRetry={refetchReplies} />
              ) : (
                <NextPage loading={repliesDue} />
              )}
            </>
          ) : null}
        </View>
      );
    },
    [
      organizationId,
      user?.id,
      chatLayout,
      isPair,
      channel?.isAgentDm,
      agentRunning,
      thinkingByMessage,
      agentById,
      toolResultFor,
      resolveUserName,
      promptFailedSend,
      handleReact,
      indexById,
      jumpToQuoted,
      rootMessageId,
      replyCount,
      repliesFailed,
      repliesDue,
      refetchReplies,
      lit,
    ],
  );

  const openConversation = () => {
    const state = navigation.getState();
    const below = state?.routes[state.index - 1];
    const isBelow =
      below?.name === "chat/[id]" && (below.params as { id?: string })?.id === channelId;
    if (isBelow) navigation.goBack();
    else router.push(`/chat/${channelId}`);
  };

  const canSend = !attachments.uploading && (!!draft.trim() || attachments.readyFileIds.length > 0);
  const actionIsOwn = actionMessage?.senderId === user?.id && actionMessage?.senderType === "USER";
  const asked = threadQuery.isFetched && repliesQuery.isFetched;

  return (
    <Screen
      header={
        <ScreenHeader
          title="Thread"
          subtitle={place}
          menu={[
            {
              items: [
                {
                  key: "conversation",
                  label: "Open conversation",
                  icon: HEADER_ICONS.message,
                  onPress: openConversation,
                },
              ],
            },
          ]}
        />
      }
    >
      <Stack.Screen options={CONVERSATION_SCREEN_OPTIONS} />

      {rows.length === 0 && asked ? (
        <ConversationState space={space}>
          <ErrorState title="Thread could not be loaded" onRetry={refreshThread} />
        </ConversationState>
      ) : !asked ? (
        <ConversationState space={space}>
          <LoadingState rows={4} leading="person" />
        </ConversationState>
      ) : (
        <ConversationList
          ref={listRef}
          rows={rows}
          renderItem={renderItem}
          space={space}
          startsAtTop
          onScrollOffset={noteScrollOffset}
          onScrollToIndexFailed={onScrollToIndexFailed}
          initialNumToRender={14}
          ListFooterComponent={
            root ? null : (
              <RetryLine text="The first message could not be loaded" onRetry={refetchThread} />
            )
          }
        />
      )}
      <ConversationTopFade />

      <ConversationFooter
        space={space}
        floating={
          <JumpToLatest
            isAway={isAway}
            always={false}
            count={0}
            onPress={() => listRef.current?.scrollToOffset({ offset: 0, animated: true })}
          />
        }
      >
        {typeahead.token ? (
          <MentionSuggestionsBar
            results={typeahead.results}
            isLoading={typeahead.isLoading}
            failed={typeahead.failed}
            onRetry={typeahead.retry}
            onPick={compose.pickSuggestion}
          />
        ) : null}

        {channel?.isArchived ? (
          <ComposerCard style={styles.archived}>
            <Archive size={20} color={T.textDim} />
            <AppText variant="subhead" tone="secondary" style={styles.archivedText}>
              This channel is archived. Restore it to reply.
            </AppText>
          </ComposerCard>
        ) : (
          <ChatComposer
            inputRef={inputRef}
            draft={draft}
            onChangeDraft={compose.onChangeText}
            onSelectionChange={compose.onSelectionChange}
            placeholder="Reply"
            canSend={canSend}
            onSend={handleSend}
            tools={{
              onEmoji: () => setEmojiTarget("compose"),
              onMention: compose.openReferencePicker,
              onAttach: attachments.add,
              onWrap: compose.wrapSelection,
            }}
            sendOption={{
              label: alsoSendLabel,
              checked: alsoSendToChannel,
              onChange: setAlsoSendToChannel,
            }}
            attachments={attachments.pending}
            onRemoveAttachment={attachments.remove}
          />
        )}
      </ConversationFooter>

      <MessageActionSheet
        message={actionMessage}
        onClose={() => setActionMessage(null)}
        onReact={handleReact}
        onMoreEmojis={setEmojiTarget}
        onCopy={(message) =>
          void Clipboard.setStringAsync(mentionsAsWords(liveText(message.content)))
        }
        onDelete={
          actionIsOwn
            ? (message) =>
                Alert.alert("Delete message", "This cannot be undone.", [
                  { text: "Cancel", style: "cancel" },
                  {
                    text: "Delete message",
                    style: "destructive",
                    onPress: () => deleteMessage.mutate(message.id, { onSuccess: refreshThread }),
                  },
                ])
            : undefined
        }
      />

      <ReactorsSheet
        reaction={reactorsTarget}
        currentUserId={user?.id}
        resolveUserName={resolveUserName}
        onClose={() => setReactorsTarget(null)}
      />

      <EmojiPickerSheet
        visible={emojiTarget !== null}
        onClose={() => setEmojiTarget(null)}
        onPick={(emoji) => {
          if (emojiTarget === "compose") compose.insertEmoji(emoji);
          else if (emojiTarget) handleReact(emojiTarget, emoji);
          setEmojiTarget(null);
        }}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  archived: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE.md,
    paddingVertical: SPACE.md,
    paddingHorizontal: SPACE.lg,
  },
  archivedText: { flex: 1, minWidth: 0 },
});
