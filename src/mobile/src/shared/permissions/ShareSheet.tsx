import React, { useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import { AppText } from "@shared/components/AppText";
import { BottomSheet } from "@shared/components/BottomSheet";
import { Button } from "@shared/components/Button";
import { ErrorState } from "@shared/components/ErrorState";
import { ListRow } from "@shared/components/ListRow";
import { LoadingState } from "@shared/components/LoadingState";
import { SheetHeader } from "@shared/components/SheetHeader";
import { SheetScroll } from "@shared/components/SheetScroll";
import { SheetSearchBar } from "@shared/components/SheetSearchBar";
import { SheetSectionLabel } from "@shared/components/SheetSection";
import { useAuth } from "@core/providers/AuthContext";
import { PeopleState } from "@shared/directory/PeopleState";
import { useMembers, useMemberMutations } from "@shared/permissions/usePermissions";
import { useDirectory } from "@shared/directory/useDirectory";
import { usePeoplePicker } from "@shared/directory/usePeoplePicker";
import type { DirectorySubject } from "@shared/directory/directorySerializer";
import { confirmDestructive } from "@shared/lib/confirmDestructive";
import { confirmOwnerOnly } from "@shared/permissions/confirmOwnerOnly";
import { ShareAccess } from "@shared/permissions/ShareAccess";
import {
  BlockedMemberRow,
  ShareMemberRow,
  SubjectAvatar,
  groupSize,
} from "@shared/permissions/ShareMemberRow";
import {
  roleToProto,
  type AccessModeName,
  type SerializedMember,
} from "@shared/permissions/permissionSerializer";
import { roleCanManage, roleCanTransfer } from "@shared/permissions/contentRoles";
import { ContentType } from "@uniffy/proto/common/v1/common_pb";
import { GUTTER, SPACE } from "@theme/tokens";

export function ShareSheet({
  visible,
  onClose,
  contentType,
  contentId,
  calendarLabel,
  hiddenModes,
}: {
  visible: boolean;
  onClose: () => void;
  contentType: ContentType;
  contentId: string;
  calendarLabel?: string;
  /** Modes this member may not pick; one already in effect still shows. */
  hiddenModes?: readonly AccessModeName[];
}) {
  const { user } = useAuth();
  const membersQuery = useMembers(contentType, contentId, visible);
  const { addMember, updateRole, removeMember, setAccessMode, transferOwnership } =
    useMemberMutations(contentType, contentId);

  const isEvent = contentType === ContentType.CALENDAR_EVENT;
  const [extraAccessOpen, setExtraAccessOpen] = useState(false);
  const [search, setSearch] = useState("");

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
  const isOwner = policy?.ownerId === user?.id;
  const manage = roleCanManage(callerRole) || isOwner;
  const callerIsOwner = isOwner || roleCanTransfer(callerRole);
  const accessMode = policy?.effectiveAccessMode ?? "OWNER_ONLY";
  const followsDefault = !!policy && policy.accessMode === null;
  const added = members.filter((member) => member.role !== "BLOCKED");
  const blocked = members.filter((member) => member.role === "BLOCKED");

  const typed = search.trim();
  const picker = usePeoplePicker({
    query: search,
    includeGroups: true,
    enabled: visible && manage && typed.length > 0,
  });
  const matches = picker.searching && typed ? picker.results : [];
  const standing = (id: string): "Blocked" | "Has access" | null => {
    if (blocked.some((member) => member.subjectId === id)) return "Blocked";
    return id === policy?.ownerId || added.some((member) => member.subjectId === id)
      ? "Has access"
      : null;
  };

  const saving = [addMember, updateRole, removeMember, setAccessMode, transferOwnership].some(
    (mutation) => mutation.isPending,
  );
  const showsPeople = !isEvent || extraAccessOpen;
  const searching = manage && showsPeople && typed.length > 0;
  const owner = policy ? directory.byId.get(policy.ownerId) : undefined;

  const close = () => {
    setSearch("");
    onClose();
  };

  const add = async (subject: DirectorySubject) => {
    // The server takes nobody while only the owner has access.
    const opensIt = accessMode === "OWNER_ONLY";
    const before = policy?.accessMode ?? null;
    try {
      if (opensIt) await setAccessMode.mutateAsync({ mode: "EXPLICIT_MEMBERS" });
      try {
        await addMember.mutateAsync({
          subjectId: subject.id,
          subjectKind: subject.kind,
          role: "VIEWER",
        });
      } catch (error) {
        if (opensIt) await setAccessMode.mutateAsync({ mode: before });
        throw error;
      }
      if (subject.kind === "USER") picker.recordPick(subject.id);
      setSearch("");
    } catch {
      // The failed change told it already.
    }
  };

  const changeMode = (mode: AccessModeName) => {
    if (mode === policy?.accessMode) return;
    if (mode === "OWNER_ONLY" && members.length > 0) {
      confirmOwnerOnly(() => setAccessMode.mutate({ mode, removeMembers: true }));
      return;
    }
    setAccessMode.mutate({
      mode,
      baselineRole: mode === "OPEN_TO_ORG" ? "VIEWER" : undefined,
    });
  };

  const unblock = (member: SerializedMember) => {
    const name = directory.byId.get(member.subjectId)?.name ?? "Unknown";
    const can = member.subjectType === "GROUP" ? "People in it can" : `${name} can`;
    confirmDestructive({
      title: `Unblock ${name}`,
      message:
        accessMode === "OPEN_TO_ORG"
          ? `${can} open it again, like everyone in the organization.`
          : "This lifts the block and gives no access by itself.",
      confirmLabel: "Unblock",
      onConfirm: () =>
        removeMember.mutate({ subjectId: member.subjectId, subjectKind: member.subjectType }),
    });
  };

  const people = (
    <>
      <SheetSectionLabel title="People" style={styles.label} />
      <ListRow
        leading={
          <SubjectAvatar kind="USER" name={owner?.name ?? "?"} avatarUrl={owner?.avatarUrl} />
        }
        title={isOwner ? `${owner?.name ?? "Unknown"} (you)` : (owner?.name ?? "Unknown")}
        subtitle={owner?.email}
        value="Owner"
        separator={false}
      />
      {added.map((member) => {
        const subject = directory.byId.get(member.subjectId);
        const target = { subjectId: member.subjectId, subjectKind: member.subjectType };
        return (
          <ShareMemberRow
            key={`${member.subjectType}:${member.subjectId}`}
            member={member}
            subject={subject}
            isYou={member.subjectId === user?.id}
            manage={manage}
            canTransfer={callerIsOwner}
            onChangeRole={(role) => updateRole.mutate({ ...target, role })}
            onRemove={() => removeMember.mutate(target)}
            onTransfer={() =>
              confirmDestructive({
                title: "Transfer ownership",
                message: `Make ${subject?.name ?? "Unknown"} the owner? You will become an admin.`,
                confirmLabel: "Transfer",
                onConfirm: () => transferOwnership.mutate(member.subjectId),
              })
            }
          />
        );
      })}
      {added.length === 0 ? (
        <AppText variant="subhead" tone="secondary" style={styles.note}>
          {manage ? "Nobody else was added. Search to add someone." : "Nobody else was added."}
        </AppText>
      ) : null}
      {blocked.length > 0 ? <SheetSectionLabel title="Blocked" style={styles.label} /> : null}
      {blocked.map((member) => (
        <BlockedMemberRow
          key={`${member.subjectType}:${member.subjectId}`}
          member={member}
          subject={directory.byId.get(member.subjectId)}
          manage={manage}
          onUnblock={() => unblock(member)}
        />
      ))}
    </>
  );

  const results = (
    <>
      {matches.map((subject) => {
        const status = standing(subject.id);
        return (
          <ListRow
            key={`${subject.kind}:${subject.id}`}
            leading={
              <SubjectAvatar
                kind={subject.kind}
                name={subject.name}
                avatarUrl={subject.avatarUrl}
              />
            }
            title={subject.name}
            subtitle={subject.kind === "GROUP" ? groupSize(subject.memberCount) : subject.email}
            separator={false}
            disabled={!!status || addMember.isPending || setAccessMode.isPending}
            onPress={() => void add(subject)}
            trailing={
              <AppText variant={status ? "subhead" : "headline"} tone={status ? "faint" : "accent"}>
                {status ?? "Add"}
              </AppText>
            }
          />
        );
      })}
      {matches.length > 0 ? null : picker.isLoading || picker.failed ? (
        <PeopleState failed={picker.failed} onRetry={picker.retry} />
      ) : (
        <AppText variant="subhead" tone="secondary" style={styles.note}>
          {`Nobody matches "${typed}".`}
        </AppText>
      )}
    </>
  );

  return (
    <BottomSheet visible={visible} onClose={close} style={searching ? styles.searching : undefined}>
      <SheetHeader title={policy && !manage ? "Who has access" : "Share"} busy={saving} />

      {!membersQuery.data ? (
        membersQuery.isPending ? (
          <LoadingState rows={4} leading="person" />
        ) : (
          <ErrorState
            onRetry={() => void membersQuery.refetch()}
            retrying={membersQuery.isFetching}
          />
        )
      ) : (
        <>
          {isEvent ? (
            <View style={styles.event}>
              <AppText variant="headline">
                {calendarLabel
                  ? `Calendar: ${calendarLabel}`
                  : "Access follows the calendar and invitations"}
              </AppText>
              <AppText variant="subhead" tone="secondary">
                Calendar permissions and event invitations apply. Private events hide details from
                calendar viewers, while editors can still see them.
              </AppText>
              <Button
                kind="plain"
                size="small"
                label={extraAccessOpen ? "Hide additional event access" : "Additional event access"}
                onPress={() => setExtraAccessOpen((open) => !open)}
                style={styles.disclosure}
              />
            </View>
          ) : null}
          {manage && showsPeople ? (
            <SheetSearchBar
              value={search}
              onChangeText={setSearch}
              placeholder="Add people and groups"
              autoCapitalize="none"
            />
          ) : null}
          {showsPeople ? (
            <SheetScroll>
              {searching ? results : people}
              {searching || isEvent || !policy ? null : (
                <>
                  <SheetSectionLabel title="Who can open it" style={styles.label} />
                  <ShareAccess
                    mode={accessMode}
                    followsDefault={followsDefault}
                    baselineRole={policy.baselineRole}
                    isOwner={isOwner}
                    manage={manage}
                    hiddenModes={hiddenModes}
                    onSelectMode={changeMode}
                    onSelectBaseline={(role) =>
                      setAccessMode.mutate({ mode: "OPEN_TO_ORG", baselineRole: role })
                    }
                  />
                </>
              )}
            </SheetScroll>
          ) : null}
        </>
      )}
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  // Results come and go while typing. A fixed height keeps the field under the finger in place.
  searching: { height: "80%" },
  label: { paddingHorizontal: GUTTER, paddingTop: SPACE.md, paddingBottom: SPACE.xs },
  note: { paddingHorizontal: GUTTER, paddingVertical: SPACE.md },
  event: { paddingHorizontal: GUTTER, paddingBottom: SPACE.sm, gap: SPACE.xs },
  disclosure: { alignSelf: "flex-start", marginLeft: -SPACE.md },
});
