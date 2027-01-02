import { getAuthGeneration } from "@core/auth/sessionEvents";
import type { UnreadMap } from "@features/chat/unreadCounts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePathname } from "expo-router";
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { usePageInterval } from "@shared/hooks/usePageInterval";
import { useAuth } from "@core/providers/AuthContext";
import { chatApi } from "@features/chat/chatApi";
import { attachAttachments } from "@features/chat/messageAttachments";
import { rowsToKeep } from "@features/chat/messageList";
import { isUnsent, mergeSendRows, newestFirst } from "@features/chat/sendState";
import { STREAM_HEALTH_KEY } from "@features/chat/useChatStream";
import { draftsKey, withOwnDrafts } from "@features/chat/drafts";
import { agentFoldersKey } from "@features/chat/useChatMutations";
import {
  chooseWindow,
  messageWindowOptions,
  messageWindowSize,
  type WindowChoice,
} from "@features/chat/messageWindow";
import { draftChannelIds } from "@features/chat/draftIndicators";
import { failedWithoutData } from "@shared/lib/failedRead";
import { keepReactions } from "@features/chat/threadCache";
import {
  channelToPlain,
  messageToPlain,
  memberToPlain,
  threadInboxItemToPlain,
  categoryToPlain,
  agentFolderToPlain,
  approvalToPlain,
  draftToPlain,
  draftKey,
  chatPolicyToPlain,
  revisionToPlain,
  type SerializedChatPolicy,
  type SerializedMessageRevision,
  type SerializedChannel,
  type SerializedMessage,
  type SerializedMember,
  type SerializedThreadInboxItem,
  type SerializedCategory,
  type SerializedAgentFolder,
  type SerializedPendingApproval,
  type SerializedDraft,
} from "@features/chat/chatSerializer";

const MESSAGE_POLL_MS = 3500;
const UNREAD_POLL_MS = 8000;
// While the event stream is healthy it patches these caches directly, so
// polling drops to a slow safety net instead of being the delivery mechanism.
const MESSAGE_POLL_STREAMING_MS = 20000;
const UNREAD_POLL_STREAMING_MS = 30000;

function isStreamHealthy(queryClient: QueryClient): boolean {
  return queryClient.getQueryData<boolean>(STREAM_HEALTH_KEY) === true;
}

/** The stream brings messages at once. Asking on a timer only repairs what it missed. */
function useMessagePoll(enabled = true): () => number | false {
  const queryClient = useQueryClient();
  return usePageInterval(() => {
    if (!enabled) return false;
    return isStreamHealthy(queryClient) ? MESSAGE_POLL_STREAMING_MS : MESSAGE_POLL_MS;
  });
}

export function useArchivedChannels(enabled: boolean) {
  const { organizationId } = useAuth();

  return useInfiniteQuery({
    queryKey: ["chat", "archived-channels", organizationId],
    enabled: !!organizationId && enabled,
    initialPageParam: "",
    queryFn: async ({ pageParam, signal }) => {
      const res = await chatApi.listChannels(
        {
          organizationId: organizationId!,
          browsePublic: false,
          archivedOnly: true,
          cursor: pageParam || undefined,
        },
        { signal },
      );
      return { channels: res.channels.map(channelToPlain), nextCursor: res.nextCursor };
    },
    getNextPageParam: (page) => page.nextCursor || undefined,
  });
}

