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
  otherActiveMemberCount: number;
};

export type AccountDeletionPreview = {
  /** The membership ends and shared content stays with the organization. */
  leaving: DeletionOrganization[];
  /** Solely owned, so the organization is erased with the account. */
  erased: DeletionOrganization[];
  /** Owned with other active members: each needs a new owner before the account can go. */
  transferRequired: DeletionOrganization[];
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
      otherActiveMemberCount: item.otherActiveMemberCount,
    };
    if (item.outcome === AccountDeletionOrganizationOutcome.DELETED) {
      preview.erased.push(organization);
    } else if (item.outcome === AccountDeletionOrganizationOutcome.TRANSFER_REQUIRED) {
      preview.transferRequired.push(organization);
    } else {
      // Every membership ends with the account, so an outcome this build does not know still
      // reads as leaving; the server decides what else it means.
      preview.leaving.push(organization);
    }
  }
  return preview;
}

export function toScheduledDate(response: DeleteMyAccountResponse): Date | null {
  return response.scheduledFor ? timestampDate(response.scheduledFor) : null;
}

/** Active members other than the caller, admins first: an admin is the likeliest successor. */
export function toOwnerCandidates(
  response: ListMembersResponse,
  selfUserId: string | undefined,
): OwnerCandidate[] {
  return response.members
    .filter((member) => member.isActive && member.userId !== selfUserId)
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
}
