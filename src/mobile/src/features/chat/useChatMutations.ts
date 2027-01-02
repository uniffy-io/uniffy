import { Alert } from "react-native";
import { failedOffline } from "@core/api/offline";
import { getAuthGeneration } from "@core/auth/sessionEvents";
import { changeMessages, hasHistory } from "@features/chat/messageList";
import { localSend, mergeSendRows } from "@features/chat/sendState";
import {
  clearPendingSends,
  forgetPendingSend,
  pendingSends,
  resumePendingSends,
} from "@features/chat/pendingSends";
import { deliverSend } from "@features/chat/sendDelivery";
import { applyThreadReaction } from "@features/chat/threadCache";
import { randomUUID } from "expo-crypto";
import type { UnreadMap } from "@features/chat/unreadCounts";
import { useMutation, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { AgentConfirmationDecision } from "@uniffy/proto/chat/v1/chat_pb";
import { SubjectType } from "@uniffy/proto/common/v1/common_pb";
import { useAuth } from "@core/providers/AuthContext";
import { alertFailure } from "@shared/lib/alertFailure";
import { chatApi } from "@features/chat/chatApi";
import {
  channelTypeToProto,
  notificationLevelToProto,
  messageToPlain,
  type ChannelType,
  type NotificationLevel,
} from "@features/chat/chatSerializer";

export function messagesKey(orgId: string | null, channelId: string) {
  return ["chat", "messages", orgId, channelId];
}

export function agentFoldersKey(orgId: string | null) {
  return ["chat", "agentFolders", orgId];
}

type ComposedSend = {
  clientMessageId?: string;
  /** The field the message left, for as long as this phone did not store it. */
  composer?: {
    onStored: () => void;
    /** False when the field is gone, and the message stays in the list as a failed one. */
    giveBack: () => boolean;
  };
};

const tellNotStored = alertFailure(
  "Message not sent",
  "This phone could not store it. The text is back in the field.",
);

function noteStored(args: ComposedSend, clientMessageId: string): void {
  args.clientMessageId = clientMessageId;
  args.composer?.onStored();
  args.composer = undefined;
}

/** Whether the message is back in its field, where the person can send it again. */
function wentBack({ composer }: ComposedSend, error: unknown): boolean {
  if (!composer?.giveBack()) return false;
  tellNotStored(error);
  return true;
}

export function useSendMessage(channelId: string) {
  const { organizationId, user } = useAuth();
  const queryClient = useQueryClient();
  const key = messagesKey(organizationId, channelId);

  return useMutation({
    // Without a network the message is stored and waits as a failed one, until the stream is back.
    networkMode: "always",
    mutationFn: (
      args: ComposedSend & {
        content: string;
        attachmentFileIds?: string[];
        replyToId?: string;
      },
    ) => {
      args.clientMessageId ??= randomUUID();
      const { composer: _composer, ...request } = args;
      return deliverSend(user!.id, organizationId!, { ...request, channelId }, (pending) => {
        noteStored(args, pending.request.clientMessageId);
        changeMessages(queryClient, key, (old) =>
          mergeSendRows(old ?? [], [
            localSend(pending.request, user!.id, false, user?.fullName || user?.username),
          ]),
        );
      });
    },
    onMutate: async () => {
      const generation = getAuthGeneration();
      // A first read goes on. It brings the history and keeps the rows written in the meantime.
      if (hasHistory(queryClient, key)) await queryClient.cancelQueries({ queryKey: key });
      return { generation };
    },
    // A failed send keeps its text on screen, flagged for retry or discard;
    // without this the composer has already been cleared and the message is gone.
    onError: (error, args, context) => {
      if (context?.generation !== getAuthGeneration() || wentBack(args, error)) return;
      const failed = localSend(
        { ...args, channelId },
        user?.id ?? "",
        true,
        user?.fullName || user?.username,
      );
      changeMessages(queryClient, key, (old) => mergeSendRows(old ?? [], [failed]));
    },
    // The live stream echoes the same message, so it may already be here.
    onSuccess: (res, _args, context) => {
      if (context?.generation !== getAuthGeneration()) return;
      const real = res.message ? messageToPlain(res.message) : null;
      if (!real) return;
      changeMessages(queryClient, key, (old) =>
        old?.some((row) => row.id === real.id) ? old : mergeSendRows(old ?? [], [real]),
      );
    },
    // A first read that failed before the send is asked for again.
    onSettled: (_res, _err, _args, context) => {
      if (context?.generation === getAuthGeneration() && !hasHistory(queryClient, key))
        void queryClient.invalidateQueries({ queryKey: key });
    },
  });
}

/** Gives up every unsent message of a user who stays signed in, on screen too. */
export async function discardPendingSends(userId: string, queryClient: QueryClient): Promise<void> {
  try {
    await clearPendingSends(userId);
  } finally {
    resumePendingSends(userId);
  }
  const lists = queryClient.getQueriesData({
    predicate: ({ queryKey: [domain, list] }) =>
      domain === "chat" && (list === "messages" || list === "threadMessages"),
  });
  for (const [key, rows] of lists)
    // A part around the first unread message is kept as pages and holds no unsent ones.
    if (Array.isArray(rows))
      changeMessages(queryClient, key, (sent) =>
        sent?.filter((row) => row.metadata.optimistic !== "1"),
      );
}

/** Remove a failed optimistic message from the cache (discard, or clear before retry). */
export function useDiscardFailedMessage(channelId: string, rootId?: string) {
  const { organizationId, user } = useAuth();
  const queryClient = useQueryClient();
  const key = messagesKey(organizationId, channelId);
  const targetKey = rootId ? ["chat", "threadMessages", organizationId, channelId, rootId] : key;
  const discard = useMutation({
    networkMode: "always",
    mutationFn: async (messageId: string) => {
      const record = (await pendingSends(user!.id, organizationId!)).find(
        (row) => `optimistic-${row.request.clientMessageId}` === messageId,
      );
      if (record) await forgetPendingSend(record);
      return messageId;
    },
    onError: alertFailure("Could not discard", "The message is still here."),
    onSuccess: (messageId) =>
      changeMessages(queryClient, targetKey, (old) =>
        (old ?? []).filter((row) => row.id !== messageId),
      ),
  });
  return discard.mutate;
}

export function useRetryFailedMessage() {
  const { organizationId, user } = useAuth();
  const client = useQueryClient();
  return useMutation({
    networkMode: "always",
    onError: (error) =>
      failedOffline(error)
        ? Alert.alert("Message not sent", "It goes out when you are online.")
        : alertFailure("Message not sent", "It stays here, so you can send it again.")(error),
    mutationFn: async (messageId: string) => {
      const generation = getAuthGeneration();
      const record = (await pendingSends(user!.id, organizationId!)).find(
        (row) => `optimistic-${row.request.clientMessageId}` === messageId,
      );
      if (!record || generation !== getAuthGeneration()) return;
      const request = record.request;
      const key = request.rootId
        ? ["chat", "threadMessages", organizationId, request.channelId, request.rootId]
        : messagesKey(organizationId, request.channelId);
      const response = await deliverSend(user!.id, organizationId!, request);
      if (generation === getAuthGeneration() && response.message)
        changeMessages(client, key, (old) =>
          mergeSendRows(old ?? [], [messageToPlain(response.message!)]),
        );
    },
  });
}

export function useDeleteMessage(channelId: string) {
  const { organizationId } = useAuth();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (messageId: string) =>
      chatApi.deleteMessage({ organizationId: organizationId!, channelId, messageId }),
    onError: alertFailure("Could not delete", "The message was not deleted."),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: messagesKey(organizationId, channelId) });
    },
  });
}

