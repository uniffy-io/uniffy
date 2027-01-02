import { useCallback, useMemo } from "react";
import { useDirectory } from "@shared/directory/useDirectory";
import { usePresences } from "@shared/presence/usePresence";
import { useAuth } from "@core/providers/AuthContext";
import {
  dmPeerId,
  resolveChannelTitle,
  selfConversationLabel,
  type SerializedChannel,
  type SerializedMessage,
  type SerializedReaction,
} from "@features/chat/chatSerializer";
import { useChannelMembers } from "@features/chat/useChat";

const PRESENCE_LABELS: Record<string, string> = {
  online: "Active",
  away: "Away",
  dnd: "Do not disturb",
  offline: "Offline",
};

/** The names, pictures and presence an open conversation shows. */
export function useConversationPeople(
  channelId: string,
  channel: SerializedChannel | undefined,
  messages: SerializedMessage[],
  reactorsTarget: SerializedReaction | null,
) {
  const { user } = useAuth();
  const membersQuery = useChannelMembers(channelId);
  const peerId = channel ? dmPeerId(channel, user?.id ?? "") : null;
  // An agent context reset stamps a user id but not always a name.
  const namedIds = useMemo(() => {
    const inMessages = messages.flatMap(({ metadata, replyParticipantIds }) => [
      ...(metadata["reset_by_name"] ? [] : (metadata["reset_by_user_id"] ?? [])),
      ...(replyParticipantIds ?? []),
    ]);
    return [
      ...new Set([...(peerId ? [peerId] : []), ...inMessages, ...(reactorsTarget?.userIds ?? [])]),
    ];
  }, [peerId, messages, reactorsTarget]);
  const directory = useDirectory(namedIds);

  const resolveUserName = useCallback(
    (userId: string) => {
      if (!userId) return undefined;
      if (userId === user?.id) return "you";
      return (
        directory.byId.get(userId)?.name ??
        membersQuery.data?.find((m) => m.subjectId === userId)?.displayName
      );
    },
    [user?.id, directory.byId, membersQuery.data],
  );

  const resolvePerson = useCallback(
    (userId: string) => {
      const subject = directory.byId.get(userId);
      return subject
        ? { id: userId, name: subject.name, avatarUrl: subject.avatarUrl ?? undefined }
        : undefined;
    },
    [directory.byId],
  );

  const shownPeopleIds = useMemo(
    () => [
      ...new Set([
        ...(peerId ? [peerId] : []),
        ...messages.filter((m) => m.senderType === "USER").map((m) => m.senderId),
      ]),
    ],
    [peerId, messages],
  );
  const presenceByUser = usePresences(shownPeopleIds);
  const peerPresence = (peerId && presenceByUser[peerId]) || null;

  const dmPeer = useMemo(() => {
    if (!channel) return null;
    if (channel.isSelfDm) {
      const ownName = user?.fullName || user?.username || "";
      return {
        name: selfConversationLabel(ownName),
        avatarName: ownName,
        avatarUrl: user?.avatarUrl || undefined,
      };
    }
    if (!peerId) return null;
    const member = membersQuery.data?.find((m) => m.subjectId === peerId);
    const subject = directory.byId.get(peerId);
    const name = member?.displayName || subject?.name || "";
    if (!name) return null;
    return {
      name,
      avatarName: name,
      avatarUrl: member?.avatarUrl ?? subject?.avatarUrl ?? undefined,
    };
  }, [
    channel,
    peerId,
    membersQuery.data,
    directory.byId,
    user?.fullName,
    user?.username,
    user?.avatarUrl,
  ]);

  const title = useMemo(() => {
    if (!channel) return "Chat";
    if (dmPeer) return dmPeer.name;
    return resolveChannelTitle(channel, membersQuery.data, user?.id ?? "");
  }, [channel, dmPeer, membersQuery.data, user?.id]);

  const subtitle = !channel
    ? undefined
    : channel.isSelfDm
      ? "Only you"
      : channel.isAgentDm
        ? "Agent"
        : peerId
          ? // An empty line until the status is known, so the name does not move.
            peerPresence
            ? PRESENCE_LABELS[peerPresence]
            : "\u00a0"
          : `${channel.memberCount} ${channel.memberCount === 1 ? "member" : "members"}`;

  return {
    members: membersQuery.data,
    dmPeer,
    peerPresence,
    presenceByUser,
    title,
    subtitle,
    resolveUserName,
    resolvePerson,
  };
}
