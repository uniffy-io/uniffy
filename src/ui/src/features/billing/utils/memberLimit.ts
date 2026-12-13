import { decodeErrorReason } from "@/config/api";
import { MEMBER_LIMIT_MESSAGE, MEMBER_LIMIT_REACHED_REASON } from "@/config/errorMessages";
import type { BillingUsageInfo } from "@/features/billing/types/billing";

/** The server refused an invitation or a new member because the organization is at its cap. */
export function isMemberLimitReached(error: unknown): boolean {
  return decodeErrorReason(error) === MEMBER_LIMIT_REACHED_REASON;
}

/**
 * What a refusal at the member cap offers its reader. Without billing an operator set the cap, so
 * the message names no seats; with billing only the owner can buy more.
 */
export type MemberLimitGuidance = "add_seats" | "ask_owner" | "generic";

export function memberLimitGuidance(
  billingEnabled: boolean | null,
  isOwner: boolean,
): MemberLimitGuidance {
  if (billingEnabled !== true) return "generic";
  return isOwner ? "add_seats" : "ask_owner";
}

export const MEMBER_LIMIT_TITLE = "Member limit reached";

/** The line after the refusal; the owner's variant sits beside an Add seats action. */
export const MEMBER_LIMIT_DETAIL: Record<MemberLimitGuidance, string | null> = {
  add_seats: "Pending invitations count too. Add seats to invite more people.",
  ask_owner: "Ask your organization owner to add seats.",
  generic: null,
};

/** One line for a toast or a field note, where there is no room for a title. */
export function memberLimitMessage(guidance: MemberLimitGuidance): string {
  const detail = MEMBER_LIMIT_DETAIL[guidance];
  return detail ? `${MEMBER_LIMIT_MESSAGE} ${detail}` : MEMBER_LIMIT_MESSAGE;
}

export interface SeatUsage {
  /** Active members plus pending invitations: an invitation holds its seat until it ends. */
  used: number;
  cap: number;
  pending: number;
  /** No seat is left for another invitation. */
  full: boolean;
}

/** Seats taken against the member cap; null when the organization has no cap to measure. */
export function seatUsage(usage: BillingUsageInfo): SeatUsage | null {
  if (usage.maxMembers === null) return null;
  const used = usage.activeMembers + usage.pendingInvitations;
  return {
    used,
    cap: usage.maxMembers,
    pending: usage.pendingInvitations,
    full: used >= usage.maxMembers,
  };
}
