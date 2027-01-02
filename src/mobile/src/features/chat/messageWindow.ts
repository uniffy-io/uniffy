const PAGE_SIZE = 50;
// So few that the list draws the target together with its first rows.
const LANDING_SIZE = 20;

/** How many messages one read asks for. The first one of a visit has its target in the middle. */
export function messageWindowSize({ aroundId }: MessageWindowCursor): number {
  return aroundId ? LANDING_SIZE : PAGE_SIZE;
}

export type MessageWindowCursor = { aroundId?: string; beforeId?: string; afterId?: string };
type MessagePage<Message> = { messages: Message[]; hasMore: boolean };

export type WindowChoice = { key: string; windowed: boolean };

/**
 * Whether a visit shows the part around its first unread message in place of the newest page. The
 * choice only ever moves to the newest page, so no later answer takes that list from the reader.
 */
export function chooseWindow(
  current: WindowChoice | null,
  entry: { key: string; target: string | null; ready: boolean },
  head: { isLoading: boolean; data: readonly { id: string }[] },
): WindowChoice | null {
  const chosen = current?.key === entry.key ? current : null;
  if (!entry.ready || head.isLoading || chosen?.windowed === false) return current;
  const windowed = !!entry.target && !head.data.some((message) => message.id === entry.target);
  return chosen?.windowed === windowed ? chosen : { key: entry.key, windowed };
}

export function messageWindowOptions<Message extends { id: string }>(
  organizationId: string,
  channelId: string,
  entryKey: string,
  target: string,
  fetchPage: (cursor: MessageWindowCursor, signal: AbortSignal) => Promise<MessagePage<Message>>,
) {
  return {
    maxPages: 10,
    queryKey: ["chat", "messages", organizationId, channelId, "window", entryKey, target],
    initialPageParam: { aroundId: target } as MessageWindowCursor,
    queryFn: async ({
      pageParam,
      signal,
    }: {
      pageParam: MessageWindowCursor;
      signal: AbortSignal;
    }) => {
      const page = await fetchPage(pageParam, signal);
      const targetIndex = page.messages.findIndex((message) => message.id === target);
      return {
        messages: page.messages,
        hasOlder: pageParam.afterId ? true : page.hasMore,
        hasNewer: pageParam.afterId
          ? page.hasMore
          : pageParam.beforeId
            ? true
            : targetIndex >= LANDING_SIZE / 2,
      };
    },
    getNextPageParam: (page: {
      messages: Message[];
      hasOlder: boolean;
    }): MessageWindowCursor | undefined =>
      page.hasOlder && page.messages.length
        ? { beforeId: page.messages[page.messages.length - 1].id }
        : undefined,
    getPreviousPageParam: (page: {
      messages: Message[];
      hasNewer: boolean;
    }): MessageWindowCursor | undefined =>
      page.hasNewer && page.messages.length ? { afterId: page.messages[0].id } : undefined,
  };
}
