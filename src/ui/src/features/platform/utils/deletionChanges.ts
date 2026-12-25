import { timestampDate } from "@bufbuild/protobuf/wkt";
import { Code, ConnectError } from "@connectrpc/connect";
import type { PlatformUserSummary } from "@uniffy/proto/superadmin/v1/system_directory_pb";
import { decodeErrorReason } from "@/config/api";
import { friendlyErrorMessage } from "@/config/errorMessages";
import {
  deletionDatePassed,
  deletionStage,
  type DeletionFields,
} from "@/features/platform/utils/deletionState";
import { formatDateTimeWithZone } from "@/shared/utils/dateFormatting";

/** The account an operator is acting on. */
export type DeletionTarget = Pick<PlatformUserSummary, "id" | "email"> & DeletionFields;

/** What an operator can do to a deletion that has not started. */
export type DeletionChange = "cancel" | "hold" | "release";

export interface DeletionChangePrompt {
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel: string;
  variant: "danger" | "warning";
  /** Shown once the server has accepted the change. */
  done: string;
}

export function deletionChangePrompt(
  change: DeletionChange,
  user: DeletionTarget,
): DeletionChangePrompt {
  const datePassed = deletionDatePassed(user);
  switch (change) {
    case "cancel":
      return {
        title: `Cancel deletion of ${user.email}?`,
        description:
          deletionStage(user) === "held"
            ? "Stops the erasure and ends the hold. The account returns to the state it was in before, active or deactivated."
            : "Stops the erasure. The account returns to the state it was in before, active or deactivated.",
        confirmLabel: "Cancel deletion",
        cancelLabel: "Keep scheduled",
        variant: "warning",
        done: `Deletion cancelled for ${user.email}`,
      };
    case "hold":
      return {
        title: `Put the deletion of ${user.email} on hold?`,
        description: datePassed
          ? "Keeps the erasure from starting until an operator releases it. The account stays locked, and its owner is not told."
          : "Keeps the erasure from starting, also after its date, until an operator releases it. The account stays locked, and its owner is not told. An owner who may restore the account by signing in still can until that date. The hold then applies to their next deletion request.",
        confirmLabel: "Put on hold",
        cancelLabel: "Close",
        variant: "warning",
        done: `Deletion on hold for ${user.email}`,
      };
    case "release": {
      const due = user.deletionScheduledFor
        ? formatDateTimeWithZone(timestampDate(user.deletionScheduledFor).toISOString())
        : null;
      return {
        title: `Release the hold on ${user.email}?`,
        description:
          datePassed || !due
            ? "The date has passed, so the erasure starts right away. Nothing brings the account back after that."
            : `The erasure goes ahead on ${due}, as it was scheduled.`,
        confirmLabel: "Release hold",
        cancelLabel: "Keep on hold",
        variant: "danger",
        done: `Hold released for ${user.email}`,
      };
    }
  }
}

export interface DeletionChangeRefusal {
  message: string;
  /** The account moved on since it was loaded, so whatever shows it needs a reload. */
  outdated: boolean;
}

export function deletionChangeRefusal(error: unknown): DeletionChangeRefusal {
  const reason = decodeErrorReason(error);
  if (reason === "account_erasure_started") {
    return {
      message: "The erasure has already started, so it can no longer be put on hold.",
      outdated: true,
    };
  }
  if (reason === "account_deletion_not_cancellable") {
    return {
      message: "The erasure has already started, so it can no longer be cancelled.",
      outdated: true,
    };
  }
  if (error instanceof ConnectError && error.code === Code.NotFound) {
    return { message: "This account is no longer scheduled for deletion.", outdated: true };
  }
  const raw = error instanceof Error ? error.message : "";
  return {
    message: friendlyErrorMessage(raw) || "Could not change the deletion. Try again.",
    outdated: false,
  };
}
