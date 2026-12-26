import type { MessageInitShape } from "@bufbuild/protobuf";
import { Code, ConnectError } from "@connectrpc/connect";
import type {
  PlatformUserDetail,
  PlatformUserMembership,
  PlatformUserSummary,
  TransferOrganizationOwnershipRequestSchema,
} from "@uniffy/proto/superadmin/v1/system_directory_pb";
import { SUBJECT_TYPE, type Subject } from "@/components/subject/types";
import { decodeErrorReason } from "@/config/api";
import { friendlyErrorMessage } from "@/config/errorMessages";
import {
  confirmationFields,
  type OperatorConfirmation,
} from "@/features/platform/utils/userActions";

export interface TransferTarget {
  id: string;
  name: string;
}

export function transferRequest(
  transfer: { organizationId: string; newOwnerUserId: string; reason: string },
  confirmation: OperatorConfirmation,
): MessageInitShape<typeof TransferOrganizationOwnershipRequestSchema> {
  return { ...transfer, ...confirmationFields(confirmation) };
}

/** A refusal that has nothing to do with the operator's password or code. */
export function transferRefusalMessage(error: unknown): string {
  if (error instanceof ConnectError) {
    if (error.code === Code.NotFound) {
      return "This person is not an active member of the organization. Pick somebody else.";
    }
    // Names its reason, such as a new owner whose account is inactive.
    if (error.code === Code.PermissionDenied && error.rawMessage) return error.rawMessage;
  }
  const raw = error instanceof Error ? error.message : "";
  return friendlyErrorMessage(raw) || "Could not transfer ownership. Try again.";
}

export function subjectFromPlatformUser(
  user: Pick<PlatformUserSummary, "id" | "email" | "username" | "fullName">,
): Subject {
  return {
    id: user.id,
    type: SUBJECT_TYPE.USER,
    name: user.fullName || user.username || user.email,
    email: user.email,
  };
}

export function isActiveMember(
  user: Pick<PlatformUserDetail, "memberships">,
  organizationId: string,
): boolean {
  return user.memberships.some(
    (membership) => membership.organizationId === organizationId && membership.isActive,
  );
}

/** The server refused to schedule a deletion because an organization would lose its only owner. */
export function needsNewOwnerFirst(error: unknown): boolean {
  return decodeErrorReason(error) === "organization_ownership_blocks_deletion";
}

/**
 * The organizations that hold a deletion up. The refusal names them, and the memberships carry the
 * ids; when no name matches, every organization the person owns is offered.
 */
export function organizationsHoldingUp(
  refusal: unknown,
  memberships: PlatformUserMembership[],
): TransferTarget[] {
  const owned = memberships
    .filter(
      (membership) =>
        membership.role === "OWNER" && membership.isActive && membership.deletedAt === undefined,
    )
    .map((membership) => ({ id: membership.organizationId, name: membership.organizationName }));
  const text = refusal instanceof ConnectError ? refusal.rawMessage : "";
  const named = owned.filter((organization) => text.includes(organization.name));
  return named.length > 0 ? named : owned;
}
