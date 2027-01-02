import type {
  SerializedAgentFolder,
  SerializedCategory,
  SerializedChannel,
} from "@features/chat/chatSerializer";

export type SectionKind = "channels" | "category" | "agents" | "dms" | "archived";

/** One line of the chat list. The sections are flat, so a long list stays virtualized. */
export type ChatListItem =
  | {
      type: "section";
      key: string;
      kind: SectionKind;
      title: string;
      count?: number;
      collapsed: boolean;
      category?: SerializedCategory;
    }
  | {
      type: "folder";
      key: string;
      folder: SerializedAgentFolder;
      count: number;
      collapsed: boolean;
    }
  | { type: "channel"; key: string; channel: SerializedChannel; nested?: boolean }
  | { type: "self"; key: string; channel: SerializedChannel | null }
  | { type: "empty"; key: string; text: string }
  | { type: "start"; key: string }
  | { type: "archived"; key: string };

export type ChatSectionsInput = {
  channels: SerializedChannel[];
  agentChats: SerializedChannel[];
  categories: SerializedCategory[];
  folders: SerializedAgentFolder[];
  collapsed: Record<string, boolean>;
};

const isDm = (channel: SerializedChannel) =>
  channel.channelType === "DIRECT" || channel.channelType === "GROUP_DM";

/** Agent chats arrive in both lists. */
export function mergeAgentChats(
  channels: SerializedChannel[],
  agentChats: SerializedChannel[],
): SerializedChannel[] {
  const byId = new Map(
    channels.filter((channel) => channel.isAgentDm).map((channel) => [channel.id, channel]),
  );
  for (const chat of agentChats) if (!byId.has(chat.id)) byId.set(chat.id, chat);
  return [...byId.values()].sort((a, b) => b.lastMessageAtSeconds - a.lastMessageAtSeconds);
}

export function buildChatSections({
  channels,
  agentChats,
  categories,
  folders,
  collapsed,
}: ChatSectionsInput): ChatListItem[] {
  const items: ChatListItem[] = [];
  const row = (channel: SerializedChannel, nested = false): ChatListItem => ({
    type: "channel",
    key: `channel-${channel.id}`,
    channel,
    nested,
  });
  const open = (section: Extract<ChatListItem, { type: "section" }>, rows: ChatListItem[]) => {
    items.push(section);
    if (section.collapsed) return;
    items.push(
      ...(rows.length > 0
        ? rows
        : [{ type: "empty" as const, key: `${section.key}-empty`, text: "Nothing here yet" }]),
    );
  };

  const regular = channels.filter((channel) => !channel.isAgentDm && !isDm(channel));
  const known = new Set(categories.map((category) => category.id));
  const loose = regular.filter((channel) => !channel.categoryId || !known.has(channel.categoryId));
  open(
    {
      type: "section",
      key: "channels",
      kind: "channels",
      title: "Channels",
      count: loose.length,
      collapsed: !!collapsed.channels,
    },
    loose.map((channel) => row(channel)),
  );

  for (const category of categories) {
    const key = `cat-${category.id}`;
    const inside = regular.filter((channel) => channel.categoryId === category.id);
    open(
      {
        type: "section",
        key,
        kind: "category",
        title: category.name,
        count: inside.length,
        collapsed: !!collapsed[key],
        category,
      },
      inside.map((channel) => row(channel)),
    );
  }

  const folderIds = new Set(folders.map((folder) => folder.id));
  const agentRows = folders.flatMap((folder): ChatListItem[] => {
    const key = `folder-${folder.id}`;
    const inside = agentChats.filter((chat) => chat.agentFolderId === folder.id);
    return [
      { type: "folder", key, folder, count: inside.length, collapsed: !!collapsed[key] },
      ...(collapsed[key] ? [] : inside.map((chat) => row(chat, true))),
    ];
  });
  // A folder deleted on another device leaves a dangling id behind; those
  // chats belong at the root rather than in an invisible group.
  const unfiled = agentChats.filter(
    (chat) => !chat.agentFolderId || !folderIds.has(chat.agentFolderId),
  );
  open(
    {
      type: "section",
      key: "agents",
      kind: "agents",
      title: "Agent chats",
      count: agentChats.length,
      collapsed: !!collapsed.agents,
    },
    [...agentRows, ...unfiled.map((chat) => row(chat))],
  );

  const dms = channels.filter((channel) => !channel.isAgentDm && isDm(channel));
  const others = dms.filter((channel) => !channel.isSelfDm);
  const self = dms.find((channel) => channel.isSelfDm) ?? null;
  open(
    {
      type: "section",
      key: "dms",
      kind: "dms",
      title: "Direct messages",
      count: others.length + 1,
      collapsed: !!collapsed.dms,
    },
    [{ type: "self", key: "self", channel: self }, ...others.map((channel) => row(channel))],
  );

  if (channels.length === 0 && agentChats.length === 0) items.push({ type: "start", key: "start" });

  open(
    {
      type: "section",
      key: "archived",
      kind: "archived",
      title: "Archived",
      collapsed: !!collapsed.archived,
    },
    [{ type: "archived", key: "archived-rows" }],
  );
  return items;
}