export function useToggleReaction(channelId: string) {
  const { organizationId, user } = useAuth();
  const queryClient = useQueryClient();

  return useMutation({
    networkMode: "online",
    mutationFn: async (args: { messageId: string; emoji: string; add: boolean }) => {
      if (args.add) {
        await chatApi.addReaction({
          organizationId: organizationId!,
          channelId,
          messageId: args.messageId,
          emoji: args.emoji,
        });
      } else {
        await chatApi.removeReaction({
          organizationId: organizationId!,
          channelId,
          messageId: args.messageId,
          emoji: args.emoji,
        });
      }
    },
    onError: alertFailure("Could not react", "The reaction was not saved."),
    onSuccess: (_result, { messageId, emoji, add }) => {
      queryClient.invalidateQueries({ queryKey: messagesKey(organizationId, channelId) });
      if (organizationId && user)
        applyThreadReaction(
          queryClient,
          organizationId,
          channelId,
          { messageId, emoji, userId: user.id, added: add },
          user.id,
        );
    },
  });
}

export function useEditMessage(channelId: string) {
  const { organizationId } = useAuth();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (args: { messageId: string; content: string }) =>
      chatApi.updateMessage({
        organizationId: organizationId!,
        channelId,
        messageId: args.messageId,
        content: args.content,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: messagesKey(organizationId, channelId) });
    },
  });
}

