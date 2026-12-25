import { timestampDate } from "@bufbuild/protobuf/wkt";
import { OrganizationRole } from "@uniffy/proto/common/v1/common_pb";
import type { ListMembersResponse } from "@uniffy/proto/organizations/v1/organizations_pb";
import {
  AccountDeletionOrganizationOutcome,
  type DeleteMyAccountResponse,
  type GetAccountDeletionPreviewResponse,
} from "@uniffy/proto/users/v1/users_pb";
import { organizationRoleLabel } from "@features/auth/organizationSerializer";

export type DeletionOrganization = {
  id: string;
  name: string;
  slug: string;
  roleLabel: string;
  /** An owner has to hand the organization over before leaving it. */
  isOwner: boolean;
  otherActiveMemberCount: number;
  /** The organization keeps what its members wrote, so the choice to delete it does nothing. */
  authoredContentKept: boolean;
  /** A paid plan ends with the request, and a restore does not bring it back. */
  paidPlanEnds: boolean;
  /** Names of the connections that run on the person's own credential. */
  integrationConnections: string[];
};

export type AccountDeletionPreview = {
  /** The membership ends and shared content stays with the organization. */
  leaving: DeletionOrganization[];
  /** Solely owned, so the organization is erased with the account. */
  erased: DeletionOrganization[];
  /** Owned with other active members: each needs a new owner before the account can go. */
  transferRequired: DeletionOrganization[];
  /** Its external directory manages the account, so an administrator removes the person there. */
  directoryManaged: DeletionOrganization[];
  /** An outcome this build does not know. The server may be newer, so it blocks the request. */
  unrecognized: DeletionOrganization[];
  /** Organizations the person left earlier. Two of them can share a name. */
  formerOrganizationNames: string[];
  graceDays: number;
  scheduledFor: Date | null;
  secondFactorRequired: boolean;
  passwordSet: boolean;
  lastSystemAdmin: boolean;
};

export type OwnerCandidate = {
  userId: string;
  name: string;
  email: string;
  avatarUrl?: string;
  roleLabel: string;
};

/** One page of admins and one page of everybody, both narrowed by the same search. */
export type OwnerCandidatePages = { admins: ListMembersResponse; members: ListMembersResponse };

export type OwnerCandidateList = {
  candidates: OwnerCandidate[];
  /** More members match than the pages hold, so an empty list does not mean nobody. */
  partial: boolean;
};

function roleLabel(role: string): string {
  const known = OrganizationRole[role.toUpperCase() as keyof typeof OrganizationRole];
  return organizationRoleLabel(typeof known === "number" ? known : OrganizationRole.UNSPECIFIED);
}

export function toAccountDeletionPreview(
  response: GetAccountDeletionPreviewResponse,
): AccountDeletionPreview {
  const preview: AccountDeletionPreview = {
    leaving: [],
    erased: [],
    transferRequired: [],
    directoryManaged: [],
    unrecognized: [],
    formerOrganizationNames: [...response.formerOrganizationNames],
    graceDays: response.graceDays,
    scheduledFor: response.scheduledFor ? timestampDate(response.scheduledFor) : null,
    secondFactorRequired: response.secondFactorRequired,
    passwordSet: response.passwordSet,
    lastSystemAdmin: response.lastSystemAdmin,
  };
  for (const item of response.organizations) {
    const organization: DeletionOrganization = {
      id: item.organizationId,
      name: item.name,
      slug: item.slug,
      roleLabel: roleLabel(item.role),
      isOwner: item.role === "OWNER",
      otherActiveMemberCount: item.otherActiveMemberCount,
      authoredContentKept: item.authoredContentKept,
      paidPlanEnds: item.paidPlanEnds,
      integrationConnections: [...item.integrationConnections],
    };
    switch (item.outcome) {
      case AccountDeletionOrganizationOutcome.LEFT:
        preview.leaving.push(organization);
        break;
      case AccountDeletionOrganizationOutcome.DELETED:
        preview.erased.push(organization);
        break;
      case AccountDeletionOrganizationOutcome.TRANSFER_REQUIRED:
        preview.transferRequired.push(organization);
        break;
      case AccountDeletionOrganizationOutcome.DIRECTORY_MANAGED:
        preview.directoryManaged.push(organization);
        break;
      default:
        // A self-hosted server may run a newer version, and this flow destroys data, so an
        // outcome this build cannot explain stops it instead of passing as leaving.
        preview.unrecognized.push(organization);
    }
  }
  return preview;
}

export function toScheduledDate(response: DeleteMyAccountResponse): Date | null {
  return response.scheduledFor ? timestampDate(response.scheduledFor) : null;
}

/**
 * Members other than the caller who can take ownership now, admins first: an admin is the
 * likeliest successor. A locked account keeps an active membership but cannot accept.
 */
export function toOwnerCandidateList(
  { admins, members }: OwnerCandidatePages,
  selfUserId: string | undefined,
): OwnerCandidateList {
  const loaded = new Map(
    [...admins.members, ...members.members].map((member) => [member.userId, member]),
  );
  const candidates = [...loaded.values()]
    .filter((member) => member.isActive && member.accountActive && member.userId !== selfUserId)
    .sort(
      (a, b) =>
        Number(b.role === OrganizationRole.ADMIN) - Number(a.role === OrganizationRole.ADMIN) ||
        (a.displayName || a.email).localeCompare(b.displayName || b.email),
    )
    .map((member) => ({
      userId: member.userId,
      name: member.displayName || member.email,
      email: member.email,
      avatarUrl: member.avatarUrl || undefined,
      roleLabel: organizationRoleLabel(member.role),
    }));
  return { candidates, partial: loaded.size < (members.pagination?.totalCount ?? 0) };
}
