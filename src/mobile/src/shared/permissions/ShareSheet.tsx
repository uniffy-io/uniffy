import React, { useState, useMemo, useCallback, useRef } from "react";
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  ScrollView,
  ActivityIndicator,
} from "react-native";
import {
  ShareNetwork,
  X,
  Lock,
  Users,
  Globe,
  Check,
  MagnifyingGlass,
  Crown,
  UsersThree,
} from "phosphor-react-native";
import { Avatar } from "@shared/components/Avatar";
import { BottomSheet } from "@shared/components/BottomSheet";
import { useTheme } from "@shared/hooks/useTheme";
import type { ThemeColors } from "@theme/theme";
import { FONT } from "@theme/typography";
import { useAuth } from "@core/providers/AuthContext";
import { useMembers, useMemberMutations } from "@shared/permissions/usePermissions";
import { useDirectory } from "@shared/directory/useDirectory";
import { usePeoplePicker } from "@shared/directory/usePeoplePicker";
import { confirmDestructive } from "@shared/lib/confirmDestructive";
import {
  ACCESS_MODE_META,
  ASSIGNABLE_ROLES,
  ROLE_LABEL,
  roleToProto,
  type AccessModeName,
  type RoleName,
  type SerializedMember,
} from "@shared/permissions/permissionSerializer";
import { roleCanManage, roleCanTransfer } from "@shared/permissions/contentRoles";
import { ContentType } from "@uniffy/proto/common/v1/common_pb";

const ACCESS_ICON: Record<AccessModeName, typeof Lock> = {
  OWNER_ONLY: Lock,
  EXPLICIT_MEMBERS: Users,
  OPEN_TO_ORG: Globe,
};

const BASELINE_ROLES: RoleName[] = ["VIEWER", "COMMENTER", "EDITOR"];

/** Header button that opens the share sheet for any content. */
export function ShareButton({
  contentType,
  contentId,
  calendarLabel,
  color,
}: {
  contentType: ContentType;
  contentId: string;
  calendarLabel?: string;
  color: string;
}) {
  const T = useTheme();
  const [open, setOpen] = useState(false);
  return (
    <>
      <TouchableOpacity
        onPress={() => setOpen(true)}
        hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
      >
        <ShareNetwork size={19} color={T.text} weight="regular" />
      </TouchableOpacity>
      <ShareSheet
        visible={open}
        onClose={() => setOpen(false)}
        contentType={contentType}
        contentId={contentId}
        calendarLabel={calendarLabel}
        color={color}
      />
    </>
  );
}