export function usePinMessage(channelId: string) {
  const { organizationId } = useAuth();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (args: { messageId: string; pin: boolean }) => {
      if (args.pin) {
        await chatApi.pinMessage({
          organizationId: organizationId!,
          channelId,
          messageId: args.messageId,
        });
      } else {
        await chatApi.unpinMessage({
          organizationId: organizationId!,
          channelId,
          messageId: args.messageId,
        });
      }
    },
    onError: alertFailure("Could not change the pin", "The pinned messages stayed as they were."),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: messagesKey(organizationId, channelId) });
      queryClient.invalidateQueries({ queryKey: ["chat", "pinned", organizationId, channelId] });
    },
  });
}

export function useSendThreadReply(channelId: string, rootMessageId: string) {
  const { organizationId, user } = useAuth();
  const queryClient = useQueryClient();

  return useMutation({
    networkMode: "always",
    mutationFn: (
      args: ComposedSend & {
        content: string;
        attachmentFileIds?: string[];
        alsoSendToChannel?: boolean;
      },
    ) => {
      args.clientMessageId ??= randomUUID();
      const { composer: _composer, ...request } = args;
      return deliverSend(
        user!.id,
        organizationId!,
        { ...request, channelId, rootId: rootMessageId },
        (pending) => {
          noteStored(args, pending.request.clientMessageId);
          changeMessages(
            queryClient,
            ["chat", "threadMessages", organizationId, channelId, rootMessageId],
            (old) => mergeSendRows(old ?? [], [localSend(pending.request, user!.id, false)]),
          );
        },
      );
    },
    onMutate: () => ({ generation: getAuthGeneration() }),
    onError: (error, args, context) => {
      if (context?.generation !== getAuthGeneration() || wentBack(args, error)) return;
      const key = ["chat", "threadMessages", organizationId, channelId, rootMessageId];
      changeMessages(queryClient, key, (old) =>
        mergeSendRows(old ?? [], [
          localSend({ ...args, channelId, rootId: rootMessageId }, user!.id, true),
        ]),
      );
    },
    onSuccess: (response, _args, context) => {
      if (context?.generation !== getAuthGeneration()) return;
      if (response.message)
        changeMessages(
          queryClient,
          ["chat", "threadMessages", organizationId, channelId, rootMessageId],
          (old) => mergeSendRows(old ?? [], [messageToPlain(response.message!)]),
        );
      queryClient.invalidateQueries({
        queryKey: ["chat", "threadMessages", organizationId, channelId, rootMessageId],
      });
      queryClient.invalidateQueries({
        queryKey: ["chat", "thread", organizationId, channelId, rootMessageId],
      });
      queryClient.invalidateQueries({ queryKey: ["chat", "threads", organizationId] });
      // The root message's reply count lives in the channel list too.
      queryClient.invalidateQueries({ queryKey: messagesKey(organizationId, channelId) });
    },
  });
}

