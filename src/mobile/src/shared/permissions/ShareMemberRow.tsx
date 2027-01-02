import React from "react";
import { Avatar } from "@shared/components/Avatar";
import { Button } from "@shared/components/Button";
import { Chip } from "@shared/components/Chip";
import { ListRow } from "@shared/components/ListRow";
import type { HeaderMenuSection } from "@shared/components/screenHeaderTypes";
import { usePopoverMenu } from "@shared/components/usePopoverMenu";
import type { DirectorySubject } from "@shared/directory/directorySerializer";
import {
  ASSIGNABLE_ROLES,
  ROLE_DESCRIPTION,
  ROLE_LABEL,
  type RoleName,
  type SerializedMember,
  type SubjectKind,
} from "@shared/permissions/permissionSerializer";

export function SubjectAvatar({
  kind,
  name,
  avatarUrl,
}: {
  kind: SubjectKind;
  name: string;
  avatarUrl?: string;
}) {
  return (
    <Avatar
      name={name}
      avatarUrl={avatarUrl}
      size={40}
      shape={kind === "GROUP" ? "team" : "person"}
    />
  );
}

export function groupSize(count: number | undefined): string {
  return `${count ?? 0} ${count === 1 ? "member" : "members"}`;
}

/** A person or group with access. Whoever manages the item changes the role in place. */
export function ShareMemberRow({
  member,
  subject,
  isYou,
  manage,
  canTransfer,
  onChangeRole,
  onRemove,
  onTransfer,
}: {
  member: SerializedMember;
  subject: DirectorySubject | undefined;
  isYou: boolean;
  manage: boolean;
  canTransfer: boolean;
  onChangeRole: (role: RoleName) => void;
  onRemove: () => void;
  onTransfer: () => void;
}) {
  const name = subject?.name ?? "Unknown";
  const role = ROLE_LABEL[member.role];
  const sections: HeaderMenuSection[] = [
    {
      items: ASSIGNABLE_ROLES.map((option) => ({
        key: option,
        label: ROLE_LABEL[option],
        subtitle: ROLE_DESCRIPTION[option],
        selected: option === member.role,
        onPress: () => onChangeRole(option),
      })),
    },
    {
      items: [
        ...(canTransfer && member.subjectType === "USER"
          ? [{ key: "transfer", label: "Make owner", onPress: onTransfer }]
          : []),
        { key: "remove", label: "Remove access", destructive: true, onPress: onRemove },
      ],
    },
  ];
  const { anchorRef, open, isOpen, menu } = usePopoverMenu(sections);

  return (
    <>
      <ListRow
        leading={
          <SubjectAvatar kind={member.subjectType} name={name} avatarUrl={subject?.avatarUrl} />
        }
        title={isYou ? `${name} (you)` : name}
        subtitle={member.subjectType === "GROUP" ? groupSize(subject?.memberCount) : subject?.email}
        separator={false}
        value={manage ? undefined : role}
        trailing={
          manage ? (
            <Chip
              ref={anchorRef}
              label={role}
              caret
              onPress={open}
              accessibilityLabel={`Role of ${name}: ${role}`}
              accessibilityHint="Changes the role or removes access"
              selected={isOpen}
            />
          ) : undefined
        }
      />
      {menu}
    </>
  );
}

/** A block beats every other access, so the only thing to do about it is to lift it. */
export function BlockedMemberRow({
  member,
  subject,
  manage,
  onUnblock,
}: {
  member: SerializedMember;
  subject: DirectorySubject | undefined;
  manage: boolean;
  onUnblock: () => void;
}) {
  const name = subject?.name ?? "Unknown";
  return (
    <ListRow
      leading={
        <SubjectAvatar kind={member.subjectType} name={name} avatarUrl={subject?.avatarUrl} />
      }
      title={name}
      subtitle="Cannot open it"
      separator={false}
      trailing={
        manage ? (
          <Button
            kind="secondary"
            size="small"
            label="Unblock"
            accessibilityLabel={`Unblock ${name}`}
            onPress={onUnblock}
          />
        ) : undefined
      }
    />
  );
}