export function useChannels() {
  const { organizationId } = useAuth();

  const channelsQuery = useQuery({
    queryKey: ["chat", "channels", organizationId],
    enabled: !!organizationId,
    queryFn: async ({ signal }) => {
      const channels: SerializedChannel[] = [];
      let cursor: string | undefined;
      do {
        const page = await chatApi.listChannels(
          { organizationId: organizationId!, browsePublic: false, cursor },
          { signal },
        );
        channels.push(...page.channels.map(channelToPlain));
        cursor = page.nextCursor || undefined;
      } while (cursor);
      return channels;
    },
  });

  const unreadQuery = useUnreadCounts();
  const draftChannelIds = useDraftChannelIds();

  const channels = useMemo<SerializedChannel[]>(() => {
    const list = channelsQuery.data ?? [];
    const unread = unreadQuery.data ?? {};
    return list
      .map((c) => ({
        ...c,
        unreadCount: unread[c.id]?.unread ?? 0,
        mentionCount: unread[c.id]?.mentions ?? 0,
        hasDraft: draftChannelIds.has(c.id),
      }))
      .sort((a, b) => b.lastMessageAtSeconds - a.lastMessageAtSeconds);
  }, [channelsQuery.data, unreadQuery.data, draftChannelIds]);

  return {
    channels,
    isLoading: channelsQuery.isPending,
    isError: channelsQuery.isError,
    isLoadingError: channelsQuery.isLoadingError,
    isFetching: channelsQuery.isFetching,
    refetch: channelsQuery.refetch,
  };
}

/** Live unread/mention counts keyed by channel id. Shared cache across the chat UI. */
export function useUnreadCounts() {
  const { organizationId } = useAuth();
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: ["chat", "unread", organizationId],
    enabled: !!organizationId,
    refetchInterval: () =>
      isStreamHealthy(queryClient) ? UNREAD_POLL_STREAMING_MS : UNREAD_POLL_MS,
    queryFn: async () => {
      const res = await chatApi.getUnreadCounts({ organizationId: organizationId! });
      const map: UnreadMap = {};
      for (const c of res.channels) {
        map[c.channelId] = {
          unread: c.unreadCount,
          mentions: c.mentionCount,
          lastReadMessageId: c.lastReadMessageId,
          firstUnreadMessageId: c.firstUnreadMessageId,
          latestMessageId: c.latestMessageId,
        };
      }
      return map;
    },
  });
}

/** All of the user's drafts keyed by draftKey. Stream-patched between refetches. */
export function useDrafts() {
  const { organizationId } = useAuth();
  return useQuery({
    queryKey: draftsKey(organizationId),
    enabled: !!organizationId,
    // Holds text that a message on its way may take from the server.
    gcTime: Infinity,
    queryFn: async ({ client, queryKey }) => {
      const before = client.getQueryData<Record<string, SerializedDraft>>(queryKey);
      const res = await chatApi.listDrafts({ organizationId: organizationId! });
      const map: Record<string, SerializedDraft> = {};
      for (const proto of res.drafts) {
        const draft = draftToPlain(proto);
        map[draftKey(draft.channelId, draft.rootMessageId)] = draft;
      }
      return withOwnDrafts(client, organizationId!, before, map);
    },
  });
}

/** Indicators omit the open composer while its draft continues to autosave. */
function useDraftChannelIds(): Set<string> {
  const draftsQuery = useDrafts();
  const pathname = usePathname();
  return useMemo(() => draftChannelIds(draftsQuery.data, pathname), [draftsQuery.data, pathname]);
}

/** The user's named agent chats, merged with live unread counts. */
export function useAgentChats() {
  const { organizationId } = useAuth();
  const unreadQuery = useUnreadCounts();
  const draftChannelIds = useDraftChannelIds();

  const agentChatsQuery = useQuery({
    queryKey: ["chat", "agentChats", organizationId],
    enabled: !!organizationId,
    queryFn: async () => {
      const res = await chatApi.listAgentChats({ organizationId: organizationId! });
      return res.channels.map(channelToPlain);
    },
  });

  const agentChats = useMemo<SerializedChannel[]>(() => {
    const list = agentChatsQuery.data ?? [];
    const unread = unreadQuery.data ?? {};
    return list
      .map((c) => ({
        ...c,
        unreadCount: unread[c.id]?.unread ?? 0,
        mentionCount: unread[c.id]?.mentions ?? 0,
        hasDraft: draftChannelIds.has(c.id),
      }))
      .sort((a, b) => b.lastMessageAtSeconds - a.lastMessageAtSeconds);
  }, [agentChatsQuery.data, unreadQuery.data, draftChannelIds]);

  return { agentChats, isLoading: agentChatsQuery.isLoading };
}