export function useMarkThreadRead() {
  const { organizationId } = useAuth();
  const queryClient = useQueryClient();

  return useMutation({
    networkMode: "online",
    mutationFn: (rootMessageId: string) =>
      chatApi.markThreadRead({ organizationId: organizationId!, rootMessageId }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["chat", "threads", organizationId] });
    },
  });
}

export function useRespondToAgentConfirmation(channelId: string) {
  const { organizationId } = useAuth();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (args: { messageId: string; requestId: string; approve: boolean }) =>
      chatApi.respondToAgentConfirmation({
        organizationId: organizationId!,
        channelId,
        messageId: args.messageId,
        requestId: args.requestId,
        decision: args.approve ? AgentConfirmationDecision.APPROVE : AgentConfirmationDecision.DENY,
      }),
    onError: alertFailure("Could not answer", "The agent did not get your answer."),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["chat", "approvals", organizationId, channelId] });
      queryClient.invalidateQueries({ queryKey: messagesKey(organizationId, channelId) });
    },
  });
}

export function useMarkChannelRead(channelId: string) {
  const { organizationId } = useAuth();
  const queryClient = useQueryClient();

  return useMutation({
    networkMode: "online",
    mutationFn: (lastReadMessageId: string) =>
      chatApi.markChannelRead({
        organizationId: organizationId!,
        channelId,
        lastReadMessageId,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["chat", "unread", organizationId] });
    },
  });
}

export function useMarkChannelUnread(channelId: string) {
  const { organizationId } = useAuth();
  const queryClient = useQueryClient();

  return useMutation({
    networkMode: "online",
    mutationFn: (messageId: string) =>
      chatApi.markChannelUnread({
        organizationId: organizationId!,
        channelId,
        messageId,
      }),
    onError: alertFailure("Could not mark as unread", "The conversation stayed as it was."),
    onSuccess: (res) => {
      queryClient.setQueryData<UnreadMap>(
        ["chat", "unread", organizationId],
        (prev) =>
          prev && {
            ...prev,
            [channelId]: {
              ...prev[channelId],
              unread: res.unreadCount,
              mentions: res.mentionCount,
              lastReadMessageId: res.lastReadMessageId,
              firstUnreadMessageId: res.firstUnreadMessageId,
            },
          },
      );
    },
  });
}

export function useCreateChannel() {
  const { organizationId } = useAuth();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (args: {
      name: string;
      channelType: ChannelType;
      description?: string;
      memberIds?: string[];
      categoryId?: string;
    }) =>
      chatApi.createChannel({
        organizationId: organizationId!,
        name: args.name,
        channelType: channelTypeToProto(args.channelType),
        description: args.description,
        memberIds: args.memberIds ?? [],
        categoryId: args.categoryId,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["chat", "channels", organizationId] });
    },
  });
}

export function useCreateDm() {
  const { organizationId } = useAuth();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (memberIds: string[]) =>
      chatApi.createChannel({
        organizationId: organizationId!,
        name: "",
        channelType: channelTypeToProto(memberIds.length > 1 ? "GROUP_DM" : "DIRECT"),
        memberIds,
      }),
    onError: alertFailure("Could not start the conversation", "The conversation was not created."),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["chat", "channels", organizationId] });
    },
  });
}

/** Find or create the viewer's own conversation; resolves to its channel id. */
export function useOpenSelfChat() {
  const { organizationId } = useAuth();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (): Promise<string> => {
      const res = await chatApi.openSelfChat({ organizationId: organizationId! });
      return res.channel?.id ?? "";
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["chat", "channels", organizationId] });
    },
  });
}

export function useCreateCategory() {
  const { organizationId } = useAuth();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (name: string) => chatApi.createCategory({ organizationId: organizationId!, name }),
    onError: alertFailure("Could not create the category", "The category was not created."),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["chat", "categories", organizationId] });
    },
  });
}

