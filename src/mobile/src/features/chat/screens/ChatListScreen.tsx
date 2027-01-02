import React, { useCallback, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import {
  ArrowCounterClockwise,
  ChatText,
  ChatTeardropText,
  Checks,
  FolderPlus,
  FolderSimple,
  Plus,
} from "phosphor-react-native";
import { router, useLocalSearchParams, useNavigation } from "expo-router";
import { useQueryClient } from "@tanstack/react-query";
import { ActionSheet } from "@shared/components/ActionSheet";
import { AppText } from "@shared/components/AppText";
import { Avatar } from "@shared/components/Avatar";
import { ControlRow } from "@shared/components/ControlRow";
import { EmptyState } from "@shared/components/EmptyState";
import { OfflineLine } from "@shared/components/OfflineState";
import { HEADER_ICONS } from "@shared/components/headerIcons";
import { IconButton } from "@shared/components/IconButton";
import { ListRow } from "@shared/components/ListRow";
import { LoadingState } from "@shared/components/LoadingState";
import { NamePromptSheet } from "@shared/components/NamePromptSheet";
import { NextPage } from "@shared/components/NextPage";
import { RetryLine } from "@shared/components/RetryLine";
import { Screen } from "@shared/components/Screen";
import { ScreenHeader } from "@shared/components/ScreenHeader";
import { ScreenList } from "@shared/components/ScreenList";
import { SectionHeader } from "@shared/components/SectionHeader";
import { SegmentedControl } from "@shared/components/SegmentedControl";
import { useOffline } from "@shared/hooks/useOffline";
import { usePullRefresh } from "@shared/hooks/usePullRefresh";
import { useTheme } from "@shared/hooks/useTheme";
import { useLiveText } from "@shared/mentions/mentionStore";
import { confirmDestructive } from "@shared/lib/confirmDestructive";
import { formatCompactAge } from "@shared/lib/dateFormatting";
import { failedWithoutData } from "@shared/lib/failedRead";
import { useDirectory } from "@shared/directory/useDirectory";
import { usePresences } from "@shared/presence/usePresence";
import { alertFailure } from "@shared/lib/alertFailure";
import { useAuth } from "@core/providers/AuthContext";
import { GUTTER, SPACE } from "@theme/tokens";
import { useAgents, useCreateAgentChat } from "@features/agents/useAgents";
import { useCall } from "@features/calls/CallContext";
import { useActiveCallsSnapshot } from "@features/calls/useChannelActiveCall";
import {
  buildChatSections,
  mergeAgentChats,
  type ChatListItem,
  type SectionKind,
} from "@features/chat/chatSections";
import {
  conversationPeopleIds,
  conversationTitle,
  dmPeerId,
  selfConversationLabel,
  type SerializedAgentFolder,
  type SerializedCategory,
  type SerializedChannel,
  type SerializedMessage,
  type SerializedThreadInboxItem,
} from "@features/chat/chatSerializer";
import { CHANNEL_GLYPH, ChannelRow } from "@features/chat/components/ChannelRow";
import { MoveAgentChatSheet } from "@features/chat/components/MoveAgentChatSheet";
import { NewAgentChatSheet } from "@features/chat/components/NewAgentChatSheet";
import { NewDmSheet } from "@features/chat/components/NewDmSheet";
import { messagePreview } from "@features/chat/messagePreview";
import {
  useAgentChats,
  useAgentFolders,
  useArchivedChannels,
  useCategories,
  useChannels,
  useThreadsInbox,
  useUnreadCounts,
} from "@features/chat/useChat";
import {
  messagesKey,
  useCreateAgentFolder,
  useCreateCategory,
  useCreateDm,
  useDeleteAgentFolder,
  useDeleteCategory,
  useOpenSelfChat,
  useRenameAgentFolder,
  useSetAgentChatFolder,
  useUnarchiveChannel,
  useUpdateCategory,
} from "@features/chat/useChatMutations";
import { useChatPermissions } from "@features/chat/useChatPermissions";
import { useChatStream } from "@features/chat/useChatStream";

type Tab = "all" | "threads" | "unread";

type Item =
  | ChatListItem
  | { type: "thread"; key: string; thread: SerializedThreadInboxItem }
  | { type: "unread"; key: string; channel: SerializedChannel };

type Prompt =
  | { kind: "new-category" }
  | { kind: "new-folder" }
  | { kind: "category"; category: SerializedCategory }
  | { kind: "folder"; folder: SerializedAgentFolder };

/** What the long press of a section or a folder acts on. */
type Managed =
  | { kind: "category"; category: SerializedCategory }
  | { kind: "folder"; folder: SerializedAgentFolder };

/** Channels are made from the menu of the header. A plus on every category would drown the list. */
const ADD_LABELS: Partial<Record<SectionKind, string>> = {
  agents: "New agent chat",
  dms: "New message",
};

const openChannel = (id: string) => router.push(`/chat/${id}`);
const newChannel = () => router.push("/chat/create");

export function ChatListScreen() {
  const [tab, setTab] = useState<Tab>("all");
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({ archived: true });
  const [newDmOpen, setNewDmOpen] = useState(false);
  const [newAgentChatOpen, setNewAgentChatOpen] = useState(false);
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const [managed, setManaged] = useState<Managed | null>(null);
  const [movedChat, setMovedChat] = useState<SerializedChannel | null>(null);
  const { tab: linkedTab } = useLocalSearchParams<{ tab?: Tab }>();
  const navigation = useNavigation();
  // The screen stays mounted, so the param goes once it was used. The next link works again.
  useEffect(() => {
    if (!linkedTab) return;
    navigation.setParams({ tab: undefined } as never);
    // eslint-disable-next-line react/react-compiler
    setTab(linkedTab);
  }, [linkedTab, navigation]);

  useChatStream();
  useActiveCallsSnapshot();
  const { user } = useAuth();
  const channelsQuery = useChannels();
  const { channels } = channelsQuery;
  const unreadCounts = useUnreadCounts();
  const { agentChats: listedAgentChats } = useAgentChats();
  const categories = useCategories();
  const agentFolders = useAgentFolders();
  const threads = useThreadsInbox(tab === "threads");
  const refetch = tab === "threads" ? threads.refetch : channelsQuery.refetch;
  const refresh = usePullRefresh(refetch);
  const agentsQuery = useAgents();
  const createCategory = useCreateCategory();
  const updateCategory = useUpdateCategory();
  const deleteCategory = useDeleteCategory();
  const createAgentFolder = useCreateAgentFolder();
  const renameAgentFolder = useRenameAgentFolder();
  const deleteAgentFolder = useDeleteAgentFolder();
  const setAgentChatFolder = useSetAgentChatFolder();
  const createAgentChat = useCreateAgentChat();
  const createDm = useCreateDm();
  const openSelfChat = useOpenSelfChat();

  const { available: callsAvailable, openPrejoin } = useCall();
  // A press on the live pill acts on the call rather than opening the channel and
  // leaving the user to find it again.
  const joinCallOn = useCallback(
    (channel: SerializedChannel) =>
      openPrejoin({ channelId: channel.id, channelName: channel.displayName }),
    [openPrejoin],
  );

  const folders = useMemo(() => agentFolders.data ?? [], [agentFolders.data]);
  const agentChats = useMemo(
    () => mergeAgentChats(channels, listedAgentChats),
    [channels, listedAgentChats],
  );
  const agentEmojiById = useMemo(
    () => new Map((agentsQuery.data ?? []).map((agent) => [agent.id, agent.avatarEmoji])),
    [agentsQuery.data],
  );
  const unread = useMemo(
    () =>
      [...channels.filter((channel) => !channel.isAgentDm), ...agentChats]
        .filter((channel) => channel.unreadCount > 0)
        .sort((a, b) => b.lastMessageAtSeconds - a.lastMessageAtSeconds),
    [channels, agentChats],
  );

  const items = useMemo<Item[]>(() => {
    if (tab === "threads") {
      return (threads.data ?? []).map((thread) => ({
        type: "thread",
        key: thread.rootMessageId,
        thread,
      }));
    }
    if (tab === "unread") {
      return unread.map((channel) => ({ type: "unread", key: `unread-${channel.id}`, channel }));
    }
    return buildChatSections({
      channels,
      agentChats,
      categories: categories.data ?? [],
      folders,
      collapsed,
    });
  }, [tab, threads.data, unread, channels, agentChats, categories.data, folders, collapsed]);

  const currentUserId = user?.id ?? "";
  const selfPeer = useMemo(() => {
    const ownName = user?.fullName || user?.username || "";
    return {
      name: selfConversationLabel(ownName),
      avatarName: ownName,
      avatarUrl: user?.avatarUrl || undefined,
    };
  }, [user?.fullName, user?.username, user?.avatarUrl]);
  const peerIds = useMemo(
    () => [
      ...new Set(channels.flatMap((channel) => conversationPeopleIds(channel, currentUserId))),
    ],
    [channels, currentUserId],
  );
  const presenceByUser = usePresences(peerIds);
  const directory = useDirectory(peerIds);
  const titleOf = (channel: SerializedChannel) =>
    conversationTitle(channel, currentUserId, (id) => directory.byId.get(id)?.name);
  const personOf = (channel: SerializedChannel) => {
    // No presence dot on the viewer's own row: it would only ever say "online".
    if (channel.isSelfDm) return { peer: selfPeer, presence: null };
    const title = titleOf(channel);
    const id = dmPeerId(channel, currentUserId);
    if (!id) return { title, peer: null, presence: null };
    const subject = directory.byId.get(id);
    return {
      title,
      peer: subject?.name ? { name: subject.name, avatarUrl: subject.avatarUrl } : null,
      presence: presenceByUser[id] ?? null,
    };
  };

  const selfDm = channels.find((channel) => channel.isSelfDm);
  const openOwnConversation = () => {
    if (selfDm) {
      setNewDmOpen(false);
      openChannel(selfDm.id);
      return;
    }
    openSelfChat.mutate(undefined, {
      onSuccess: (channelId) => {
        if (channelId) {
          setNewDmOpen(false);
          openChannel(channelId);
        }
      },
      onError: alertFailure("Could not open conversation", "Please try again."),
    });
  };

  const toggle = (section: string) =>
    setCollapsed((prev) => ({ ...prev, [section]: !prev[section] }));

  const add = (kind: SectionKind) => {
    if (kind === "agents") setNewAgentChatOpen(true);
    else setNewDmOpen(true);
  };

  const placeOfThread = (thread: SerializedThreadInboxItem) => {
    const channel = channels.find((candidate) => candidate.id === thread.channelId);
    if (channel?.channelType === "DIRECT" || channel?.channelType === "GROUP_DM") {
      return channel.isSelfDm ? selfPeer.name : titleOf(channel);
    }
    return `#${thread.channelName}`;
  };

  const renderItem = ({ item }: { item: Item }) => {
    switch (item.type) {
      case "section": {
        const { kind, category } = item;
        const addLabel = ADD_LABELS[kind];
        return (
          <SectionHeader
            title={item.title}
            count={item.count}
            collapsed={item.collapsed}
            onToggle={() => toggle(item.key)}
            onLongPress={category ? () => setManaged({ kind: "category", category }) : undefined}
            trailing={
              addLabel ? (
                <IconButton
                  icon={Plus}
                  iconSize={20}
                  tone="secondary"
                  label={addLabel}
                  onPress={() => add(kind)}
                />
              ) : undefined
            }
          />
        );
      }
      case "folder":
        return (
          <FolderRow
            folder={item.folder}
            count={item.count}
            collapsed={item.collapsed}
            onToggle={() => toggle(item.key)}
            onManage={() => setManaged({ kind: "folder", folder: item.folder })}
          />
        );
      case "channel": {
        const { channel, nested } = item;
        const row = (
          <ChannelRow
            channel={channel}
            {...personOf(channel)}
            agentEmoji={channel.agentId ? agentEmojiById.get(channel.agentId) : undefined}
            onPress={() => openChannel(channel.id)}
            onLongPress={channel.isAgentDm ? () => setMovedChat(channel) : undefined}
            onJoinCall={callsAvailable ? joinCallOn : undefined}
          />
        );
        return nested ? <View style={styles.nested}>{row}</View> : row;
      }
      case "self":
        return item.channel ? (
          <ChannelRow channel={item.channel} peer={selfPeer} onPress={openOwnConversation} />
        ) : (
          <ListRow
            leading={
              <Avatar
                name={selfPeer.avatarName}
                avatarUrl={selfPeer.avatarUrl}
                size={CHANNEL_GLYPH}
              />
            }
            title={selfPeer.name}
            separator={false}
            disabled={openSelfChat.isPending}
            onPress={openOwnConversation}
          />
        );
      case "empty":
        return <Note>{item.text}</Note>;
      case "start":
        return (
          <EmptyState
            icon={ChatTeardropText}
            title="No conversations yet"
            text="Create a channel, or look for one to join."
            action={{ label: "New channel", onPress: newChannel }}
            secondaryAction={{
              label: "Browse channels",
              onPress: () => router.push("/chat/browse"),
            }}
          />
        );
      case "archived":
        return <ArchivedChannels />;
      case "thread":
        return <ThreadRow thread={item.thread} place={placeOfThread(item.thread)} />;
      case "unread":
        return (
          <UnreadRow
            channel={item.channel}
            {...personOf(item.channel)}
            agentEmoji={item.channel.agentId ? agentEmojiById.get(item.channel.agentId) : undefined}
            onJoinCall={callsAvailable ? joinCallOn : undefined}
          />
        );
    }
  };

  const state =
    tab === "threads"
      ? failedWithoutData(threads)
        ? "error"
        : threads.isPending
          ? "loading"
          : "ready"
      : (channelsQuery.isError && channels.length === 0) ||
          (tab === "unread" && failedWithoutData(unreadCounts))
        ? "error"
        : (tab === "unread" && unreadCounts.isPending) ||
            (channelsQuery.isLoading && channels.length === 0) ||
            categories.isLoading
          ? "loading"
          : "ready";

  const closePrompt = () => setPrompt(null);
  const submitPrompt = (name: string) => {
    if (!prompt) return;
    const done = { onSuccess: closePrompt };
    switch (prompt.kind) {
      case "new-category":
        createCategory.mutate(name, done);
        return;
      case "new-folder":
        createAgentFolder.mutate(name, done);
        return;
      case "category":
        updateCategory.mutate({ categoryId: prompt.category.id, name }, done);
        return;
      case "folder":
        renameAgentFolder.mutate({ folderId: prompt.folder.id, name }, done);
    }
  };

  return (
    <Screen
      header={
        <ScreenHeader
          variant="root"
          title="Chat"
          actions={[
            {
              key: "new",
              label: "New",
              icon: HEADER_ICONS.add,
              menu: [
                {
                  items: [
                    {
                      key: "message",
                      label: "New message",
                      icon: HEADER_ICONS.compose,
                      onPress: () => setNewDmOpen(true),
                    },
                    {
                      key: "channel",
                      label: "New channel",
                      icon: HEADER_ICONS.channel,
                      onPress: newChannel,
                    },
                    {
                      key: "agent-chat",
                      label: "New agent chat",
                      icon: HEADER_ICONS.agent,
                      onPress: () => setNewAgentChatOpen(true),
                    },
                    {
                      key: "browse",
                      label: "Browse channels",
                      icon: HEADER_ICONS.search,
                      onPress: () => router.push("/chat/browse"),
                    },
                  ],
                },
                {
                  items: [
                    {
                      key: "category",
                      label: "New category",
                      icon: HEADER_ICONS.newFolder,
                      onPress: () => setPrompt({ kind: "new-category" }),
                    },
                    {
                      key: "folder",
                      label: "New agent folder",
                      icon: HEADER_ICONS.newFolder,
                      onPress: () => setPrompt({ kind: "new-folder" }),
                    },
                  ],
                },
              ],
            },
          ]}
          menu={[
            {
              items: [
                {
                  key: "calls",
                  label: "Call history",
                  icon: HEADER_ICONS.history,
                  onPress: () => router.push("/calls"),
                },
              ],
            },
          ]}
        />
      }
    >
      <ScreenList
        data={items}
        keyExtractor={(item) => item.key}
        renderItem={renderItem}
        controlRow={
          <ControlRow>
            <SegmentedControl
              items={[
                { value: "all", label: "All" },
                { value: "threads", label: "Threads" },
                { value: "unread", label: "Unread", count: unread.length || undefined },
              ]}
              value={tab}
              onChange={setTab}
              accessibilityLabel="Show"
            />
          </ControlRow>
        }
        state={state}
        loading={<LoadingState leading={tab === "all" ? "tile" : "person"} />}
        onRetry={() => void refetch()}
        empty={
          tab === "threads" ? (
            <EmptyState
              icon={ChatText}
              title="No threads yet"
              text="Threads you start or reply to are collected here."
            />
          ) : (
            <EmptyState
              icon={Checks}
              title="All caught up"
              text="Conversations with new messages show up here."
            />
          )
        }
        refresh={refresh}
      />

      <ActionSheet
        visible={!!managed}
        onClose={() => setManaged(null)}
        title={managed?.kind === "category" ? managed.category.name : (managed?.folder.name ?? "")}
        icon={FolderSimple}
        actions={[
          ...(managed?.kind === "category"
            ? [
                {
                  icon: HEADER_ICONS.channel,
                  label: "New channel",
                  onPress: () => router.push(`/chat/create?categoryId=${managed.category.id}`),
                },
              ]
            : []),
          {
            icon: HEADER_ICONS.rename,
            label: "Rename",
            onPress: () => setPrompt(managed),
          },
          {
            icon: HEADER_ICONS.trash,
            label: "Delete",
            isDanger: true,
            onPress: () => {
              if (managed?.kind === "category") {
                const { id, name } = managed.category;
                confirmDestructive({
                  title: "Delete category",
                  message: `"${name}" will be deleted. Its channels move back to the top level.`,
                  confirmLabel: "Delete category",
                  onConfirm: () => deleteCategory.mutate(id),
                });
              } else if (managed) {
                const { id, name } = managed.folder;
                confirmDestructive({
                  title: "Delete folder",
                  message: `"${name}" will be deleted. Its chats move back to Agent chats.`,
                  confirmLabel: "Delete folder",
                  onConfirm: () => deleteAgentFolder.mutate(id),
                });
              }
            },
          },
        ]}
      />

      <NamePromptSheet
        visible={!!prompt}
        icon={FolderPlus}
        {...promptTexts(prompt)}
        pending={
          createCategory.isPending ||
          updateCategory.isPending ||
          createAgentFolder.isPending ||
          renameAgentFolder.isPending
        }
        onClose={closePrompt}
        onSubmit={submitPrompt}
      />

      <MoveAgentChatSheet
        visible={!!movedChat}
        folders={folders}
        currentFolderId={movedChat?.agentFolderId ?? null}
        pending={setAgentChatFolder.isPending}
        onClose={() => setMovedChat(null)}
        onPick={(folderId) => {
          if (!movedChat) return;
          setAgentChatFolder.mutate(
            { channelId: movedChat.id, folderId },
            { onSuccess: () => setMovedChat(null) },
          );
        }}
        onNewFolder={() => {
          setMovedChat(null);
          setPrompt({ kind: "new-folder" });
        }}
      />

      <NewAgentChatSheet
        visible={newAgentChatOpen}
        pendingId={createAgentChat.isPending ? (createAgentChat.variables ?? null) : null}
        onClose={() => setNewAgentChatOpen(false)}
        onPick={(agentId) =>
          createAgentChat.mutate(agentId, {
            onSuccess: (channelId) => {
              setNewAgentChatOpen(false);
              if (channelId) openChannel(channelId);
            },
          })
        }
      />

      <NewDmSheet
        visible={newDmOpen}
        pending={createDm.isPending || openSelfChat.isPending}
        onClose={() => setNewDmOpen(false)}
        self={{
          id: currentUserId,
          kind: "USER",
          name: user?.fullName || user?.username || "",
          email: user?.email,
          avatarUrl: user?.avatarUrl,
        }}
        onCreate={(userIds) => {
          const recipients = userIds.filter((id) => id !== currentUserId);
          if (recipients.length === 0) {
            openOwnConversation();
            return;
          }
          createDm.mutate(recipients, {
            onSuccess: (res) => {
              setNewDmOpen(false);
              if (res.channel?.id) openChannel(res.channel.id);
            },
          });
        }}
      />
    </Screen>
  );
}

function promptTexts(prompt: Prompt | null): {
  title: string;
  cta: string;
  initialName?: string;
  placeholder: string;
} {
  switch (prompt?.kind) {
    case "new-folder":
      return { title: "New agent folder", cta: "Create", placeholder: "Folder name" };
    case "category":
      return {
        title: "Rename category",
        cta: "Rename",
        placeholder: "Category name",
        initialName: prompt.category.name,
      };
    case "folder":
      return {
        title: "Rename folder",
        cta: "Rename",
        placeholder: "Folder name",
        initialName: prompt.folder.name,
      };
    default:
      return { title: "New category", cta: "Create", placeholder: "Category name" };
  }
}

/** A folder nests inside its section, so it is a row and not another heading. */
function FolderRow({
  folder,
  count,
  collapsed,
  onToggle,
  onManage,
}: {
  folder: SerializedAgentFolder;
  count: number;
  collapsed: boolean;
  onToggle: () => void;
  onManage: () => void;
}) {
  return (
    <ListRow
      icon={FolderSimple}
      iconSlot={CHANNEL_GLYPH}
      title={folder.name}
      value={collapsed || count === 0 ? String(count) : undefined}
      separator={false}
      onPress={onToggle}
      onLongPress={onManage}
      onMore={onManage}
      accessibilityLabel={`Folder ${folder.name}, ${count} ${count === 1 ? "chat" : "chats"}`}
      accessibilityHint={collapsed ? "Shows the chats" : "Hides the chats"}
    />
  );
}

function ThreadRow({ thread, place }: { thread: SerializedThreadInboxItem; place: string }) {
  const newest = useLiveText(thread.latestReplyPreview ?? thread.rootPreview);
  const replies = `${thread.replyCount} ${thread.replyCount === 1 ? "reply" : "replies"}`;
  return (
    <ListRow
      leading={
        <Avatar
          name={thread.rootSenderName}
          avatarUrl={thread.rootSenderAvatarUrl ?? undefined}
          size={40}
        />
      }
      title={`${thread.rootSenderName} in ${place}`}
      subtitle={`${replies}. ${messagePreview(newest) || "Attachment"}`}
      meta={thread.activityLabel}
      unread={thread.hasUnread}
      onPress={() =>
        router.push(`/chat/thread/${thread.rootMessageId}?channelId=${thread.channelId}`)
      }
    />
  );
}

function UnreadRow({
  channel,
  ...row
}: Pick<
  React.ComponentProps<typeof ChannelRow>,
  "channel" | "title" | "peer" | "presence" | "agentEmoji" | "onJoinCall"
>) {
  const { organizationId } = useAuth();
  const queryClient = useQueryClient();
  // Only a conversation that was opened before has its messages here. The list itself carries none.
  const newest = queryClient.getQueryData<SerializedMessage[]>(
    messagesKey(organizationId, channel.id),
  )?.[0];
  const words = useLiveText(newest?.content ?? "");
  const count = `${channel.unreadCount} new ${channel.unreadCount === 1 ? "message" : "messages"}`;
  const subtitle =
    channel.mentionCount > 0
      ? `Mentions you, ${count}`
      : newest
        ? messagePreview(words) || count
        : count;
  return (
    <ChannelRow
      {...row}
      channel={channel}
      subtitle={subtitle}
      meta={formatCompactAge(channel.lastMessageAtSeconds)}
      onPress={() => openChannel(channel.id)}
    />
  );
}

/** Mounted with its section unfolded, so nothing is loaded before. */
function ArchivedChannels() {
  const T = useTheme();
  const { canManageChat } = useChatPermissions();
  const unarchive = useUnarchiveChannel();
  const offline = useOffline();
  const query = useArchivedChannels(true);
  const channels = query.data?.pages.flatMap((page) => page.channels) ?? [];

  if (query.isPending) {
    if (offline) return <OfflineLine style={styles.note} />;
    return (
      <View style={styles.note}>
        <ActivityIndicator size="small" color={T.textDim} style={styles.spinner} />
      </View>
    );
  }
  return (
    <>
      {channels.length === 0 && !query.isError ? <Note>No archived channels</Note> : null}
      {channels.map((channel) => (
        <ChannelRow
          key={channel.id}
          channel={channel}
          onPress={() => openChannel(channel.id)}
          action={
            canManageChat || channel.currentUserRole === "OWNER"
              ? {
                  icon: ArrowCounterClockwise,
                  label: `Restore ${channel.displayName}`,
                  disabled: unarchive.isPending && unarchive.variables === channel.id,
                  onPress: () => unarchive.mutate(channel.id),
                }
              : undefined
          }
        />
      ))}
      {query.isError ? (
        <RetryLine
          text="Archived channels could not be loaded"
          onRetry={() => void query.refetch()}
          busy={query.isFetching}
        />
      ) : query.hasNextPage ? (
        <NextPage loading={query.isFetchingNextPage} onMore={() => void query.fetchNextPage()} />
      ) : null}
    </>
  );
}

function Note({ children }: { children: string }) {
  return (
    <AppText variant="subhead" tone="secondary" style={styles.note}>
      {children}
    </AppText>
  );
}

const TEXT_START = GUTTER + CHANNEL_GLYPH + SPACE.md;

const styles = StyleSheet.create({
  nested: { paddingLeft: SPACE.xl },
  note: { paddingLeft: TEXT_START, paddingRight: GUTTER, paddingVertical: SPACE.sm },
  spinner: { alignSelf: "flex-start" },
});