/** Threads the user follows or participates in, newest activity first. */
export function useThreadsInbox(enabled: boolean) {
  const { organizationId } = useAuth();
  const refetchInterval = useMessagePoll(enabled);
  return useQuery({
    queryKey: ["chat", "threads", organizationId],
    enabled: enabled && !!organizationId,
    refetchInterval,
    queryFn: async () => {
      const res = await chatApi.getThreadsInbox({ organizationId: organizationId!, limit: 50 });
      const threads: SerializedThreadInboxItem[] = res.threads.map(threadInboxItemToPlain);
      return threads.sort((a, b) => b.lastReplyAtSeconds - a.lastReplyAtSeconds);
    },
  });
}

/** Sidebar categories for grouping channels. */
export function useCategories() {
  const { organizationId } = useAuth();
  return useQuery({
    queryKey: ["chat", "categories", organizationId],
    enabled: !!organizationId,
    queryFn: async () => {
      const res = await chatApi.listCategories({ organizationId: organizationId! });
      const categories: SerializedCategory[] = res.categories.map(categoryToPlain);
      return categories.sort((a, b) => a.position - b.position);
    },
  });
}

/** Per-user folders grouping agent chats. Private to the caller, unlike categories. */
export function useAgentFolders() {
  const { organizationId } = useAuth();
  return useQuery({
    queryKey: agentFoldersKey(organizationId),
    enabled: !!organizationId,
    queryFn: async () => {
      const res = await chatApi.listAgentFolders({ organizationId: organizationId! });
      const folders: SerializedAgentFolder[] = res.folders.map(agentFolderToPlain);
      return folders.sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));
    },
  });
}

/** Public channels available to browse and join. */
export function useBrowseChannels(enabled: boolean) {
  const { organizationId } = useAuth();
  return useQuery({
    queryKey: ["chat", "browse", organizationId],
    enabled: enabled && !!organizationId,
    queryFn: async () => {
      const res = await chatApi.listChannels({
        organizationId: organizationId!,
        browsePublic: true,
      });
      return res.channels.map(channelToPlain);
    },
  });
}

export function useChannel(channelId: string | undefined) {
  const { organizationId } = useAuth();
  return useQuery({
    queryKey: ["chat", "channel", organizationId, channelId],
    enabled: !!organizationId && !!channelId,
    queryFn: async ({ signal }) => {
      const res = await chatApi.getChannel(
        {
          organizationId: organizationId!,
          channelId: channelId!,
        },
        { signal },
      );
      return res.channel ? channelToPlain(res.channel) : null;
    },
  });
}

/** Org chat policy; gates broadcast suggestions, the edit window, and edit history. */
export function useChatPolicy() {
  const { organizationId } = useAuth();
  return useQuery({
    queryKey: ["chat", "policy", organizationId],
    enabled: !!organizationId,
    queryFn: async (): Promise<SerializedChatPolicy | null> => {
      const res = await chatApi.getChatPolicy({ organizationId: organizationId! });
      return res.policy ? chatPolicyToPlain(res.policy) : null;
    },
  });
}

/** Prior contents of an edited message; the server gates who may read them. */
export function useMessageRevisions(channelId: string | undefined, messageId: string | undefined) {
  const { organizationId } = useAuth();
  return useQuery({
    queryKey: ["chat", "revisions", organizationId, messageId],
    enabled: !!organizationId && !!channelId && !!messageId,
    queryFn: async (): Promise<SerializedMessageRevision[]> => {
      const res = await chatApi.getMessageRevisions({
        organizationId: organizationId!,
        channelId: channelId!,
        messageId: messageId!,
      });
      return res.revisions.map(revisionToPlain);
    },
  });
}