export function ShareSheet({
  visible,
  onClose,
  contentType,
  contentId,
  calendarLabel,
  color,
  hiddenModes,
}: {
  visible: boolean;
  onClose: () => void;
  contentType: ContentType;
  contentId: string;
  calendarLabel?: string;
  color: string;
  /** Modes this member may not pick; one already in effect still shows. */
  hiddenModes?: readonly AccessModeName[];
}) {
  const T = useTheme();
  const { user } = useAuth();
  const membersQuery = useMembers(contentType, contentId);
  const { addMember, updateRole, removeMember, setAccessMode, transferOwnership } =
    useMemberMutations(contentType, contentId);

  const isEvent = contentType === ContentType.CALENDAR_EVENT;
  const [extraAccessOpen, setExtraAccessOpen] = useState(false);
  const [search, setSearch] = useState("");
  const scrollRef = useRef<ScrollView>(null);
  // Matches render below the search box, which the keyboard pushes to the sheet's
  // bottom edge; follow them down or they land out of sight.
  const revealMatches = () => {
    if (search.trim()) scrollRef.current?.scrollToEnd({ animated: true });
  };
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const policy = membersQuery.data?.policy ?? null;
  const members = useMemo(() => membersQuery.data?.members ?? [], [membersQuery.data]);
  const subjectIds = useMemo(
    () => [...(policy ? [policy.ownerId] : []), ...members.map((member) => member.subjectId)],
    [policy, members],
  );
  const directory = useDirectory(subjectIds);
  // The predicates work on the proto enum, which is the shape the backend gates
  // on; the serializer's role names are a display concern.
  const callerRole = policy?.callerRole ? roleToProto(policy.callerRole) : null;
  const manage = roleCanManage(callerRole) || policy?.ownerId === user?.id;
  const callerIsOwner = policy?.ownerId === user?.id || roleCanTransfer(callerRole);
  const accessMode = policy?.accessMode ?? "OWNER_ONLY";

  const memberIds = useMemo(() => new Set(members.map((m) => m.subjectId)), [members]);

  const picker = usePeoplePicker({
    query: search,
    includeGroups: true,
    enabled: visible && manage && search.trim().length > 0,
  });
  const searchResults = picker.searching && search.trim() ? picker.results : [];
  const hasAccess = (id: string) => id === policy?.ownerId || memberIds.has(id);

  const resolveName = useCallback(
    (id: string) => directory.byId.get(id)?.name ?? "Unknown",
    [directory.byId],
  );

  const ownerName = policy ? resolveName(policy.ownerId) : "";

  const handleSelectMode = (mode: AccessModeName) => {
    if (mode === accessMode) return;
    setAccessMode.mutate({ mode, baselineRole: mode === "OPEN_TO_ORG" ? "VIEWER" : undefined });
  };

  return (
    <BottomSheet visible={visible} onClose={onClose} style={styles.sheet}>
      <View style={[styles.header, { borderBottomColor: T.border }]}>
        <View style={styles.headerRow}>
          <Text style={[styles.title, { color: T.textBright }]}>
            {policy && !manage ? "Who has access" : "Share"}
          </Text>
          <TouchableOpacity onPress={onClose} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
            <X size={20} color={T.textDim} weight="bold" />
          </TouchableOpacity>
        </View>
      </View>

      {membersQuery.isLoading ? (
        <View style={styles.loadingWrap}>
          <ActivityIndicator color={color} />
        </View>
      ) : (
        <ScrollView
          ref={scrollRef}
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
          onContentSizeChange={revealMatches}
          onLayout={revealMatches}
        >
          {isEvent && (
            <>
              <Text style={[styles.modeLabel, { color: T.textBright }]}>
                {calendarLabel
                  ? `Calendar: ${calendarLabel}`
                  : "Access follows the calendar and invitations"}
              </Text>
              <Text style={[styles.modeDesc, { color: T.textDim }]}>
                Calendar permissions and event invitations apply. Private events hide details from
                calendar viewers, while editors can still see them.
              </Text>
              <TouchableOpacity
                onPress={() => setExtraAccessOpen((open) => !open)}
                style={{ minHeight: 44, justifyContent: "center" }}
                accessibilityRole="button"
                accessibilityState={{ expanded: extraAccessOpen }}
              >
                <Text style={{ color }}>
                  {extraAccessOpen ? "Hide additional event access" : "Additional event access"}
                </Text>
              </TouchableOpacity>
            </>
          )}
          {(!isEvent || extraAccessOpen) && (
            <>
              {!isEvent && (
                <>
                  <Text style={[styles.sectionLabel, { color: T.textDim }]}>WHO CAN ACCESS</Text>
                  <View style={styles.modeGroup}>
                    {ACCESS_MODE_META.filter(
                      (m) => m.key === accessMode || !hiddenModes?.includes(m.key),
                    ).map((m) => {
                      const Icon = ACCESS_ICON[m.key];
                      const active = accessMode === m.key;
                      return (
                        <TouchableOpacity
                          key={m.key}
                          style={[
                            styles.modeCard,
                            {
                              backgroundColor: active ? color + "18" : T.surface,
                              borderColor: active ? color : T.border,
                            },
                          ]}
                          disabled={!manage}
                          onPress={() => handleSelectMode(m.key)}
                          activeOpacity={0.7}
                        >
                          <Icon
                            key={active ? "fill" : "regular"}
                            size={20}
                            color={active ? color : T.textDim}
                            weight={active ? "fill" : "regular"}
                          />
                          <View style={{ flex: 1 }}>
                            <Text
                              style={[styles.modeLabel, { color: active ? color : T.textBright }]}
                            >
                              {m.key === "OWNER_ONLY" && policy && policy.ownerId !== user?.id
                                ? "Only the owner"
                                : m.label}
                            </Text>
                            <Text style={[styles.modeDesc, { color: T.textDim }]}>
                              {m.description}
                            </Text>
                          </View>
                          {active ? <Check size={16} color={color} weight="bold" /> : null}
                        </TouchableOpacity>
                      );
                    })}
                  </View>

                  {accessMode === "OPEN_TO_ORG" && manage ? (
                    <View style={styles.baselineRow}>
                      <Text style={[styles.baselineLabel, { color: T.textDim }]}>Everyone can</Text>
                      <View style={styles.rolePills}>
                        {BASELINE_ROLES.map((r) => {
                          const active = (policy?.baselineRole ?? "VIEWER") === r;
                          return (
                            <TouchableOpacity
                              key={r}
                              style={[
                                styles.rolePill,
                                {
                                  backgroundColor: active ? color : T.bg,
                                  borderColor: active ? color : T.border,
                                },
                              ]}
                              onPress={() =>
                                setAccessMode.mutate({ mode: "OPEN_TO_ORG", baselineRole: r })
                              }
                              activeOpacity={0.7}
                            >
                              <Text
                                style={[
                                  styles.rolePillText,
                                  { color: active ? "#fff" : T.textDim },
                                ]}
                              >
                                {ROLE_LABEL[r]}
                              </Text>
                            </TouchableOpacity>
                          );
                        })}
                      </View>
                    </View>
                  ) : null}
                </>
              )}
              <Text style={[styles.sectionLabel, { color: T.textDim, marginTop: 22 }]}>PEOPLE</Text>

              <View style={[styles.ownerRow, { borderBottomColor: T.border }]}>
                <Avatar
                  name={ownerName}
                  avatarUrl={directory.byId.get(policy?.ownerId ?? "")?.avatarUrl}
                  size={34}
                />
                <View style={{ flex: 1 }}>
                  <Text style={[styles.memberName, { color: T.textBright }]} numberOfLines={1}>
                    {ownerName}
                    {policy?.ownerId === user?.id ? " (you)" : ""}
                  </Text>
                  <Text style={[styles.memberSub, { color: T.textDim }]}>Owner</Text>
                </View>
                <Crown size={16} color="#f59e0b" weight="fill" />
              </View>

              {members.map((m) => (
                <MemberRow
                  key={`${m.subjectType}:${m.subjectId}`}
                  member={m}
                  name={resolveName(m.subjectId)}
                  avatarUrl={directory.byId.get(m.subjectId)?.avatarUrl}
                  T={T}
                  color={color}
                  manage={manage}
                  callerIsOwner={callerIsOwner}
                  expanded={expandedId === m.subjectId}
                  onToggleExpand={() =>
                    setExpandedId((id) => (id === m.subjectId ? null : m.subjectId))
                  }
                  onChangeRole={(role) => {
                    updateRole.mutate({ subjectId: m.subjectId, subjectKind: m.subjectType, role });
                    setExpandedId(null);
                  }}
                  onRemove={() => {
                    removeMember.mutate({ subjectId: m.subjectId, subjectKind: m.subjectType });
                    setExpandedId(null);
                  }}
                  onTransfer={() => {
                    setExpandedId(null);
                    confirmDestructive({
                      title: "Transfer ownership",
                      message: `Make ${resolveName(m.subjectId)} the owner? You will become an admin.`,
                      confirmLabel: "Transfer",
                      onConfirm: () => transferOwnership.mutate(m.subjectId),
                    });
                  }}
                />
              ))}

              {members.length === 0 ? (
                <Text style={[styles.noMembers, { color: T.textDim }]}>
                  {isEvent ? "No additional members" : "No additional members yet"}
                </Text>
              ) : null}

              {manage ? (
                <>
                  <Text style={[styles.sectionLabel, { color: T.textDim, marginTop: 22 }]}>
                    ADD PEOPLE
                  </Text>
                  <View
                    style={[
                      styles.searchRow,
                      { backgroundColor: T.surface, borderColor: T.border },
                    ]}
                  >
                    <MagnifyingGlass size={16} color={T.textDim} weight="bold" />
                    <TextInput
                      value={search}
                      onChangeText={setSearch}
                      placeholder="Search people and groups..."
                      placeholderTextColor={T.textDim}
                      style={[styles.searchInput, { color: T.textBright }]}
                      autoCapitalize="none"
                    />
                    {search.length > 0 ? (
                      <TouchableOpacity onPress={() => setSearch("")}>
                        <X size={14} color={T.textDim} weight="bold" />
                      </TouchableOpacity>
                    ) : null}
                  </View>
                  {searchResults.map((s) => (
                    <TouchableOpacity
                      key={`${s.kind}:${s.id}`}
                      style={[
                        styles.resultRow,
                        { borderBottomColor: T.border, opacity: hasAccess(s.id) ? 0.5 : 1 },
                      ]}
                      disabled={hasAccess(s.id) || addMember.isPending || setAccessMode.isPending}
                      onPress={async () => {
                        try {
                          if (accessMode === "OWNER_ONLY")
                            await setAccessMode.mutateAsync({ mode: "EXPLICIT_MEMBERS" });
                          await addMember.mutateAsync({
                            subjectId: s.id,
                            subjectKind: s.kind,
                            role: "VIEWER",
                          });
                          if (s.kind === "USER") picker.recordPick(s.id);
                          setSearch("");
                        } catch {
                          /* Mutation errors use the shared query error handler. */
                        }
                      }}
                      activeOpacity={0.7}
                    >
                      {s.kind === "GROUP" ? (
                        <View style={[styles.groupAvatar, { backgroundColor: T.group + "22" }]}>
                          <UsersThree size={16} color={T.group} weight="fill" />
                        </View>
                      ) : (
                        <Avatar name={s.name} avatarUrl={s.avatarUrl} size={32} />
                      )}
                      <View style={{ flex: 1 }}>
                        <Text
                          style={[styles.memberName, { color: T.textBright }]}
                          numberOfLines={1}
                        >
                          {s.name}
                        </Text>
                        <Text style={[styles.memberSub, { color: T.textDim }]} numberOfLines={1}>
                          {s.kind === "GROUP" ? `${s.memberCount ?? 0} members` : s.email}
                        </Text>
                      </View>
                      <Text
                        style={[styles.addLabel, { color: hasAccess(s.id) ? T.textDim : color }]}
                      >
                        {hasAccess(s.id) ? "Has access" : "Add"}
                      </Text>
                    </TouchableOpacity>
                  ))}
                  {search.trim().length > 0 && searchResults.length === 0 ? (
                    <Text style={[styles.noMembers, { color: T.textDim }]}>
                      {picker.isLoading ? "Searching..." : "No matches"}
                    </Text>
                  ) : null}
                </>
              ) : null}
            </>
          )}
        </ScrollView>
      )}
    </BottomSheet>
  );
}