function useAgentFolderMutation<TArgs>(
  mutationFn: (args: TArgs) => Promise<unknown>,
  { failure, touchesChannels = false }: { failure: string; touchesChannels?: boolean },
) {
  const { organizationId } = useAuth();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn,
    onError: alertFailure("Could not save", failure),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: agentFoldersKey(organizationId) });
      if (touchesChannels) {
        queryClient.invalidateQueries({ queryKey: ["chat", "channels", organizationId] });
        queryClient.invalidateQueries({ queryKey: ["chat", "agentChats", organizationId] });
      }
    },
  });
}

export function useCreateAgentFolder() {
  const { organizationId } = useAuth();
  return useAgentFolderMutation(
    (name: string) => chatApi.createAgentFolder({ organizationId: organizationId!, name }),
    { failure: "The folder was not created." },
  );
}

export function useRenameAgentFolder() {
  const { organizationId } = useAuth();
  return useAgentFolderMutation(
    (args: { folderId: string; name: string }) =>
      chatApi.renameAgentFolder({ organizationId: organizationId!, ...args }),
    { failure: "The folder kept its name." },
  );
}

/** The chats inside are kept; they move back to the unfiled root. */
export function useDeleteAgentFolder() {
  const { organizationId } = useAuth();
  return useAgentFolderMutation(
    (folderId: string) => chatApi.deleteAgentFolder({ organizationId: organizationId!, folderId }),
    { failure: "The folder was not deleted.", touchesChannels: true },
  );
}

export function useSetAgentChatFolder() {
  const { organizationId } = useAuth();
  return useAgentFolderMutation(
    (args: { channelId: string; folderId?: string }) =>
      chatApi.setAgentChatFolder({ organizationId: organizationId!, ...args }),
    { failure: "The chat stayed where it was.", touchesChannels: true },
  );
}

export function useJoinChannel() {
  const { organizationId } = useAuth();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (channelId: string) =>
      chatApi.joinChannel({ organizationId: organizationId!, channelId }),
    onError: alertFailure("Could not join", "You did not join the channel."),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["chat", "channels", organizationId] });
      queryClient.invalidateQueries({ queryKey: ["chat", "browse", organizationId] });
    },
  });
}

export function useLeaveChannel() {
  const { organizationId } = useAuth();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (channelId: string) =>
      chatApi.leaveChannel({ organizationId: organizationId!, channelId }),
    onError: alertFailure("Could not leave", "You are still in the channel."),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["chat", "channels", organizationId] });
    },
  });
}

export function useUpdateChannel(channelId: string) {
  const { organizationId } = useAuth();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (args: { name?: string; description?: string }) =>
      chatApi.updateChannel({
        organizationId: organizationId!,
        channelId,
        name: args.name,
        description: args.description,
      }),
    onError: alertFailure("Could not save", "The channel was not changed."),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["chat", "channel", organizationId, channelId] });
      queryClient.invalidateQueries({ queryKey: ["chat", "channels", organizationId] });
    },
  });
}

/** Agent DMs are renamed via custom_name, not the channel's own name field. */
export function useRenameAgentChat(channelId: string) {
  const { organizationId } = useAuth();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (customName: string) =>
      chatApi.renameAgentChat({
        organizationId: organizationId!,
        channelId,
        customName,
      }),
    onError: alertFailure("Could not rename", "The chat kept its name."),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["chat", "channel", organizationId, channelId] });
      queryClient.invalidateQueries({ queryKey: ["chat", "channels", organizationId] });
      queryClient.invalidateQueries({ queryKey: ["chat", "agentChats", organizationId] });
    },
  });
}

export function useArchiveChannel() {
  const { organizationId } = useAuth();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (channelId: string) =>
      chatApi.archiveChannel({ organizationId: organizationId!, channelId }),
    onError: alertFailure("Could not archive", "The channel was not archived."),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["chat", "channels", organizationId] });
      queryClient.invalidateQueries({ queryKey: ["chat", "archived-channels", organizationId] });
    },
  });
}

export function useUnarchiveChannel() {
  const { organizationId } = useAuth();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (channelId: string) =>
      chatApi.unarchiveChannel({ organizationId: organizationId!, channelId }),
    onError: alertFailure("Could not restore", "The channel is still archived."),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["chat", "channels", organizationId] });
      queryClient.invalidateQueries({ queryKey: ["chat", "archived-channels", organizationId] });
    },
  });
}

