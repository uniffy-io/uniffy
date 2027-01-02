import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@core/providers/AuthContext";
import { alertFailure } from "@shared/lib/alertFailure";
import { permissionsApi } from "@shared/permissions/permissionsApi";
import {
  memberToPlain,
  policyToPlain,
  roleToProto,
  accessModeToProto,
  type SerializedMember,
  type SerializedPolicy,
  type RoleName,
  type AccessModeName,
  type SubjectKind,
} from "@shared/permissions/permissionSerializer";
import { ContentType, SubjectType } from "@uniffy/proto/common/v1/common_pb";

export interface MembersResult {
  policy: SerializedPolicy | null;
  members: SerializedMember[];
}

/** In front of the access of every item. */
export const MEMBERS_KEY = ["permissions", "members"];

function membersKey(orgId: string | null, ct: ContentType, id: string) {
  return [...MEMBERS_KEY, orgId, ct, id];
}

export function useMembers(contentType: ContentType, contentId: string, enabled: boolean) {
  const { organizationId, isAuthenticated } = useAuth();

  return useQuery({
    queryKey: membersKey(organizationId, contentType, contentId),
    enabled: enabled && !!organizationId && !!contentId && isAuthenticated,
    queryFn: async (): Promise<MembersResult> => {
      const res = await permissionsApi.listMembers({
        organizationId: organizationId!,
        contentType,
        contentId,
      });
      return {
        policy: res.policy ? policyToPlain(res.policy) : null,
        members: res.members.map(memberToPlain),
      };
    },
  });
}

export function useMemberMutations(contentType: ContentType, contentId: string) {
  const { organizationId } = useAuth();
  const queryClient = useQueryClient();

  // Also after a failure, since an answer that got lost can have changed something.
  const onSettled = () =>
    queryClient.invalidateQueries({ queryKey: membersKey(organizationId, contentType, contentId) });

  const subjectTypeProto = (kind: SubjectKind) =>
    kind === "GROUP" ? SubjectType.GROUP : SubjectType.USER;

  const addMember = useMutation({
    mutationFn: (args: { subjectId: string; subjectKind: SubjectKind; role: RoleName }) =>
      permissionsApi.addMember({
        organizationId: organizationId!,
        contentType,
        contentId,
        subjectType: subjectTypeProto(args.subjectKind),
        subjectId: args.subjectId,
        role: roleToProto(args.role),
      }),
    onSettled,
    onError: alertFailure("Could not add", "Nobody was added."),
  });

  const updateRole = useMutation({
    mutationFn: (args: { subjectId: string; subjectKind: SubjectKind; role: RoleName }) =>
      permissionsApi.updateMemberRole({
        organizationId: organizationId!,
        contentType,
        contentId,
        subjectType: subjectTypeProto(args.subjectKind),
        subjectId: args.subjectId,
        newRole: roleToProto(args.role),
      }),
    onSettled,
    onError: alertFailure("Could not change the role", "The role stayed as it was."),
  });

  const removeMember = useMutation({
    mutationFn: (args: { subjectId: string; subjectKind: SubjectKind }) =>
      permissionsApi.removeMember({
        organizationId: organizationId!,
        contentType,
        contentId,
        subjectType: subjectTypeProto(args.subjectKind),
        subjectId: args.subjectId,
      }),
    onSettled,
    onError: alertFailure("Could not remove", "Nothing changed."),
  });

  const setAccessMode = useMutation({
    mutationFn: (args: {
      mode: AccessModeName | null;
      baselineRole?: RoleName;
      /** The server refuses to leave only the owner while others were added. */
      removeMembers?: boolean;
    }) =>
      permissionsApi.setAccessMode({
        organizationId: organizationId!,
        contentType,
        contentId,
        accessMode: accessModeToProto(args.mode),
        baselineRole: args.baselineRole ? roleToProto(args.baselineRole) : undefined,
        removeMembersOnNarrow: args.removeMembers ?? false,
      }),
    onSettled,
    onError: alertFailure("Could not change access", "The same people can open it as before."),
  });

  const transferOwnership = useMutation({
    mutationFn: (newOwnerUserId: string) =>
      permissionsApi.transferOwnership({
        organizationId: organizationId!,
        contentType,
        contentId,
        newOwnerUserId,
      }),
    onSettled,
    onError: alertFailure("Could not transfer", "The owner stayed the same."),
  });

  return { addMember, updateRole, removeMember, setAccessMode, transferOwnership };
}