function MemberRow({
  member,
  name,
  avatarUrl,
  T,
  color,
  manage,
  callerIsOwner,
  expanded,
  onToggleExpand,
  onChangeRole,
  onRemove,
  onTransfer,
}: {
  member: SerializedMember;
  name: string;
  avatarUrl?: string;
  T: ThemeColors;
  color: string;
  manage: boolean;
  callerIsOwner: boolean;
  expanded: boolean;
  onToggleExpand: () => void;
  onChangeRole: (role: RoleName) => void;
  onRemove: () => void;
  onTransfer: () => void;
}) {
  return (
    <View style={[styles.memberRow, { borderBottomColor: T.border }]}>
      <View style={styles.memberMain}>
        {member.subjectType === "GROUP" ? (
          <View style={[styles.groupAvatar, { backgroundColor: T.group + "22" }]}>
            <UsersThree size={16} color={T.group} weight="fill" />
          </View>
        ) : (
          <Avatar name={name} avatarUrl={avatarUrl} size={34} />
        )}
        <View style={{ flex: 1 }}>
          <Text style={[styles.memberName, { color: T.textBright }]} numberOfLines={1}>
            {name}
          </Text>
          <Text style={[styles.memberSub, { color: T.textDim }]}>
            {member.subjectType === "GROUP" ? "Group" : "Member"}
          </Text>
        </View>
        <TouchableOpacity
          style={[styles.roleChip, { backgroundColor: T.surfaceHover, borderColor: T.border }]}
          disabled={!manage}
          onPress={onToggleExpand}
          activeOpacity={0.7}
        >
          <Text style={[styles.roleChipText, { color: T.text }]}>
            {member.role === "BLOCKED" ? "Blocked" : ROLE_LABEL[member.role]}
          </Text>
        </TouchableOpacity>
      </View>

      {expanded && manage ? (
        <View style={styles.roleOptions}>
          {ASSIGNABLE_ROLES.map((r) => {
            const active = member.role === r;
            return (
              <TouchableOpacity
                key={r}
                style={[
                  styles.roleOption,
                  {
                    backgroundColor: active ? color : T.bg,
                    borderColor: active ? color : T.border,
                  },
                ]}
                onPress={() => onChangeRole(r)}
                activeOpacity={0.7}
              >
                <Text style={[styles.roleOptionText, { color: active ? "#fff" : T.textDim }]}>
                  {ROLE_LABEL[r]}
                </Text>
              </TouchableOpacity>
            );
          })}
          {callerIsOwner && member.subjectType === "USER" ? (
            <TouchableOpacity
              style={[styles.roleOption, { backgroundColor: T.bg, borderColor: T.border }]}
              onPress={onTransfer}
              activeOpacity={0.7}
            >
              <Text style={[styles.roleOptionText, { color: "#f59e0b" }]}>Make owner</Text>
            </TouchableOpacity>
          ) : null}
          <TouchableOpacity
            style={[styles.roleOption, { backgroundColor: T.bg, borderColor: T.border }]}
            onPress={onRemove}
            activeOpacity={0.7}
          >
            <Text style={[styles.roleOptionText, { color: "#FA5252" }]}>Remove</Text>
          </TouchableOpacity>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  // Taller than the shell default: the member list is the point of this sheet.
  sheet: { maxHeight: "88%", overflow: "hidden" },
  header: { borderBottomWidth: StyleSheet.hairlineWidth, paddingBottom: 10 },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
  },
  title: { fontSize: 16, fontFamily: FONT.bold },
  loadingWrap: { padding: 40, alignItems: "center" },
  content: { padding: 16 },
  sectionLabel: { fontSize: 11, fontFamily: FONT.semibold, letterSpacing: 0.8, marginBottom: 10 },
  modeGroup: { gap: 8 },
  modeCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    padding: 13,
    borderRadius: 12,
    borderWidth: 1,
  },
  modeLabel: { fontSize: 14, fontFamily: FONT.semibold },
  modeDesc: { fontSize: 12, fontFamily: FONT.regular, marginTop: 2 },
  baselineRow: { flexDirection: "row", alignItems: "center", gap: 10, marginTop: 12 },
  baselineLabel: { fontSize: 13, fontFamily: FONT.medium },
  rolePills: { flexDirection: "row", gap: 6, flex: 1 },
  rolePill: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 8, borderWidth: 1 },
  rolePillText: { fontSize: 12, fontFamily: FONT.medium },
  ownerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 11,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  memberRow: { borderBottomWidth: StyleSheet.hairlineWidth },
  memberMain: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 11 },
  memberName: { fontSize: 14, fontFamily: FONT.semibold },
  memberSub: { fontSize: 12, fontFamily: FONT.regular, marginTop: 2 },
  groupAvatar: {
    width: 34,
    height: 34,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  roleChip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: StyleSheet.hairlineWidth,
  },
  roleChipText: { fontSize: 12, fontFamily: FONT.semibold },
  roleOptions: { flexDirection: "row", flexWrap: "wrap", gap: 8, paddingBottom: 12 },
  roleOption: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 8, borderWidth: 1 },
  roleOptionText: { fontSize: 12, fontFamily: FONT.medium },
  noMembers: { fontSize: 13, fontFamily: FONT.regular, paddingVertical: 12 },
  searchRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 12,
    height: 44,
  },
  searchInput: { flex: 1, fontSize: 15, fontFamily: FONT.regular },
  resultRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 11,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  addLabel: { fontSize: 13, fontFamily: FONT.semibold },
});