export function useDeleteChannel() {
  const { organizationId } = useAuth();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (channelId: string) =>
      chatApi.deleteChannel({ organizationId: organizationId!, channelId }),
    onError: alertFailure("Could not delete", "The channel was not deleted."),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["chat", "channels", organizationId] });
    },
  });
}

export type ChatMemberSubject = { kind: "USER" | "AGENT"; id: string };

function toProtoSubjects(subjects: ChatMemberSubject[]) {
  return subjects.map((s) => ({
    type: s.kind === "AGENT" ? SubjectType.AGENT : SubjectType.USER,
    id: s.id,
  }));
}

export function useAddMembers(channelId: string) {
  const { organizationId } = useAuth();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (subjects: ChatMemberSubject[]) =>
      chatApi.addMembers({
        organizationId: organizationId!,
        channelId,
        subjects: toProtoSubjects(subjects),
      }),
    onError: alertFailure("Could not add members", "Nobody was added."),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["chat", "members", organizationId, channelId] });
      queryClient.invalidateQueries({ queryKey: ["chat", "channel", organizationId, channelId] });
    },
  });
}

export function useRemoveMembers(channelId: string) {
  const { organizationId } = useAuth();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (subjects: ChatMemberSubject[]) =>
      chatApi.removeMembers({
        organizationId: organizationId!,
        channelId,
        subjects: toProtoSubjects(subjects),
      }),
    onError: alertFailure("Could not remove", "Nobody was removed."),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["chat", "members", organizationId, channelId] });
      queryClient.invalidateQueries({ queryKey: ["chat", "channel", organizationId, channelId] });
    },
  });
}

export function useUpdateChannelMember(channelId: string) {
  const { organizationId } = useAuth();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (args: {
      userId: string;
      isMuted?: boolean;
      notificationLevel?: NotificationLevel;
      mutedUntilSeconds?: number;
    }) =>
      chatApi.updateChannelMember({
        organizationId: organizationId!,
        channelId,
        userId: args.userId,
        isMuted: args.isMuted,
        notificationLevel:
          args.notificationLevel !== undefined
            ? notificationLevelToProto(args.notificationLevel)
            : undefined,
        mutedUntil:
          args.mutedUntilSeconds !== undefined
            ? { seconds: BigInt(args.mutedUntilSeconds), nanos: 0 }
            : undefined,
      }),
    onError: alertFailure("Could not save", "Your notification setting was not changed."),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["chat", "members", organizationId, channelId] });
      queryClient.invalidateQueries({ queryKey: ["chat", "unread", organizationId] });
    },
  });
}

export function useUpdateCategory() {
  const { organizationId } = useAuth();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (args: { categoryId: string; name: string }) =>
      chatApi.updateCategory({
        organizationId: organizationId!,
        categoryId: args.categoryId,
        name: args.name,
      }),
    onError: alertFailure("Could not rename", "The category kept its name."),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["chat", "categories", organizationId] });
    },
  });
}

export function useDeleteCategory() {
  const { organizationId } = useAuth();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (categoryId: string) =>
      chatApi.deleteCategory({ organizationId: organizationId!, categoryId }),
    onError: alertFailure("Could not delete", "The category was not deleted."),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["chat", "categories", organizationId] });
      queryClient.invalidateQueries({ queryKey: ["chat", "channels", organizationId] });
    },
  });
}

export function useMoveChannelToCategory() {
  const { organizationId } = useAuth();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (args: { channelId: string; categoryId?: string }) =>
      chatApi.moveChannelToCategory({
        organizationId: organizationId!,
        channelId: args.channelId,
        categoryId: args.categoryId,
      }),
    onError: alertFailure("Could not move", "The channel stayed where it was."),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["chat", "channels", organizationId] });
      queryClient.invalidateQueries({ queryKey: ["chat", "categories", organizationId] });
    },
  });
}