const MESSAGE_PAGE_SIZE = 50;

const NO_MESSAGES: SerializedMessage[] = [];

/** Keep history separate so polling only refreshes the newest page. */
export function useMessages(channelId: string | undefined) {
  const { organizationId } = useAuth();
  const queryClient = useQueryClient();
  const refetchInterval = useMessagePoll();
  const key = ["chat", "messages", organizationId, channelId];

  const headHasMoreRef = useRef(false);
  const olderKey = ["chat", "olderMessages", organizationId, channelId];
  const olderQuery = useQuery<SerializedMessage[]>({
    queryKey: olderKey,
    queryFn: () => [],
    enabled: false,
    initialData: [],
  });
  // A conversation the reader may not see is taken out of the cache while the screen is open.
  const olderMessages = olderQuery.data ?? NO_MESSAGES;
  const [isLoadingOlder, setIsLoadingOlder] = useState(false);
  const [olderExhausted, setOlderExhausted] = useState(false);

  const headQuery = useQuery({
    queryKey: key,
    enabled: !!organizationId && !!channelId,
    refetchInterval,
    queryFn: async () => {
      const res = await chatApi.getMessages({
        organizationId: organizationId!,
        channelId: channelId!,
        limit: MESSAGE_PAGE_SIZE,
        rootOnly: true,
      });
      headHasMoreRef.current = res.hasMore;
      const messages: SerializedMessage[] = res.messages.map(messageToPlain);
      await attachAttachments(organizationId!, messages);
      return mergeSendRows(rowsToKeep(queryClient, key), messages);
    },
  });
  // Messages sent or received before the first answer stand alone until it lands.
  const missesHistory = headQuery.data !== undefined && headQuery.dataUpdatedAt === 0;
  const isError = headQuery.isError || failedWithoutData(headQuery);

  const data = useMemo(() => {
    const head = headQuery.data ?? [];
    if (olderMessages.length === 0) return head;
    const headIds = new Set(head.map((m) => m.id));
    return [...head, ...olderMessages.filter((m) => !headIds.has(m.id))];
  }, [headQuery.data, olderMessages]);

  // Mirrored during render, not in an effect: `loadOlder` can fire from a list
  // layout callback that runs before passive effects flush, and a stale mirror
  // there would page from the wrong `beforeId` and append a duplicate batch.
  const dataRef = useRef(data);
  // eslint-disable-next-line react/react-compiler
  dataRef.current = data;

  const loadOlder = useCallback(async () => {
    if (isLoadingOlder || olderExhausted || !organizationId || !channelId) return;
    const generation = getAuthGeneration();
    const beforeHead = queryClient.getQueryData(["chat", "messages", organizationId, channelId]);
    const beforeOlder = queryClient.getQueryData([
      "chat",
      "olderMessages",
      organizationId,
      channelId,
    ]);
    const current = dataRef.current;
    const oldest = [...current].reverse().find((m) => !isUnsent(m));
    if (!oldest) return;
    if (current.length <= MESSAGE_PAGE_SIZE && !headHasMoreRef.current) return;
    setIsLoadingOlder(true);
    try {
      const res = await chatApi.getMessages({
        organizationId,
        channelId,
        limit: MESSAGE_PAGE_SIZE,
        rootOnly: true,
        beforeId: oldest.id,
      });
      const older: SerializedMessage[] = res.messages.map(messageToPlain).sort(newestFirst);
      await attachAttachments(organizationId, older);
      if (
        generation !== getAuthGeneration() ||
        queryClient.getQueryData(["chat", "messages", organizationId, channelId]) !== beforeHead ||
        queryClient.getQueryData(["chat", "olderMessages", organizationId, channelId]) !==
          beforeOlder
      )
        return;
      queryClient.setQueryData<SerializedMessage[]>(
        ["chat", "olderMessages", organizationId, channelId],
        (previous) => [...(previous ?? []), ...older],
      );
      if (!res.hasMore) setOlderExhausted(true);
    } finally {
      setIsLoadingOlder(false);
    }
  }, [isLoadingOlder, olderExhausted, organizationId, channelId, queryClient]);

  return {
    data,
    // `isLoading` of the query is false while a request waits for the network or for its turn.
    isLoading: !isError && (headQuery.isPending || (missesHistory && !headQuery.data.length)),
    missesHistory,
    isError,
    refetch: headQuery.refetch,
    loadOlder,
    isLoadingOlder,
  };
}

