import type {
  ContentMember as ProtoMember,
  ContentAccessPolicy,
} from "@uniffy/proto/permissions/v1/permissions_pb";
import { ContentRole, AccessMode, SubjectType } from "@uniffy/proto/common/v1/common_pb";

export type RoleName = "VIEWER" | "COMMENTER" | "EDITOR" | "ADMIN" | "OWNER" | "BLOCKED";
export type AccessModeName = "OWNER_ONLY" | "EXPLICIT_MEMBERS" | "OPEN_TO_ORG";
export type SubjectKind = "USER" | "GROUP";

export interface SerializedMember {
  subjectType: SubjectKind;
  subjectId: string;
  role: RoleName;
}

export interface SerializedPolicy {
  ownerId: string;
  /** Null while the item has no mode of its own and follows the default of the organization. */
  accessMode: AccessModeName | null;
  /** Who can open it now, the default included. */
  effectiveAccessMode: AccessModeName;
  /** Null under `OPEN_TO_ORG` leaves the role of everybody to the default of the organization. */
  baselineRole: RoleName | null;
  callerRole: RoleName | null;
}

const ROLE_NAME: Record<number, RoleName> = {
  [ContentRole.VIEWER]: "VIEWER",
  [ContentRole.COMMENTER]: "COMMENTER",
  [ContentRole.EDITOR]: "EDITOR",
  [ContentRole.ADMIN]: "ADMIN",
  [ContentRole.OWNER]: "OWNER",
  [ContentRole.BLOCKED]: "BLOCKED",
};

const ROLE_PROTO: Record<RoleName, ContentRole> = {
  VIEWER: ContentRole.VIEWER,
  COMMENTER: ContentRole.COMMENTER,
  EDITOR: ContentRole.EDITOR,
  ADMIN: ContentRole.ADMIN,
  OWNER: ContentRole.OWNER,
  BLOCKED: ContentRole.BLOCKED,
};

const ACCESS_NAME: Record<number, AccessModeName> = {
  [AccessMode.OWNER_ONLY]: "OWNER_ONLY",
  [AccessMode.EXPLICIT_MEMBERS]: "EXPLICIT_MEMBERS",
  [AccessMode.OPEN_TO_ORG]: "OPEN_TO_ORG",
};

const ACCESS_PROTO: Record<AccessModeName, AccessMode> = {
  OWNER_ONLY: AccessMode.OWNER_ONLY,
  EXPLICIT_MEMBERS: AccessMode.EXPLICIT_MEMBERS,
  OPEN_TO_ORG: AccessMode.OPEN_TO_ORG,
};

export const ROLE_LABEL: Record<RoleName, string> = {
  VIEWER: "Viewer",
  COMMENTER: "Commenter",
  EDITOR: "Editor",
  ADMIN: "Admin",
  OWNER: "Owner",
  BLOCKED: "Blocked",
};

/** Roles that can be assigned to a member in the picker (no OWNER/BLOCKED). */
export const ASSIGNABLE_ROLES = ["VIEWER", "COMMENTER", "EDITOR", "ADMIN"] as const;

export const ROLE_DESCRIPTION: Record<(typeof ASSIGNABLE_ROLES)[number], string> = {
  VIEWER: "Can read it",
  COMMENTER: "Can read and comment",
  EDITOR: "Can change it",
  ADMIN: "Can change and share it",
};

export const ACCESS_MODE_META: { key: AccessModeName; label: string; description: string }[] = [
  { key: "OWNER_ONLY", label: "Only you", description: "Nobody else can open it" },
  {
    key: "EXPLICIT_MEMBERS",
    label: "Specific people",
    description: "Only the people and groups you add",
  },
  {
    key: "OPEN_TO_ORG",
    label: "Everyone in the organization",
    description: "All members can open it",
  },
];

export function roleName(role: ContentRole): RoleName {
  return ROLE_NAME[role] ?? "VIEWER";
}

export function roleToProto(role: RoleName): ContentRole {
  return ROLE_PROTO[role];
}

/** Null hands the item back to the default of the organization. */
export function accessModeToProto(mode: AccessModeName | null): AccessMode {
  return mode ? ACCESS_PROTO[mode] : AccessMode.UNSPECIFIED;
}

export function memberToPlain(proto: ProtoMember): SerializedMember {
  return {
    subjectType: proto.subjectType === SubjectType.GROUP ? "GROUP" : "USER",
    subjectId: proto.subjectId,
    role: roleName(proto.role),
  };
}

export function policyToPlain(proto: ContentAccessPolicy): SerializedPolicy {
  const accessMode = ACCESS_NAME[proto.accessMode] ?? null;
  return {
    ownerId: proto.ownerId,
    accessMode,
    effectiveAccessMode: ACCESS_NAME[proto.effectiveAccessMode ?? 0] ?? accessMode ?? "OWNER_ONLY",
    baselineRole: proto.baselineRole ? roleName(proto.baselineRole) : null,
    callerRole: proto.callerRole ? roleName(proto.callerRole) : null,
  };
}
