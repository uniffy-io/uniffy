import type { GroupInfo, MemberInfo } from "@uniffy/proto/common/v1/common_pb";
import type { SubjectKind } from "@shared/permissions/permissionSerializer";

export interface DirectorySubject {
  id: string;
  kind: SubjectKind;
  name: string;
  email?: string;
  avatarUrl?: string;
  memberCount?: number;
}

export function memberSubject(member: MemberInfo): DirectorySubject {
  return {
    id: member.userId,
    kind: "USER",
    name: member.displayName || member.email,
    email: member.email,
    avatarUrl: member.avatarUrl || undefined,
  };
}

export function groupSubject(group: GroupInfo): DirectorySubject {
  return { id: group.id, kind: "GROUP", name: group.name, memberCount: group.memberCount };
}
