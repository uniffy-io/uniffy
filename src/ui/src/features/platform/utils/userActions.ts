import type { MessageInitShape } from "@bufbuild/protobuf";
import { timestampDate } from "@bufbuild/protobuf/wkt";
import type {
  PlatformUserSummary,
  ScheduleUserDeletionRequestSchema,
} from "@uniffy/proto/superadmin/v1/system_directory_pb";
import type { SecondFactorMethod } from "@/features/auth/utils/secondFactor";
import { formatRelativeTime } from "@/shared/utils/dateFormatting";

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
  cancelDeletion: boolean;
  requestPeerMfaReset: boolean;
  resetMfaDirect: boolean;
}

type ActionFields = LifecycleFields &
  Pick<PlatformUserSummary, "isSystemAdmin" | "mfaEnabled" | "orgMembershipsCount">;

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
      requestPeerMfaReset: false,
      resetMfaDirect: false,
    };
  }
  const scheduled = lifecycle === "deletion-scheduled";
  const mfaResettable = !isSelf && user.mfaEnabled;
  return {
    // Scheduling the deletion already ended every session.
    forceLogout: !isSelf && !scheduled,
    // The role can still be taken from an account that awaits erasure, never given to one.
    toggleSystemAdmin: !(isSelf && user.isSystemAdmin) && (!scheduled || user.isSystemAdmin),
    toggleActive: !isSelf && !scheduled,
    // An operator deletes their own account from their settings, where it is re-authenticated.
    scheduleDeletion: !isSelf && !scheduled,
    cancelDeletion: scheduled,
    requestPeerMfaReset: mfaResettable && user.isSystemAdmin,
    resetMfaDirect: mfaResettable && !user.isSystemAdmin && user.orgMembershipsCount === 0,
  };
}

/** Badge text for an account that awaits erasure, such as "Deletion in 3d". */
export function deletionBadgeLabel(
  user: Pick<PlatformUserSummary, "deletionScheduledFor">,
): string {
  if (!user.deletionScheduledFor) return "Deletion soon";
  const due = timestampDate(user.deletionScheduledFor);
  // A date that has passed, or is about to, means the worker erases the account on its next run.
  if (due.getTime() - Date.now() < 60_000) return "Deletion soon";
  return `Deletion ${formatRelativeTime(due.toISOString())}`;
}

/** What the operator typed to prove the account again; asked for only without a grace period. */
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

/** Keeps the password and code off the wire for a deletion the owner can still take back. */
export function scheduleDeletionRequest(
  schedule: DeletionSchedule,
  confirmation: OperatorConfirmation,
): MessageInitShape<typeof ScheduleUserDeletionRequestSchema> {
  if (!schedule.skipGrace) return schedule;
  if (!confirmation.secondFactorRequired) return { ...schedule, password: confirmation.password };
  return {
    ...schedule,
    password: confirmation.password,
    secondFactorCode: confirmation.code.trim(),
    secondFactorMethod: confirmation.method,
  };
}

export function isOperatorConfirmationMissing(
  skipGrace: boolean,
  confirmation: OperatorConfirmation,
): boolean {
  if (!skipGrace) return false;
  if (!confirmation.password) return true;
  return confirmation.secondFactorRequired && !confirmation.code.trim();
}