export function useUnreadMessageWindow(
  channelId: string,
  entry: { key: string; target: string | null; ready: boolean },
  head: ReturnType<typeof useMessages>,
) {
  const { organizationId } = useAuth();
  const [choice, setChoice] = useState<WindowChoice | null>(null);
  const [latestEntry, setLatestEntry] = useState<string | null>(null);
  const { key: entryKey, target, ready } = entry;
  const headIsPart = head.isLoading || head.missesHistory;
  useEffect(() => {
    // eslint-disable-next-line react/react-compiler
    setChoice((current) =>
      chooseWindow(
        current,
        { key: entryKey, target, ready },
        { isLoading: headIsPart, data: head.data },
      ),
    );
  }, [entryKey, target, ready, headIsPart, head.data]);
  const pending = !entry.ready || choice?.key !== entry.key;
  const windowed = !pending && choice.windowed && latestEntry !== entry.key;
  const refetchInterval = useMessagePoll(windowed);
  const windowQuery = useInfiniteQuery({
    ...messageWindowOptions(
      organizationId ?? "",
      channelId,
      entry.key,
      entry.target ?? "",
      async (cursor, signal) => {
        const response = await chatApi.getMessages(
          {
            organizationId: organizationId!,
            channelId,
            rootOnly: true,
            limit: messageWindowSize(cursor),
            ...cursor,
          },
          { signal },
        );
        const messages = response.messages.map(messageToPlain).reverse();
        await attachAttachments(organizationId!, messages);
        return { messages, hasMore: response.hasMore };
      },
    ),
    enabled: !!organizationId && windowed,
    refetchInterval,
  });
  const windowMessages = useMemo(() => {
    const messages = windowQuery.data?.pages.flatMap((page) => page.messages) ?? [];
    return [...new Map(messages.map((message) => [message.id, message])).values()];
  }, [windowQuery.data]);
  const windowFailed = windowQuery.isError || failedWithoutData(windowQuery);
  return {
    ...head,
    data: windowed ? windowMessages : head.data,
    isLoading: windowed ? windowQuery.isPending && !windowFailed : head.isLoading,
    blocksRead: pending || windowed,
    windowed,
    error: windowed && windowFailed,
    retry: windowQuery.refetch,
    jumpToLatest: () => setLatestEntry(entry.key),
    hasNewer: windowed && windowQuery.hasPreviousPage,
    isLoadingNewer: windowQuery.isFetchingPreviousPage,
    loadNewer: () => {
      if (!windowQuery.isFetching && windowQuery.hasPreviousPage)
        void windowQuery.fetchPreviousPage();
    },
    isLoadingOlder: windowed ? windowQuery.isFetchingNextPage : head.isLoadingOlder,
    loadOlder: () => {
      if (pending) return;
      if (!windowed) return head.loadOlder();
      if (!windowQuery.isFetching && windowQuery.hasNextPage) void windowQuery.fetchNextPage();
    },
  };
}

export function useChannelMembers(channelId: string | undefined) {
  const { organizationId } = useAuth();
  return useQuery({
    queryKey: ["chat", "members", organizationId, channelId],
    enabled: !!organizationId && !!channelId,
    queryFn: async () => {
      const res = await chatApi.getMembers({
        organizationId: organizationId!,
        channelId: channelId!,
      });
      const members: SerializedMember[] = res.members.map(memberToPlain);
      return members;
    },
  });
}

