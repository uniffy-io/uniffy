import React from "react";
import { router, useNavigation } from "expo-router";
import { memorySubjectForChannel } from "@features/agents/memorySerializer";
import { useAgents } from "@features/agents/useAgents";
import type { SerializedChannel } from "@features/chat/chatSerializer";
import { ChannelDetailsSheet } from "@features/chat/components/ChannelDetailsSheet";
import { useCategories, useChannelMembers } from "@features/chat/useChat";
import {
  useAddMembers,
  useArchiveChannel,
  useDeleteChannel,
  useLeaveChannel,
  useMoveChannelToCategory,
  useRemoveMembers,
  useRenameAgentChat,
  useUpdateChannel,
  useUpdateChannelMember,
} from "@features/chat/useChatMutations";
import { useModeratesChannel } from "@features/chat/useChatPermissions";

type ConversationDetailsProps = {
  visible: boolean;
  channel: SerializedChannel;
  title: string;
  currentUserId: string;
  onClose: () => void;
  onShowAgentContext: (agentId: string) => void;
};

/** The details sheet of an open conversation with everything it can change. */
export function ConversationDetails({
  visible,
  channel,
  title,
  currentUserId,
  onClose,
  onShowAgentContext,
}: ConversationDetailsProps) {
  const navigation = useNavigation();
  const channelId = channel.id;
  const membersQuery = useChannelMembers(channelId);
  const categoriesQuery = useCategories();
  const agentsQuery = useAgents();
  const updateChannel = useUpdateChannel(channelId);
  const renameAgentChat = useRenameAgentChat(channelId);
  const archiveChannel = useArchiveChannel();
  const deleteChannel = useDeleteChannel();
  const addMembers = useAddMembers(channelId);
  const removeMembers = useRemoveMembers(channelId);
  const updateChannelMember = useUpdateChannelMember(channelId);
  const moveChannelToCategory = useMoveChannelToCategory();
  const leaveChannel = useLeaveChannel();
  const moderates = useModeratesChannel(channel);

  // Channel memory only exists where an agent can act, so the entry point
  // follows agent membership rather than showing on every conversation.
  const hasAgentMemory =
    channel.isAgentDm || !!membersQuery.data?.some((member) => member.subjectType === "AGENT");

  return (
    <ChannelDetailsSheet
      visible={visible}
      channel={channel}
      title={title}
      members={membersQuery}
      categories={categoriesQuery}
      currentUserId={currentUserId}
      agents={agentsQuery}
      onClose={onClose}
      onRename={(name) =>
        channel.isAgentDm ? renameAgentChat.mutate(name) : updateChannel.mutate({ name })
      }
      onSetNotificationLevel={(level) =>
        updateChannelMember.mutate({ userId: currentUserId, notificationLevel: level })
      }
      onMute={(untilSeconds) =>
        updateChannelMember.mutate({
          userId: currentUserId,
          isMuted: true,
          mutedUntilSeconds: untilSeconds ?? undefined,
        })
      }
      onUnmute={() => updateChannelMember.mutate({ userId: currentUserId, isMuted: false })}
      onAddMembers={(subjects) => addMembers.mutate(subjects)}
      onRemoveMember={(subject) => removeMembers.mutate([subject])}
      onShowAgentContext={(agentId) => {
        onClose();
        onShowAgentContext(agentId);
      }}
      onShowCallHistory={
        channel.isAgentDm || channel.isSelfDm
          ? undefined
          : () => {
              onClose();
              router.push(`/calls?channelId=${channelId}`);
            }
      }
      memorySubject={hasAgentMemory ? memorySubjectForChannel(channel, channelId) : undefined}
      isMemoryModerator={moderates}
      onMoveToCategory={(categoryId) => moveChannelToCategory.mutate({ channelId, categoryId })}
      onArchive={() => {
        onClose();
        archiveChannel.mutate(channelId, { onSuccess: () => navigation.goBack() });
      }}
      onDelete={() => {
        onClose();
        deleteChannel.mutate(channelId, { onSuccess: () => navigation.goBack() });
      }}
      onLeave={() => {
        onClose();
        leaveChannel.mutate(channelId, { onSuccess: () => navigation.goBack() });
      }}
    />
  );
}
