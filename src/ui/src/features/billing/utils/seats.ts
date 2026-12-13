import type { BillingPlanOfferInfo, BillingUsageInfo } from "@/features/billing/types/billing";

/** The counts the server checks a seat count against. */
export type MemberCounts = Pick<
  BillingUsageInfo,
  "activeMembers" | "pendingInvitations" | "maxMembers"
>;

export interface SeatBounds {
  min: number;
  max: number;
  /** False when the organization already needs more seats than the plan allows. */
  selectable: boolean;
}

/**
 * The fewest seats the server sells. Open invitations count once the seats would lower the member
 * cap, since the invitee would then fail to join; at or above the current cap they stop counting.
 */
export function fewestSeats(usage: MemberCounts): number {
  const withInvitations = usage.activeMembers + usage.pendingInvitations;
  if (usage.maxMembers === null) return withInvitations;
  return Math.max(usage.activeMembers, Math.min(withInvitations, usage.maxMembers));
}

/**
 * The picker starts at the fewest seats the server would sell this organization. Without counts
 * it is the plan's own range, as for a complimentary plan, which may sit below the members.
 */
export function seatBounds(offer: BillingPlanOfferInfo, usage?: MemberCounts): SeatBounds {
  const min = Math.max(offer.minSeats, usage ? fewestSeats(usage) : 0, 1);
  const max = offer.maxSeats;
  return { min, max, selectable: max > 0 && min <= max };
}

/** A typed seat count the picker accepts as is; null for anything outside the range. */
export function seatEntry(text: string, bounds: Pick<SeatBounds, "min" | "max">): number | null {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const seats = Number(trimmed);
  return seats >= bounds.min && seats <= bounds.max ? seats : null;
}

export function clampSeats(seats: number, bounds: Pick<SeatBounds, "min" | "max">): number {
  if (!Number.isFinite(seats)) return bounds.min;
  return Math.min(Math.max(Math.round(seats), bounds.min), Math.max(bounds.max, bounds.min));
}

export function countLabel(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/** "3 active members" or "3 active members and 2 pending invitations". */
export function membersLabel(usage: MemberCounts, withInvitations: boolean): string {
  const members = countLabel(usage.activeMembers, "active member");
  if (!withInvitations || usage.pendingInvitations === 0) return members;
  return `${members} and ${countLabel(usage.pendingInvitations, "pending invitation")}`;
}

/** Why a seat count cannot be bought, worded for the inline note; null when it can. */
export function seatRefusal(
  seats: number,
  offer: BillingPlanOfferInfo,
  usage: MemberCounts,
): string | null {
  if (!Number.isInteger(seats) || seats < 1) return "Enter a whole number of seats.";
  const fewest = fewestSeats(usage);
  if (fewest > offer.maxSeats) {
    return `${offer.name} allows up to ${countLabel(offer.maxSeats, "seat")}. You have ${membersLabel(usage, usage.activeMembers <= offer.maxSeats)}.`;
  }
  if (seats < usage.activeMembers) {
    return `Seats cannot be fewer than your ${membersLabel(usage, false)}.`;
  }
  if (seats < fewest) {
    return `Seats cannot be fewer than your ${membersLabel(usage, true)}. Revoke invitations on the Members page to go lower.`;
  }
  if (seats < offer.minSeats || seats > offer.maxSeats) {
    return seatRangeNote(offer.name, offer.minSeats, offer.maxSeats);
  }
  return null;
}

export function seatRangeNote(planName: string, min: number, max: number): string {
  return `${planName} allows ${min} to ${max} seats.`;
}
