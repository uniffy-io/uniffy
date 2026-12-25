import type { MessageInitShape } from "@bufbuild/protobuf";
import type {
  PlatformUserSummary,
  ScheduleUserDeletionRequestSchema,
} from "@uniffy/proto/superadmin/v1/system_directory_pb";
import type { SecondFactorMethod } from "@/features/auth/utils/secondFactor";
import { deletionStage } from "@/features/platform/utils/deletionState";

export type UserLifecycle = "active" | "inactive" | "deletion-scheduled" | "erased";

type LifecycleFields = Pick<PlatformUserSummary, "isActive" | "deletionScheduledFor" | "erasedAt">;

/** An erased row is an anonymous placeholder, so erasure wins over every other state. */
export function userLifecycle(user: LifecycleFields): UserLifecycle {
  if (user.erasedAt) return "erased";
  if (user.deletionScheduledFor) return "deletion-scheduled";
  return user.isActive ? "active" : "inactive";
}

export interface PlatformUserActions {
  forceLogout: boolean;
  toggleSystemAdmin: boolean;
  /** Reactivating an account that awaits erasure is refused; cancelling the deletion does it. */
  toggleActive: boolean;
  scheduleDeletion: boolean;
  /** Until the erasure starts; cancelling also ends a hold. */
  cancelDeletion: boolean;
  /** For a legal hold. Never on the operator's own account, which the hold may concern. */
  holdDeletion: boolean;
  releaseDeletion: boolean;
  requestPeerMfaReset: boolean;
  resetMfaDirect: boolean;
}

type ActionFields = LifecycleFields &
  Pick<PlatformUserSummary, "deletion" | "isSystemAdmin" | "mfaEnabled" | "orgMembershipsCount">;

/** Which actions an operator is offered on an account; the server still decides each one. */
export function platformUserActions(user: ActionFields, isSelf: boolean): PlatformUserActions {
  const lifecycle = userLifecycle(user);
  if (lifecycle === "erased") {
    return {
      forceLogout: false,
      toggleSystemAdmin: false,
      toggleActive: false,
      scheduleDeletion: false,
      cancelDeletion: false,
      holdDeletion: false,
      releaseDeletion: false,
      requestPeerMfaReset: false,
      resetMfaDirect: false,
    };
  }
  const scheduled = lifecycle === "deletion-scheduled";
  const stage = scheduled ? deletionStage(user) : null;
  const mfaResettable = !isSelf && user.mfaEnabled;
  return {
    // Scheduling the deletion already ended every session.
    forceLogout: !isSelf && !scheduled,
    // The role can still be taken from an account that awaits erasure, never given to one.
    toggleSystemAdmin: !(isSelf && user.isSystemAdmin) && (!scheduled || user.isSystemAdmin),
    toggleActive: !isSelf && !scheduled,
    // An operator deletes their own account from their settings, where it is re-authenticated.
    scheduleDeletion: !isSelf && !scheduled,
    cancelDeletion: stage === "scheduled" || stage === "held",
    holdDeletion: stage === "scheduled" && !isSelf,
    releaseDeletion: stage === "held" && !isSelf,
    requestPeerMfaReset: mfaResettable && user.isSystemAdmin,
    resetMfaDirect: mfaResettable && !user.isSystemAdmin && user.orgMembershipsCount === 0,
  };
}

/** What the operator typed to prove the account again. */
export interface OperatorConfirmation {
  password: string;
  code: string;
  method: SecondFactorMethod;
  secondFactorRequired: boolean;
}

export interface DeletionSchedule {
  userId: string;
  reason: string;
  skipGrace: boolean;
  deleteAuthoredContent: boolean;
}

/** The request fields that carry the confirmation; a code goes along only when one is required. */
export function confirmationFields({
  password,
  code,
  method,
  secondFactorRequired,
}: OperatorConfirmation): {
  password: string;
  secondFactorCode?: string;
  secondFactorMethod?: SecondFactorMethod;
} {
  if (!secondFactorRequired) return { password };
  return { password, secondFactorCode: code.trim(), secondFactorMethod: method };
}

/** Keeps the password and code off the wire for a deletion the owner can still take back. */
export function scheduleDeletionRequest(
  schedule: DeletionSchedule,
  confirmation: OperatorConfirmation,
): MessageInitShape<typeof ScheduleUserDeletionRequestSchema> {
  return schedule.skipGrace ? { ...schedule, ...confirmationFields(confirmation) } : schedule;
}

export function isOperatorConfirmationMissing(confirmation: OperatorConfirmation): boolean {
  if (!confirmation.password) return true;
  return confirmation.secondFactorRequired && !confirmation.code.trim();
}
