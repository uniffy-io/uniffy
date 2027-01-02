import React, { useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import {
  Archive,
  BellSlash,
  Brain,
  ClockCounterClockwise,
  FolderSimple,
  Hash,
  Lock,
  PencilSimple,
  SignOut,
  Trash,
  UserMinus,
  UsersThree,
} from "phosphor-react-native";
import { ActionSheet, type ActionItem } from "@shared/components/ActionSheet";
import { AppText } from "@shared/components/AppText";
import { Avatar } from "@shared/components/Avatar";
import { BottomSheet } from "@shared/components/BottomSheet";
import { ChoiceSheet } from "@shared/components/ChoiceSheet";
import { PartRow, PartState } from "@shared/components/PartState";
import { HEADER_ICONS } from "@shared/components/headerIcons";
import { IconTile } from "@shared/components/IconTile";
import { ListGroup } from "@shared/components/ListGroup";
import { ListRow } from "@shared/components/ListRow";
import { NamePromptSheet } from "@shared/components/NamePromptSheet";
import { SegmentedControl } from "@shared/components/SegmentedControl";
import { SheetHeader } from "@shared/components/SheetHeader";
import { SheetRow } from "@shared/components/SheetRow";
import { SheetScroll } from "@shared/components/SheetScroll";
import { StatusPill } from "@shared/components/StatusPill";
import { confirmDestructive } from "@shared/lib/confirmDestructive";
import { formatDateShort } from "@shared/lib/dateFormatting";
import { usePresences } from "@shared/presence/usePresence";
import { tellIfOffline } from "@shared/lib/alertFailure";
import { GUTTER, SPACE } from "@theme/tokens";
import { AgentMemorySheet } from "@features/agents/components/AgentMemorySheet";
import type { MemorySubject } from "@features/agents/memorySerializer";
import type { useAgents } from "@features/agents/useAgents";
import {
  selfConversationLabel,
  type NotificationLevel,
  type SerializedChannel,
  type SerializedMember,
} from "@features/chat/chatSerializer";
import { AddMembersSheet } from "@features/chat/components/AddMembersSheet";
import type { useCategories, useChannelMembers } from "@features/chat/useChat";
import type { ChatMemberSubject } from "@features/chat/useChatMutations";

const AVATAR = 72;
const NO_MEMBERS: SerializedMember[] = [];
// A large channel would push everything below its members out of reach.
const MEMBERS_SHOWN = 6;

const NOTIFICATION_LEVELS: { value: NotificationLevel; label: string }[] = [
  { value: "ALL", label: "All" },
  { value: "MENTIONS", label: "Mentions" },
  { value: "NONE", label: "None" },
];

const HOUR_SECONDS = 3600;
const MUTE_CHOICES: { label: string; hours: number | null }[] = [
  { label: "For 1 hour", hours: 1 },
  { label: "For 8 hours", hours: 8 },
  { label: "For 24 hours", hours: 24 },
  { label: "Until I turn it off", hours: null },
];

type Panel = "rename" | "members" | "category" | "mute" | "memory";

type ChannelDetailsSheetProps = {
  visible: boolean;
  channel: SerializedChannel;
  /** The one the conversation goes by: the other person, or the name of the channel. */
  title: string;
  members: ReturnType<typeof useChannelMembers>;
  categories: ReturnType<typeof useCategories>;
  currentUserId: string;
  agents: ReturnType<typeof useAgents>;
  onClose: () => void;
  onRename: (name: string) => void;
  onSetNotificationLevel: (level: NotificationLevel) => void;
  onMute: (untilSeconds: number | null) => void;
  onUnmute: () => void;
  onAddMembers: (subjects: ChatMemberSubject[]) => void;
  onRemoveMember: (subject: ChatMemberSubject) => void;
  onMoveToCategory: (categoryId: string | undefined) => void;
  onArchive: () => void;
  onDelete: () => void;
  onLeave: () => void;
  onShowAgentContext?: (agentId: string) => void;
  /** Absent where a conversation cannot hold calls (agent and self DMs). */
  onShowCallHistory?: () => void;
  /** Set only where an agent can act; absent hides the memory section entirely. */
  memorySubject?: MemorySubject;
  isMemoryModerator?: boolean;
};

function kindLabel(channel: SerializedChannel): string {
  if (channel.isSelfDm) return "Only you can see this conversation";
  if (channel.isAgentDm) return "Chat with an agent";
  const kind = {
    PUBLIC: "Public channel",
    PRIVATE: "Private channel",
    GROUP_DM: "Group message",
    DIRECT: "Direct message",
  }[channel.channelType];
  return channel.createdAtIso ? `${kind}, since ${formatDateShort(channel.createdAtIso)}` : kind;
}

/** What a conversation is, who is in it, and what can be changed about it. */
export function ChannelDetailsSheet({
  visible,
  channel,
  title,
  members: membersQuery,
  categories: categoriesQuery,
  currentUserId,
  agents,
  onClose,
  onRename,
  onSetNotificationLevel,
  onMute,
  onUnmute,
  onAddMembers,
  onRemoveMember,
  onMoveToCategory,
  onArchive,
  onDelete,
  onLeave,
  onShowAgentContext,
  onShowCallHistory,
  memorySubject,
  isMemoryModerator = false,
}: ChannelDetailsSheetProps) {
  const members = membersQuery.data ?? NO_MEMBERS;
  const categories = categoriesQuery.data ?? [];
  const [panel, setPanel] = useState<Panel | null>(null);
  const [allMembers, setAllMembers] = useState(false);
  const [memberAction, setMemberAction] = useState<SerializedMember | null>(null);

  const memberUserIds = useMemo(
    () => (visible ? members.filter((m) => m.subjectType === "USER").map((m) => m.subjectId) : []),
    [members, visible],
  );
  const presenceByUser = usePresences(memberUserIds);

  const isDm = channel.channelType === "DIRECT" || channel.channelType === "GROUP_DM";
  const canManage =
    !isDm && (channel.currentUserRole === "OWNER" || channel.currentUserRole === "ADMIN");
  // Agent DM names are per-user custom names, so the human member can always rename.
  const canRename = canManage || channel.isAgentDm;
  const selfMember = members.find((m) => m.subjectId === currentUserId);
  const canLeave = !isDm && !!selfMember && channel.currentUserRole !== "OWNER";
  const name = channel.isSelfDm
    ? selfConversationLabel(selfMember?.displayName || channel.name)
    : title;
  const category = categories.find((c) => c.id === channel.categoryId);

  const shownMembers = allMembers ? members : members.slice(0, MEMBERS_SHOWN);
  const memberActions = (member: SerializedMember): ActionItem[] => [
    ...(member.subjectType === "AGENT" && onShowAgentContext
      ? [
          {
            icon: HEADER_ICONS.usage,
            label: "Context usage",
            onPress: () => onShowAgentContext(member.subjectId),
          },
        ]
      : []),
    ...(canManage && member.subjectId !== currentUserId
      ? [
          {
            icon: UserMinus,
            label: "Remove from channel",
            isDanger: true,
            onPress: () =>
              confirmDestructive({
                title: "Remove member",
                message: `Remove ${member.displayName} from the channel?`,
                confirmLabel: "Remove",
                onConfirm: () => onRemoveMember({ kind: member.subjectType, id: member.subjectId }),
              }),
          },
        ]
      : []),
  ];

  const closePanel = () => setPanel(null);

  return (
    <BottomSheet visible={visible} onClose={onClose}>
      <SheetScroll
        contentContainerStyle={styles.content}

        showsVerticalScrollIndicator={false}
      >
        <View style={styles.head}>
          <View style={styles.avatar}>
            <DetailsAvatar channel={channel} members={members} currentUserId={currentUserId} />
          </View>
          <AppText variant="title2" style={styles.centered} accessibilityRole="header">
            {name}
          </AppText>
          <AppText variant="subhead" tone="secondary" style={styles.centered}>
            {kindLabel(channel)}
          </AppText>
          {channel.description ? (
            <AppText variant="callout" style={[styles.centered, styles.description]}>
              {channel.description}
            </AppText>
          ) : null}
        </View>

        <ListGroup title="Notifications">
          <View style={styles.levels}>
            <SegmentedControl
              items={NOTIFICATION_LEVELS}
              value={selfMember?.notificationLevel ?? "ALL"}
              onChange={onSetNotificationLevel}
              accessibilityLabel="Notify me about"
            />
          </View>
          <ListRow
            icon={BellSlash}
            title={selfMember?.isMuted ? "Unmute" : "Mute"}
            value={selfMember?.isMuted ? "Muted" : undefined}
            onPress={() => (selfMember?.isMuted ? onUnmute() : setPanel("mute"))}
          />
        </ListGroup>

        {onShowCallHistory || memorySubject || canRename || canManage ? (
          <ListGroup title="Conversation">
            {canRename ? (
              <ListRow icon={PencilSimple} title="Rename" onPress={() => setPanel("rename")} />
            ) : null}
            {canManage && !categoriesQuery.data ? (
              <PartRow icon={FolderSimple} title="Category" query={categoriesQuery} />
            ) : canManage ? (
              <ListRow
                icon={FolderSimple}
                title="Category"
                value={category?.name ?? "None"}
                chevron
                onPress={() => setPanel("category")}
              />
            ) : null}
            {onShowCallHistory ? (
              <ListRow
                icon={ClockCounterClockwise}
                title="Call history"
                chevron
                onPress={onShowCallHistory}
              />
            ) : null}
            {memorySubject ? (
              <ListRow
                icon={Brain}
                title="Agent memory"
                chevron
                onPress={() => setPanel("memory")}
              />
            ) : null}
          </ListGroup>
        ) : null}

        {channel.isSelfDm ? null : (
          <ListGroup
            title="Members"
            count={membersQuery.data?.length}
            action={canManage ? { label: "Add", onPress: () => setPanel("members") } : undefined}
          >
            <PartState query={membersQuery} what="Members" quiet />
            {shownMembers.map((member) => (
              <ListRow
                key={member.subjectId}
                leading={
                  <MemberAvatar member={member} presence={presenceByUser[member.subjectId]} />
                }
                title={
                  member.subjectId === currentUserId
                    ? `${member.displayName} (you)`
                    : member.displayName
                }
                trailing={
                  member.subjectType === "AGENT" ? (
                    <StatusPill label="Agent" />
                  ) : member.role !== "MEMBER" ? (
                    <StatusPill label={member.role === "OWNER" ? "Owner" : "Admin"} />
                  ) : undefined
                }
                onMore={
                  memberActions(member).length > 0 ? () => setMemberAction(member) : undefined
                }
              />
            ))}
            {members.length > shownMembers.length ? (
              <ListRow
                title={`Show all ${members.length} members`}
                muted
                onPress={() => setAllMembers(true)}
              />
            ) : null}
          </ListGroup>
        )}

        {canLeave || canManage ? (
          <ListGroup>
            {canManage ? (
              <ListRow
                icon={Archive}
                title="Archive channel"
                onPress={() =>
                  confirmDestructive({
                    title: "Archive channel",
                    message: "Nobody can send messages in it until it is restored.",
                    confirmLabel: "Archive",
                    onConfirm: onArchive,
                  })
                }
              />
            ) : null}
            {canLeave ? (
              <ListRow
                icon={SignOut}
                title="Leave channel"
                destructive
                onPress={() =>
                  confirmDestructive({
                    title: "Leave channel",
                    message: `Leave #${channel.name}?`,
                    confirmLabel: "Leave",
                    onConfirm: onLeave,
                  })
                }
              />
            ) : null}
            {canManage ? (
              <ListRow
                icon={Trash}
                title="Delete channel"
                destructive
                onPress={() =>
                  confirmDestructive({
                    title: "Delete channel",
                    message: `"${channel.name}" and all of its messages will be deleted for good.`,
                    confirmLabel: "Delete channel",
                    onConfirm: onDelete,
                  })
                }
              />
            ) : null}
          </ListGroup>
        ) : null}
      </SheetScroll>

      <NamePromptSheet
        visible={panel === "rename"}
        title={channel.isAgentDm ? "Rename chat" : "Rename channel"}
        cta="Rename"
        initialName={channel.isAgentDm ? channel.displayName : channel.name}
        onClose={closePanel}
        onSubmit={(next) => {
          if (tellIfOffline("Could not rename")) return;
          closePanel();
          if (next !== channel.displayName) onRename(next);
        }}
      />

      <AddMembersSheet
        visible={panel === "members"}
        agents={agents}
        existingIds={members.map((m) => m.subjectId)}
        onClose={closePanel}
        onAdd={(subjects) => {
          closePanel();
          if (subjects.length > 0) onAddMembers(subjects);
        }}
      />

      <ChoiceSheet
        visible={panel === "category"}
        onClose={closePanel}
        title="Category"
        choices={[
          { value: "", label: "None", muted: true },
          ...categories.map(({ id, name }) => ({ value: id, label: name })),
        ]}
        value={channel.categoryId ?? ""}
        onSelect={(categoryId) => onMoveToCategory(categoryId || undefined)}
      />

      <BottomSheet visible={panel === "mute"} onClose={closePanel}>
        <SheetHeader title="Mute" />
        {MUTE_CHOICES.map(({ label, hours }) => (
          <SheetRow
            key={label}
            title={label}
            onPress={() => {
              closePanel();
              onMute(hours ? Math.floor(Date.now() / 1000) + hours * HOUR_SECONDS : null);
            }}
          />
        ))}
      </BottomSheet>

      {memorySubject ? (
        <AgentMemorySheet
          visible={panel === "memory"}
          subject={memorySubject}
          isModerator={canManage || isMemoryModerator}
          onClose={closePanel}
        />
      ) : null}

      <ActionSheet
        visible={!!memberAction}
        onClose={() => setMemberAction(null)}
        title={memberAction?.displayName ?? ""}
        leading={memberAction ? <MemberAvatar member={memberAction} /> : undefined}
        actions={memberAction ? memberActions(memberAction) : []}
      />
    </BottomSheet>
  );
}

function MemberAvatar({ member, presence }: { member: SerializedMember; presence?: string }) {
  const isAgent = member.subjectType === "AGENT";
  return (
    <Avatar
      name={member.displayName}
      avatarUrl={member.avatarUrl ?? undefined}
      size={40}
      isAgent={isAgent}
      presence={isAgent ? null : presence}
    />
  );
}

function DetailsAvatar({
  channel,
  members,
  currentUserId,
}: {
  channel: SerializedChannel;
  members: SerializedMember[];
  currentUserId: string;
}) {
  if (channel.channelType === "DIRECT") {
    const shown =
      members.find((m) => m.subjectId !== currentUserId) ??
      members.find((m) => m.subjectId === currentUserId);
    return (
      <Avatar
        name={shown?.displayName ?? channel.displayName}
        avatarUrl={shown?.avatarUrl ?? undefined}
        size={AVATAR}
        isAgent={channel.isAgentDm}
      />
    );
  }
  const icon =
    channel.channelType === "PRIVATE" ? Lock : channel.channelType === "PUBLIC" ? Hash : UsersThree;
  return <IconTile icon={icon} size={AVATAR} />;
}

const styles = StyleSheet.create({
  content: { gap: SPACE.xxl, paddingBottom: SPACE.lg },
  head: { alignItems: "center", gap: SPACE.xs, paddingHorizontal: SPACE.xxl },
  avatar: { marginBottom: SPACE.sm },
  centered: { textAlign: "center" },
  description: { marginTop: SPACE.sm },
  levels: { paddingHorizontal: GUTTER, paddingVertical: SPACE.md },
  // Lines up with the titles of the groups, which stand inside of their margin.
});
