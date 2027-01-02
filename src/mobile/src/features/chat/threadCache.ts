import type { QueryClient } from "@tanstack/react-query";
import { isUnanswered } from "@core/api/appQueryClient";
import type { SerializedMessage, SerializedReaction } from "@features/chat/chatSerializer";
import { changeMessages } from "@features/chat/messageList";

const threadKey = (orgId: string, channelId: string) => ["chat", "thread", orgId, channelId];
const repliesKey = (orgId: string, channelId: string) => [
  "chat",
  "threadMessages",
  orgId,
  channelId,
];

/** Loads the root message, the reply count and the replies of a thread again while it is open. */
export function refreshThread(
  queryClient: QueryClient,
  orgId: string,
  channelId: string,
  rootId: string,
): void {
  void queryClient.invalidateQueries({ queryKey: [...threadKey(orgId, channelId), rootId] });
  void queryClient.invalidateQueries({ queryKey: [...repliesKey(orgId, channelId), rootId] });
}

export type ReactionChange = {
  messageId: string;
  emoji: string;
  userId: string;
  added: boolean;
};

/**
 * Shows a reaction in the threads that hold its message. The server sends the messages of a thread
 * without their reactions, so an open thread learns of them only through the event.
 */
export function applyThreadReaction(
  queryClient: QueryClient,
  orgId: string,
  channelId: string,
  change: ReactionChange,
  currentUserId: string,
): void {
  const react = (message: SerializedMessage) => ({
    ...message,
    reactions: changeReactions(message.reactions, change, currentUserId),
  });
  queryClient.setQueryData<{ rootMessage: SerializedMessage | null }>(
    [...threadKey(orgId, channelId), change.messageId],
    (thread) =>
      thread?.rootMessage ? { ...thread, rootMessage: react(thread.rootMessage) } : thread,
  );
  for (const { queryKey } of openLists(queryClient, orgId, channelId, change.messageId))
    changeMessages(queryClient, queryKey, (replies) =>
      replies?.map((reply) => (reply.id === change.messageId ? react(reply) : reply)),
    );
}

/** A person counts once, however often an event or the answer to a tap names them. */
export function changeReactions(
  reactions: SerializedReaction[],
  { emoji, userId, added }: ReactionChange,
  currentUserId: string,
): SerializedReaction[] {
  const isSelf = userId === currentUserId;
  const group = reactions.find((reaction) => reaction.emoji === emoji);
  // The names in a group are a preview, but the reader always knows of their own reaction.
  const counted = isSelf ? !!group?.currentUserReacted : !!group?.userIds.includes(userId);
  if (added) {
    if (counted) return reactions;
    if (!group)
      return [...reactions, { emoji, count: 1, currentUserReacted: isSelf, userIds: [userId] }];
  } else if (!group || (isSelf && !counted)) return reactions;
  const next = {
    ...group,
    count: group.count + (added ? 1 : -1),
    currentUserReacted: isSelf ? added : group.currentUserReacted,
    userIds: added
      ? [...group.userIds, userId]
      : group.userIds.filter((reactor) => reactor !== userId),
  };
  return reactions.flatMap((reaction) =>
    reaction !== group ? [reaction] : next.count > 0 ? [next] : [],
  );
}

/** Carries reactions over to messages the server sent without any. */
export function keepReactions(
  messages: SerializedMessage[],
  held: readonly SerializedMessage[],
): SerializedMessage[] {
  const known = new Map(held.map((message) => [message.id, message.reactions]));
  return messages.map((message) =>
    message.reactions.length ? message : { ...message, reactions: known.get(message.id) ?? [] },
  );
}

/** Takes a deleted reply out of its thread. The reply count comes from the server. */
export function removeReply(
  queryClient: QueryClient,
  orgId: string,
  channelId: string,
  messageId: string,
): void {
  for (const { queryKey } of openLists(queryClient, orgId, channelId, messageId)) {
    changeMessages(queryClient, queryKey, (replies) =>
      replies?.filter((reply) => reply.id !== messageId),
    );
    void queryClient.invalidateQueries({
      queryKey: [...threadKey(orgId, channelId), queryKey[4]],
    });
  }
  // The answer a thread still waits for may hold the message.
  void queryClient.invalidateQueries({
    queryKey: repliesKey(orgId, channelId),
    predicate: isUnanswered,
  });
}

/** The threads that show a message among their replies. */
function openLists(queryClient: QueryClient, orgId: string, channelId: string, messageId: string) {
  return queryClient.getQueryCache().findAll({
    queryKey: repliesKey(orgId, channelId),
    predicate: ({ state }) =>
      !!(state.data as SerializedMessage[] | undefined)?.some((reply) => reply.id === messageId),
  });
}
