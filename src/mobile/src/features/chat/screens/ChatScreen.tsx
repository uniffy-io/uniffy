import React, { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { Alert, FlatList, StyleSheet, View } from "react-native";
import * as Clipboard from "expo-clipboard";
import { Archive, Phone } from "phosphor-react-native";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { ErrorState, NotOpened } from "@shared/components/ErrorState";
import { LoadingState } from "@shared/components/LoadingState";
import { Screen } from "@shared/components/Screen";
import { alertFailure, sendOrRetry, tellIfOffline } from "@shared/lib/alertFailure";
import { isGone } from "@shared/lib/failedRead";
import { createValueStore } from "@shared/lib/valueStore";
import { useScreenFocusRef } from "@shared/hooks/useScreenFocusRef";
import { useSheetTarget } from "@shared/hooks/useSheetTarget";
import { focusField } from "@shared/lib/focusField";
import { liveText } from "@shared/mentions/mentionStore";
import { mentionsAsWords } from "@shared/mentions/mentionText";
import { NO_TEXT } from "@shared/mentions/shownText";
import { useAuth } from "@core/providers/AuthContext";
import { AgentApprovalCard } from "@features/agents/components/AgentApprovalCard";
import { AgentContextSheet } from "@features/agents/components/AgentContextSheet";
import { useStopAgentRun } from "@features/agents/useAgents";
import { useCall } from "@features/calls/CallContext";
import { useActiveCall } from "@features/calls/useCallsState";
import { useChannelActiveCall } from "@features/calls/useChannelActiveCall";
import { MentionSuggestionsBar } from "@features/mentions/MentionSuggestionsBar";
import { useChatLayout } from "@features/chat/chatPrefs";
import {
  editWindowAllows,
  type SerializedMessage,
  type SerializedReaction,
} from "@features/chat/chatSerializer";
import { AgentModelSheet } from "@features/chat/components/AgentModelSheet";
import { ChatComposer } from "@features/chat/components/ChatComposer";
import { ComposeBanner } from "@features/chat/components/ComposeBanner";
import {
  CONVERSATION_SCREEN_OPTIONS,
  ConversationFooter,
  ConversationList,
  ConversationState,
  ConversationTopFade,
  NEAR_END_PX,
  useComposerSpace,
} from "@features/chat/components/ConversationList";
import { ConversationDetails } from "@features/chat/components/ConversationDetails";
import { ConversationEmpty } from "@features/chat/components/ConversationEmpty";
import { ConversationHeader } from "@features/chat/components/ConversationHeader";
import { ConversationNotice } from "@features/chat/components/ConversationNotice";
import { useChannelAgents } from "@features/chat/useChannelAgents";
import { useConversationPeople } from "@features/chat/useConversationPeople";
import { DaySeparator } from "@features/chat/components/DaySeparator";
import { EditHistorySheet } from "@features/chat/components/EditHistorySheet";
import { EmojiPickerSheet } from "@features/chat/components/EmojiPickerSheet";
import { JumpLight } from "@features/chat/components/JumpLight";
import { JumpToLatest } from "@features/chat/components/JumpToLatest";
import { MessageActionSheet } from "@features/chat/components/MessageActionSheet";
import { MessageRow } from "@features/chat/components/MessageRow";
import { PinnedMessagesSheet } from "@features/chat/components/PinnedMessagesSheet";
import { ReactorsSheet } from "@features/chat/components/ReactorsSheet";
import { SwipeToReply } from "@features/chat/components/SwipeToReply";
import { NewerEnd, OlderEnd } from "@features/chat/components/TranscriptEnds";
import { TypingIndicator } from "@features/chat/components/TypingIndicator";
import { dayLabel, type ConversationRow } from "@features/chat/conversationRows";
import {
  useChannel,
  useMessages,
  useUnreadMessageWindow,
  useChannelPendingApprovals,
  useChatPolicy,
} from "@features/chat/useChat";
import {
  useSendMessage,
  useDeleteMessage,
  useToggleReaction,
  useMarkChannelRead,
  useMarkChannelUnread,
  useEditMessage,
  usePinMessage,
  useDiscardFailedMessage,
  useRespondToAgentConfirmation,
} from "@features/chat/useChatMutations";
import { useChatStream, useAgentThinking } from "@features/chat/useChatStream";
import {
  confirmBroadcast,
  messagePlaceholder,
  useComposerDraft,
  type StashedText,
} from "@features/chat/useComposerDraft";
import { isUnsent } from "@features/chat/sendState";
import { useComposerAttachments } from "@features/chat/useComposerAttachments";
import { useConversationRows } from "@features/chat/useConversationRows";
import { useTyping } from "@features/chat/useTyping";
import { useModeratesChannel } from "@features/chat/useChatPermissions";
import { useDraftSync } from "@features/chat/useDraftSync";
import { useJoinCallParam } from "@features/chat/useJoinCallParam";
import { useLinkedMessage } from "@features/chat/useLinkedMessage";
import { useRowJumps } from "@features/chat/useRowJumps";
import { useUnreadEntry } from "@features/chat/useUnreadEntry";

// About half a screen: closer to the end the newest messages are still in sight.
const AWAY_PX = 400;

export function ChatConversationScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const channelId = id ?? "";
  const chatLayout = useChatLayout();
  const space = useComposerSpace();
  const { user, organizationId } = useAuth();

  const listRef = useRef<FlatList<ConversationRow>>(null);
  const scrollOffsetRef = useRef(0);
  const [isAway] = useState(() => createValueStore(false));
  const noteScrollOffset = useCallback(
    (offset: number) => {
      scrollOffsetRef.current = offset;
      isAway.set(offset > AWAY_PX);
    },
    [isAway],
  );

  useChatStream();
  const channelQuery = useChannel(channelId);
  const visit = useUnreadEntry(channelId);
  const firstUnreadId = visit.target;
  const entry = useLinkedMessage(channelId, visit);
  const landedVisitRef = useRef("");
  const manualUnreadRef = useRef(false);
  // A manual unread holds for the whole visit: coming back from a pushed
  // thread refocuses this screen, and that is not a reopen.
  useEffect(() => {
    manualUnreadRef.current = false;
  }, [channelId]);

  const messageHead = useMessages(channelId);
  const messagesQuery = useUnreadMessageWindow(channelId, entry, messageHead);
  const approvalsQuery = useChannelPendingApprovals(channelId, true);
  const sendMessage = useSendMessage(channelId);
  const deleteMessage = useDeleteMessage(channelId);
  const toggleReaction = useToggleReaction(channelId);
  const editMessage = useEditMessage(channelId);
  const pinMessage = usePinMessage(channelId);
  const markRead = useMarkChannelRead(channelId);
  const markUnread = useMarkChannelUnread(channelId);
  const stopAgent = useStopAgentRun();
  const respondToConfirmation = useRespondToAgentConfirmation(channelId);

  const channel = channelQuery.data ?? undefined;
  const moderates = useModeratesChannel(channel);
  const chatPolicy = useChatPolicy().data;
  const { typing: typingHumans, tellTyping } = useTyping(channelId, !!channel?.isSelfDm);
  const compose = useComposerDraft(channel, chatPolicy, tellTyping);
  const { draft, show, load, getShown, getSource, takeDraft, inputRef, typeahead } = compose;
  // Edit mode borrows the composer; the unsent draft is stashed so exiting
  // edit restores it instead of leaving "" for the autosaver to sync as a delete.
  const preEditStashRef = useRef<StashedText | null>(null);
  const [actionMessage, setActionMessage] = useState<SerializedMessage | null>(null);
  const [actionEditAllowed, setActionEditAllowed] = useState(false);
  const [historyMessage, setHistoryMessage] = useState<SerializedMessage | null>(null);
  const [replyTo, setReplyTo] = useState<SerializedMessage | null>(null);
  const [editing, setEditing] = useState<SerializedMessage | null>(null);
  const [emojiTarget, setEmojiTarget] = useState<SerializedMessage | "compose" | null>(null);
  const [pinnedOpen, setPinnedOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [modelSheetOpen, setModelSheetOpen] = useState(false);
  const contextAgent = useSheetTarget<string>();
  const { session: callSession, available: callsAvailable, openPrejoin } = useCall();
  useChannelActiveCall(channelId);
  const activeCall = useActiveCall(channelId);
  const inCallHere = callSession.channelId === channelId && callSession.status !== "idle";
  // The pre-join resolves the channel name and the live call itself, so every
  // entry point here only has to say which channel.
  const openChannelPrejoin = useCallback(
    () => openPrejoin({ channelId }),
    [openPrejoin, channelId],
  );
  useJoinCallParam(channelId, openChannelPrejoin);
  const attachments = useComposerAttachments();
  const screenFocused = useScreenFocusRef();

  const isBetweenPeople = channel?.channelType === "DIRECT" || channel?.channelType === "GROUP_DM";
  const allMessages = useMemo(() => messagesQuery.data ?? [], [messagesQuery.data]);
  const { messages, rows, toolResultFor, threadRootContentById } = useConversationRows(allMessages);

  const [reactorsTarget, setReactorsTarget] = useState<SerializedReaction | null>(null);

  const {
    members,
    dmPeer,
    peerPresence,
    presenceByUser,
    title,
    subtitle,
    resolveUserName,
    resolvePerson,
  } = useConversationPeople(channelId, channel, messages, reactorsTarget);
  const { agentById, runningAgentIds, dmAgentId, dmAgent, dmModelLabel } = useChannelAgents(
    channelId,
    channel,
    messages,
  );
  const thinkingByMessage = useAgentThinking(channelId);
  const agentRunning = runningAgentIds.length > 0;

  const { flushOnSend } = useDraftSync({
    channelId,
    shown: compose.shown,
    load,
    editing: !!editing,
  });

  // An agent run stamps every turn it writes with the trigger message as its
  // reply target (see the agent runtime writers), so in an agent chat the quote
  // repeats the message directly above on every single turn. A human reply_to_id
  // is only ever set by someone deliberately replying, so those always show.
  const hideReplyContext = channel?.isAgentDm ?? false;

  // Holds off the newest-id auto-mark-read after the user marks something
  // unread, or the badge they just asked for clears on the next poll.
  const newestId = messages.find((message) => !isUnsent(message))?.id;
  useEffect(() => {
    if (
      !entry.ready ||
      messagesQuery.blocksRead ||
      !screenFocused.current ||
      manualUnreadRef.current
    )
      return;
    if (newestId) markRead.mutate(newestId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [newestId, entry.ready, messagesQuery.blocksRead]);

  const restorePreEditCompose = useCallback(() => {
    const stash = preEditStashRef.current;
    preEditStashRef.current = null;
    show(stash?.shown ?? NO_TEXT);
  }, [show]);

  const resetCompose = useCallback(() => {
    restorePreEditCompose();
    setReplyTo(null);
    setEditing(null);
  }, [restorePreEditCompose]);

  const dispatchSend = useCallback(
    (content: string, attachmentFileIds: string[]) => {
      if (attachments.uploading) return;
      messagesQuery.jumpToLatest();
      const quote = replyTo;
      const files = attachments.take();
      const returnDraft = takeDraft();
      flushOnSend();
      setReplyTo(null);
      sendMessage.mutate({
        content,
        replyToId: quote?.id,
        attachmentFileIds,
        composer: {
          onStored: files.discard,
          giveBack: () => {
            if (!returnDraft(preEditStashRef.current)) return false;
            files.giveBack();
            if (!preEditStashRef.current) setReplyTo((since) => since ?? quote);
            return true;
          },
        },
      });
      // Only a scrolled-up sender needs snapping back to the newest message
      // (offset 0 in the inverted list). Firing it unconditionally animates the
      // list while it is already pinned there, which fights the insert the
      // anchor is busy absorbing. Deferred a frame so the optimistic row lands
      // first.
      if (messagesQuery.windowed || scrollOffsetRef.current > NEAR_END_PX) {
        requestAnimationFrame(() => {
          listRef.current?.scrollToOffset({ offset: 0, animated: true });
        });
      }
    },
    [flushOnSend, takeDraft, replyTo, attachments, sendMessage, messagesQuery],
  );

  const handleSend = useCallback(() => {
    if (attachments.uploading) return;
    const text = draft.trim();
    if (editing) {
      if (!text) return;
      const change = { messageId: editing.id, content: getSource() };
      if (change.content === editing.content) {
        resetCompose();
        return;
      }
      if (tellIfOffline("Message not changed")) return;
      sendOrRetry(
        () => editMessage.mutateAsync(change),
        "Message not changed",
        "Your change was not saved.",
      );
      resetCompose();
      return;
    }
    const attachmentFileIds = attachments.readyFileIds;
    if (!text && attachmentFileIds.length === 0) return;
    const content = getSource();

    // Nothing is cleared before the user confirms, so cancelling leaves the
    // composer exactly as it was.
    confirmBroadcast(content, channel?.memberCount ?? 0, chatPolicy, () =>
      dispatchSend(content, attachmentFileIds),
    );
  }, [
    draft,
    editing,
    attachments,
    editMessage,
    resetCompose,
    dispatchSend,
    getSource,
    channel?.memberCount,
    chatPolicy,
  ]);

  const handleReact = useCallback(
    (message: SerializedMessage, emoji: string) => {
      const existing = message.reactions.find((r) => r.emoji === emoji);
      toggleReaction.mutate({
        messageId: message.id,
        emoji,
        add: !existing?.currentUserReacted,
      });
    },
    [toggleReaction],
  );

  const startEdit = useCallback(
    (message: SerializedMessage) => {
      const unsent = getShown();
      preEditStashRef.current ??= { shown: unsent };
      setEditing(message);
      setReplyTo(null);
      load(message.content);
      focusField(inputRef);
    },
    [getShown, inputRef, load],
  );

  const startReply = useCallback(
    (message: SerializedMessage) => {
      if (editing) restorePreEditCompose();
      setReplyTo(message);
      setEditing(null);
      focusField(inputRef);
    },
    [editing, inputRef, restorePreEditCompose],
  );

  const discardFailed = useDiscardFailedMessage(channelId);

  const promptFailedSend = useCallback(
    (message: SerializedMessage) => {
      Alert.alert("Message not sent", "It stays on this phone until you send or discard it.", [
        { text: "Cancel", style: "cancel" },
        { text: "Discard", style: "destructive", onPress: () => discardFailed(message.id) },
        {
          text: "Try again",
          onPress: () => {
            sendMessage.mutate({
              clientMessageId: message.clientMessageId,
              content: message.content,
              replyToId: message.replyToId ?? undefined,
              attachmentFileIds: message.metadata?.attachmentIds
                ? message.metadata.attachmentIds.split(",")
                : undefined,
            });
          },
        },
      ]);
    },
    [discardFailed, sendMessage],
  );

  const openThread = useCallback(
    (rootMessageId: string) => {
      router.push(`/chat/thread/${rootMessageId}?channelId=${channelId}` as never);
    },
    [channelId],
  );

  // Every per-row handler is stable and takes the message, so a screen re-render
  // hands MessageRow the same function identities and its memo holds. Inline
  // closures here would defeat it and re-parse every visible message's markdown.
  const openActions = useCallback(
    (message: SerializedMessage) => {
      // Evaluated when the sheet opens so the clock read stays out of render.
      setActionEditAllowed(editWindowAllows(message, chatPolicy));
      setActionMessage(message);
    },
    [chatPolicy],
  );
  const openEditHistory = useCallback(
    (message: SerializedMessage) => setHistoryMessage(message),
    [],
  );
  const openThreadFor = useCallback(
    (message: SerializedMessage) => openThread(message.id),
    [openThread],
  );

  const { jumpTo: jumpToMessage, onScrollToIndexFailed, lit } = useRowJumps(listRef, rows);

  const jumpToReplyContext = useCallback(
    (message: SerializedMessage) => jumpToMessage(message.replyContext?.id),
    [jumpToMessage],
  );

  // Entering a busy channel otherwise lands at the newest message with no way
  // back to where the user left off. Fires once per visit; the anchor itself is
  // latched, so later polls never re-trigger it.
  useEffect(() => {
    if (landedVisitRef.current === entry.key || !entry.target) return;
    if (jumpToMessage(entry.target)) landedVisitRef.current = entry.key;
  }, [entry.key, entry.target, jumpToMessage]);

  // For a linked message that is gone the server answers with the newest ones.
  const { windowed, jumpToLatest: showLatest } = messagesQuery;
  const targetGone =
    windowed &&
    !messagesQuery.isLoading &&
    !messagesQuery.error &&
    !allMessages.some((message) => message.id === entry.target);
  useEffect(() => {
    if (targetGone && landedVisitRef.current !== entry.key) showLatest();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetGone, entry.key]);

  const isPair = channel?.channelType === "DIRECT";
  const renderItem = useCallback(
    ({ item }: { item: ConversationRow }) => {
      const { message, startsGroup } = item;
      const agent = message.senderType === "AGENT" ? agentById.get(message.senderId) : undefined;
      const presence =
        message.senderType === "USER" && !isPair ? presenceByUser[message.senderId] : undefined;
      // System notices have nothing to quote, and a message still in flight has
      // no server id for the reply to point at.
      const canSwipeReply = message.senderType !== "SYSTEM" && message.metadata?.optimistic !== "1";
      const holdsUnreadAnchor =
        message.id === firstUnreadId || !!item.toolRun?.some((m) => m.id === firstUnreadId);
      return (
        <View>
          <JumpLight lit={lit} messageId={message.id} />
          {item.startsDay ? <DaySeparator label={dayLabel(message.createdAtSeconds)} /> : null}
          {holdsUnreadAnchor ? <DaySeparator label="New" tone="unread" /> : null}
          <SwipeToReply
            enabled={canSwipeReply}
            hasAvatar={startsGroup}
            onReply={() => startReply(message)}
          >
            <MessageRow
              message={message}
              toolRun={item.toolRun}
              organizationId={organizationId ?? ""}
              startsGroup={startsGroup}
              endsGroup={item.endsGroup}
              isOwn={message.senderId === user?.id}
              layout={chatLayout}
              namesSenders={!isPair}
              hideReplyContext={hideReplyContext}
              senderPresence={presence && presence !== "offline" ? presence : null}
              agentActive={agentRunning}
              thinking={
                message.senderType === "AGENT" ? thinkingByMessage?.[message.id] : undefined
              }
              agentEmoji={agent?.avatarEmoji ?? null}
              agentName={agent?.name ?? null}
              toolResultFor={toolResultFor}
              resolveUserName={resolveUserName}
              resolvePerson={resolvePerson}
              onLongPress={openActions}
              onPressEdited={
                message.senderType === "USER" &&
                (message.senderId === user?.id ||
                  moderates ||
                  chatPolicy?.editHistoryVisibleTo === "everyone")
                  ? openEditHistory
                  : undefined
              }
              onPressFailed={promptFailedSend}
              onPressThread={openThreadFor}
              onPressThreadRoot={openThread}
              threadRootContent={
                message.threadReplyContext
                  ? threadRootContentById?.get(message.threadReplyContext.rootMessageId)
                  : undefined
              }
              onPressReplyContext={jumpToReplyContext}
              onToggleReaction={handleReact}
              onShowReactors={setReactorsTarget}
            />
          </SwipeToReply>
        </View>
      );
    },
    [
      user?.id,
      chatLayout,
      organizationId,
      handleReact,
      firstUnreadId,
      promptFailedSend,
      agentRunning,
      thinkingByMessage,
      agentById,
      toolResultFor,
      resolveUserName,
      resolvePerson,
      openActions,
      openEditHistory,
      moderates,
      chatPolicy?.editHistoryVisibleTo,
      openThreadFor,
      openThread,
      threadRootContentById,
      presenceByUser,
      isPair,
      hideReplyContext,
      startReply,
      jumpToReplyContext,
      lit,
    ],
  );

  const channelMissing = !channel && !channelQuery.isPending;
  const actionIsOwn = !!actionMessage && actionMessage.senderId === user?.id;

  const jumpToLatest = () => {
    messagesQuery.jumpToLatest();
    listRef.current?.scrollToOffset({ offset: 0, animated: !messagesQuery.windowed });
  };

  // Asked for again by a press only. The list would repeat it at once, since its end is in sight.
  const [olderFailed, setOlderFailed] = useState(false);
  const loadOlder = () => {
    setOlderFailed(false);
    Promise.resolve(messagesQuery.loadOlder()).catch(() => setOlderFailed(true));
  };

  // Around the first unread message only a part of the history is loaded. Its end is not the end
  // of the conversation, so a drag that arrives there asks for the next messages.
  const continueWindow = () => {
    if (!messagesQuery.windowed || scrollOffsetRef.current > NEAR_END_PX) return;
    if (messagesQuery.hasNewer) messagesQuery.loadNewer();
    else if (!messagesQuery.error) messagesQuery.jumpToLatest();
  };

  const filled = !!draft.trim() || attachments.pending.length > 0;
  const canSend =
    filled &&
    !attachments.uploading &&
    (!!draft.trim() || (!editing && attachments.readyFileIds.length > 0));
  const reload = () =>
    Promise.all([
      channelMissing ? channelQuery.refetch() : null,
      messagesQuery.windowed ? messagesQuery.retry() : messagesQuery.refetch(),
    ]);
  const loadFailed =
    !!messagesQuery.error || (messagesQuery.isError && messages.length === 0) || channelMissing;

  return (
    <Screen
      header={
        <ConversationHeader
          channel={channel}
          title={title}
          subtitle={subtitle}
          person={dmPeer}
          presence={peerPresence}
          agentEmoji={dmAgent?.avatarEmoji}
          onOpenDetails={() => setDetailsOpen(true)}
          onOpenPinned={() => setPinnedOpen(true)}
          onOpenContext={contextAgent.open}
          onPrejoin={openChannelPrejoin}
        />
      }
    >
      <Stack.Screen options={CONVERSATION_SCREEN_OPTIONS} />

      {channelMissing && isGone(channelQuery.error) ? (
        <ConversationState space={space}>
          <NotOpened what="conversation" error={channelQuery.error} onRetry={reload} />
        </ConversationState>
      ) : loadFailed && (rows.length === 0 || channelMissing) ? (
        <ConversationState space={space}>
          <ErrorState
            title="Messages could not be loaded"
            onRetry={reload}
            secondaryAction={
              messagesQuery.windowed
                ? { label: "Jump to latest", onPress: messagesQuery.jumpToLatest }
                : undefined
            }
          />
        </ConversationState>
      ) : channelQuery.isPending || messagesQuery.isLoading || entry.opening ? (
        <ConversationState space={space}>
          <View style={styles.loading}>
            <LoadingState rows={6} leading="person" />
          </View>
        </ConversationState>
      ) : messages.length === 0 && !messagesQuery.windowed ? (
        <ConversationState space={space}>
          <ConversationEmpty channel={channel} title={title} agent={dmAgent} />
        </ConversationState>
      ) : (
        <ConversationList
          ref={listRef}
          rows={rows}
          renderItem={renderItem}
          space={space}
          follows={!messagesQuery.windowed}
          onScrollOffset={noteScrollOffset}
          onScrollEndDrag={continueWindow}
          onMomentumScrollEnd={continueWindow}
          onScrollToIndexFailed={onScrollToIndexFailed}
          onEndReached={olderFailed ? undefined : loadOlder}
          onEndReachedThreshold={0.4}
          // Messages are markdown, so a mounted row is expensive to build.
          // Holding ten screens of them either way (the default) makes every
          // relayout - the keyboard's most of all - drag a crowd along.
          windowSize={11}
          initialNumToRender={14}
          maxToRenderPerBatch={8}
          ListHeaderComponent={
            messagesQuery.windowed ? (
              <NewerEnd
                loading={messagesQuery.isLoadingNewer}
                failed={messagesQuery.error}
                onRetry={messagesQuery.retry}
              />
            ) : null
          }
          ListFooterComponent={
            <OlderEnd head={messagesQuery} olderFailed={olderFailed} onLoadOlder={loadOlder} />
          }
        />
      )}
      <ConversationTopFade />

      <ConversationFooter
        space={space}
        floating={
          rows.length > 0 ? (
            <JumpToLatest
              isAway={isAway}
              always={messagesQuery.windowed}
              count={messagesQuery.windowed ? visit.unreadCount : 0}
              onPress={jumpToLatest}
            />
          ) : null
        }
      >
        {(approvalsQuery.data ?? []).map((approval) => (
          <AgentApprovalCard
            key={approval.requestId}
            approval={approval}
            isActor={approval.actorUserId === user?.id}
            responding={respondToConfirmation.isPending}
            onRespond={(approve) =>
              respondToConfirmation.mutate({
                messageId: approval.messageId,
                requestId: approval.requestId,
                approve,
              })
            }
          />
        ))}

        {callsAvailable && activeCall && !inCallHere ? (
          <ConversationNotice
            icon={Phone}
            live
            title="Call in progress"
            text={`${activeCall.participants.length} ${
              activeCall.participants.length === 1 ? "person" : "people"
            }`}
            action={{
              label: "Join",
              accessibilityLabel: "Join the live call",
              onPress: openChannelPrejoin,
            }}
          />
        ) : null}

        {replyTo || editing ? (
          <ComposeBanner
            mode={editing ? "edit" : "reply"}
            message={(editing ?? replyTo)!}
            onCancel={resetCompose}
          />
        ) : null}

        <TypingIndicator
          agentIds={runningAgentIds}
          humans={typingHumans}
          onStopAgents={(ids) =>
            ids.forEach((agentId) =>
              stopAgent.mutate(
                { channelId, agentId },
                { onError: alertFailure("Could not stop", "The agent is still working.") },
              ),
            )
          }
        />

        {typeahead.token ? (
          <MentionSuggestionsBar
            results={typeahead.results}
            isLoading={typeahead.isLoading}
            failed={typeahead.failed}
            onRetry={typeahead.retry}
            onPick={compose.pickSuggestion}
          />
        ) : null}

        {!channel ? null : channel.isArchived ? (
          <ConversationNotice
            icon={Archive}
            text="This channel is archived. Restore it to send messages."
          />
        ) : (
          <ChatComposer
            inputRef={inputRef}
            draft={draft}
            onChangeDraft={compose.onChangeText}
            onSelectionChange={compose.onSelectionChange}
            placeholder={
              editing
                ? "Edit message"
                : channel.isSelfDm
                  ? "Note, link or file"
                  : messagePlaceholder(isBetweenPeople ? title : `#${title}`)
            }
            canSend={canSend}
            editing={!!editing}
            onSend={handleSend}
            tools={{
              onEmoji: () => setEmojiTarget("compose"),
              onMention: compose.openReferencePicker,
              onAttach: attachments.add,
              onWrap: compose.wrapSelection,
            }}
            model={
              dmAgentId
                ? {
                    label: dmModelLabel,
                    onPress: () => setModelSheetOpen(true),
                    pickerOpen: modelSheetOpen,
                  }
                : undefined
            }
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
        onReply={startReply}
        onThread={(message) => openThread(message.rootId ?? message.id)}
        onPin={(message) => pinMessage.mutate({ messageId: message.id, pin: !message.isPinned })}
        onEdit={
          actionIsOwn && actionMessage?.senderType === "USER" && actionEditAllowed
            ? startEdit
            : undefined
        }
        onCopy={(message) =>
          void Clipboard.setStringAsync(mentionsAsWords(liveText(message.content)))
        }
        onMarkUnread={(message) => {
          if (message.id.startsWith("optimistic-")) return;
          if (markUnread.isPending) return;
          const wasManuallyUnread = manualUnreadRef.current;
          manualUnreadRef.current = true;
          markUnread.mutate(message.id, {
            onError: () => {
              manualUnreadRef.current = wasManuallyUnread;
            },
          });
        }}
        onDelete={
          actionIsOwn
            ? (message) =>
                Alert.alert("Delete message", "This cannot be undone.", [
                  { text: "Cancel", style: "cancel" },
                  {
                    text: "Delete message",
                    style: "destructive",
                    onPress: () => deleteMessage.mutate(message.id),
                  },
                ])
            : undefined
        }
      />

      <EditHistorySheet message={historyMessage} onClose={() => setHistoryMessage(null)} />

      <ReactorsSheet
        reaction={reactorsTarget}
        currentUserId={user?.id}
        resolveUserName={resolveUserName}
        resolvePerson={resolvePerson}
        onClose={() => setReactorsTarget(null)}
      />

      <EmojiPickerSheet
        visible={emojiTarget !== null}
        onClose={() => setEmojiTarget(null)}
        onPick={(emoji) => {
          if (emojiTarget === "compose") {
            compose.insertEmoji(emoji);
          } else if (emojiTarget) {
            handleReact(emojiTarget, emoji);
          }
          setEmojiTarget(null);
        }}
      />

      <PinnedMessagesSheet
        channelId={channelId}
        visible={pinnedOpen}
        onClose={() => setPinnedOpen(false)}
        onOpen={(message) => {
          setPinnedOpen(false);
          jumpToMessage(message.id);
        }}
        onUnpin={(messageId) => pinMessage.mutate({ messageId, pin: false })}
      />

      {channel ? (
        <ConversationDetails
          visible={detailsOpen}
          channel={channel}
          title={title}
          currentUserId={user?.id ?? ""}
          onClose={() => setDetailsOpen(false)}
          onShowAgentContext={contextAgent.open}
        />
      ) : null}

      {dmAgentId ? (
        <AgentModelSheet
          visible={modelSheetOpen}
          channelId={channelId}
          agent={dmAgent}
          onClose={() => setModelSheetOpen(false)}
        />
      ) : null}

      {contextAgent.target ? (
        <AgentContextSheet
          visible={contextAgent.visible}
          channelId={channelId}
          agentId={contextAgent.target}
          agentName={
            agentById.get(contextAgent.target)?.name ??
            members?.find((m) => m.subjectId === contextAgent.target)?.displayName
          }
          canMutate={
            // Everyone in a direct conversation may manage the context of its agent.
            moderates || isBetweenPeople
          }
          onClose={contextAgent.close}
        />
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  loading: { flex: 1, justifyContent: "flex-end" },
});