/** Thread root + reply metadata. */
export function useThread(channelId: string | undefined, rootMessageId: string | undefined) {
  const { organizationId } = useAuth();
  const queryClient = useQueryClient();
  const key = ["chat", "thread", organizationId, channelId, rootMessageId];
  return useQuery({
    queryKey: key,
    enabled: !!organizationId && !!channelId && !!rootMessageId,
    queryFn: async () => {
      const res = await chatApi.getThread({
        organizationId: organizationId!,
        channelId: channelId!,
        rootMessageId: rootMessageId!,
      });
      const held = queryClient.getQueryData<{ rootMessage: SerializedMessage | null }>(key);
      const shown =
        held?.rootMessage ??
        queryClient
          .getQueryData<SerializedMessage[]>(["chat", "messages", organizationId, channelId])
          ?.find((message) => message.id === rootMessageId);
      const [rootMessage = null] = keepReactions(
        res.rootMessage ? [messageToPlain(res.rootMessage)] : [],
        shown ? [shown] : [],
      );
      return {
        rootMessage,
        replyCount: res.replyCount,
        totalParticipants: res.totalParticipants,
      };
    },
  });
}

/** Thread replies, newest-first for an inverted list. Polls like the channel. */
export function useThreadMessages(
  channelId: string | undefined,
  rootMessageId: string | undefined,
) {
  const { organizationId } = useAuth();
  const queryClient = useQueryClient();
  const refetchInterval = useMessagePoll();
  const key = ["chat", "threadMessages", organizationId, channelId, rootMessageId];
  return useQuery({
    queryKey: key,
    enabled: !!organizationId && !!channelId && !!rootMessageId,
    refetchInterval,
    queryFn: async () => {
      const res = await chatApi.getThreadMessages({
        organizationId: organizationId!,
        channelId: channelId!,
        rootMessageId: rootMessageId!,
        limit: 100,
      });
      const messages: SerializedMessage[] = res.messages.map(messageToPlain);
      await attachAttachments(organizationId!, messages);
      const held = queryClient.getQueryData<SerializedMessage[]>(key) ?? [];
      return mergeSendRows(rowsToKeep(queryClient, key), keepReactions(messages, held));
    },
  });
}

/** Pinned messages for a channel, newest pin first. */
export function usePinnedMessages(channelId: string | undefined, enabled: boolean) {
  const { organizationId } = useAuth();
  return useQuery({
    queryKey: ["chat", "pinned", organizationId, channelId],
    enabled: enabled && !!organizationId && !!channelId,
    queryFn: async () => {
      const res = await chatApi.getPinnedMessages({
        organizationId: organizationId!,
        channelId: channelId!,
      });
      const messages: SerializedMessage[] = res.messages.map(messageToPlain);
      return messages.sort(newestFirst);
    },
  });
}

/**
 * Destructive-tool approvals still awaiting a decision in this channel.
 * Approval requests live in Valkey (not the message history), so this poll is
 * the fallback delivery path; the stream invalidates the key for instant
 * updates when connected.
 */
export function useChannelPendingApprovals(channelId: string | undefined, enabled: boolean) {
  const { organizationId } = useAuth();
  const queryClient = useQueryClient();
  const refetchInterval = usePageInterval(() =>
    isStreamHealthy(queryClient) ? false : UNREAD_POLL_MS,
  );
  return useQuery({
    queryKey: ["chat", "approvals", organizationId, channelId],
    enabled: enabled && !!organizationId && !!channelId,
    refetchInterval,
    queryFn: async () => {
      const res = await chatApi.getChannelPendingApprovals({
        organizationId: organizationId!,
        channelId: channelId!,
      });
      const approvals: SerializedPendingApproval[] = res.approvals.map(approvalToPlain);
      return approvals.sort((a, b) => a.requestedAtSeconds - b.requestedAtSeconds);
    },
  });
}
