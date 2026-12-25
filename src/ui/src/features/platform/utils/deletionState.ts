import { timestampDate } from "@bufbuild/protobuf/wkt";
import type { PlatformUserSummary } from "@uniffy/proto/superadmin/v1/system_directory_pb";
import { formatDateTimeWithZone, formatRelativeTime } from "@/shared/utils/dateFormatting";

export type DeletionFields = Pick<PlatformUserSummary, "deletionScheduledFor" | "deletion">;

export type DeletionStage =
  /** Its date is ahead, or has just passed and the next hourly run starts the erasure. */
  | "scheduled"
  | "held"
  | "erasing"
  /** The erasure is done except for an organization whose subscription has not ended yet. */
  | "waiting-for-billing";

type DeletionTone = "warning" | "danger";

/** The purge refuses with this error while billing is still open; every other one is a failure. */
const BILLING_WAIT_FAILURE = /: PurgeNotReadyError$/;

export function deletionStage({ deletion }: Pick<DeletionFields, "deletion">): DeletionStage {
  if (deletion?.erasing) {
    return BILLING_WAIT_FAILURE.test(deletion.lastFailure ?? "")
      ? "waiting-for-billing"
      : "erasing";
  }
  return deletion?.heldAt ? "held" : "scheduled";
}

/** True once an erasure without a hold may start at any moment. */
export function deletionDatePassed(user: Pick<DeletionFields, "deletionScheduledFor">): boolean {
  return (
    !user.deletionScheduledFor || timestampDate(user.deletionScheduledFor).getTime() <= Date.now()
  );
}

export function deletionBadge(user: DeletionFields): { label: string; tone: DeletionTone } {
  switch (deletionStage(user)) {
    case "held":
      return { label: "Deletion on hold", tone: "warning" };
    case "waiting-for-billing":
      return { label: "Waits for billing", tone: "warning" };
    case "erasing":
      return { label: user.deletion?.overdue ? "Erasure overdue" : "Erasing", tone: "danger" };
    case "scheduled": {
      if (user.deletion?.overdue) return { label: "Erasure overdue", tone: "danger" };
      const due = user.deletionScheduledFor ? timestampDate(user.deletionScheduledFor) : null;
      // A date that has passed, or is about to, means the worker erases the account on its next run.
      if (!due || due.getTime() - Date.now() < 60_000) {
        return { label: "Deletion soon", tone: "danger" };
      }
      return { label: `Deletion ${formatRelativeTime(due.toISOString())}`, tone: "danger" };
    }
  }
}

export interface DeletionReport {
  title: string;
  tone: DeletionTone;
  lines: string[];
}

function progressLine({ deletion }: DeletionFields): string {
  const attempts = deletion?.attempts ?? 0;
  const tries = attempts === 1 ? "1 attempt" : `${attempts} attempts`;
  return deletion?.startedAt
    ? `Started ${formatDateTimeWithZone(timestampDate(deletion.startedAt).toISOString())}, ${tries} so far.`
    : `${tries} so far.`;
}

/** Everything an operator can know about a deletion that is not finished, in plain sentences. */
export function deletionReport(user: DeletionFields): DeletionReport {
  const { deletion } = user;
  const date = user.deletionScheduledFor
    ? formatDateTimeWithZone(timestampDate(user.deletionScheduledFor).toISOString())
    : null;
  const failure = deletion?.lastFailure ? `Last failure: ${deletion.lastFailure}.` : null;
  const lines: string[] = [];

  switch (deletionStage(user)) {
    case "held": {
      const since = deletion?.heldAt
        ? ` since ${formatDateTimeWithZone(timestampDate(deletion.heldAt).toISOString())}`
        : "";
      if (deletion?.holdReason) lines.push(`Reason: ${deletion.holdReason}`);
      if (date)
        lines.push(`The erasure ${deletionDatePassed(user) ? "was" : "is"} due on ${date}.`);
      lines.push("Nothing is erased until an operator releases the hold.");
      return { title: `On hold${since}`, tone: "warning", lines };
    }
    case "waiting-for-billing":
      lines.push(
        "An organization that goes with this account still has a subscription that has not ended. Nothing failed. Uniffy tries again every hour and finishes once billing has ended.",
        progressLine(user),
      );
      if (deletion?.overdue) {
        lines.push(
          "The date passed more than a day ago. Check the subscription at the payment provider.",
        );
      }
      return { title: "Waits for billing", tone: "warning", lines };
    case "erasing":
      lines.push(progressLine(user));
      if (failure) lines.push(`${failure} Uniffy tries again every hour.`);
      lines.push(
        "It can no longer be cancelled or put on hold. The account may already show a placeholder address.",
      );
      if (deletion?.overdue) {
        lines.push("The date passed more than a day ago. Check the logs of the core worker.");
      }
      return {
        title: deletion?.overdue ? "Erasure overdue" : "Erasure in progress",
        tone: "danger",
        lines,
      };
    case "scheduled":
      if (date)
        lines.push(`The erasure ${deletionDatePassed(user) ? "was" : "is"} due on ${date}.`);
      if (failure) lines.push(`${failure} Uniffy tries again every hour.`);
      if (deletion?.overdue) {
        lines.push(
          "It has not started although the date passed more than a day ago. Check that the core worker runs.",
        );
      } else {
        lines.push("Until it starts, an operator can cancel it or put it on hold.");
      }
      return {
        title: deletion?.overdue ? "Erasure overdue" : "Scheduled for deletion",
        tone: "danger",
        lines,
      };
  }
}
