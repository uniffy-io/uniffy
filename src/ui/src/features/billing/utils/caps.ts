import type { BillingPlanOfferInfo } from "@/features/billing/types/billing";
import { BYTES_PER_GIB } from "@/features/billing/utils/subscription";

/**
 * The server's ceilings on operator terms. A raise stays with every organization that got it,
 * so a typo past them could never be taken back.
 */
export const TERMS_CEILINGS = {
  storageGib: 65_536,
  seats: 100_000,
  memberCap: 100_000,
  extraMembers: 100_000,
  extraStorageGib: 1_048_576,
  /** Minor units: 999,999.99 in a currency with two minor digits. */
  unitAmount: 99_999_999,
} as const;

/** The terms the caps follow: a plan sold per seat has a minimum, Free a member cap. */
export interface CapsTerms {
  /** Null on a plan not sold per seat. */
  minSeats: number | null;
  memberCap: number | null;
  /** Per seat when `storagePerSeat`, else for the whole organization. */
  storageBytes: number;
  storagePerSeat: boolean;
}

/** Special terms as the caps read them; the proto leaves unset fields undefined, the slice null. */
export interface CapsSpecial {
  extraMembers?: number | null;
  extraStorageGib?: number | null;
  minSeats?: number | null;
  maxSeats?: number | null;
}

export interface Caps {
  members: number;
  storageBytes: number;
}

export function offerCapsTerms(offer: BillingPlanOfferInfo): CapsTerms {
  return {
    minSeats: offer.maxSeats > 0 ? offer.minSeats : null,
    memberCap: offer.memberCap,
    storageBytes: offer.storageBytes,
    storagePerSeat: offer.storagePerSeat,
  };
}

function specialMinimum(special: CapsSpecial | undefined): number | null {
  const min = special?.minSeats;
  const max = special?.maxSeats;
  return min !== undefined && min !== null && max !== undefined && max !== null ? min : null;
}

/** A special seat range sets the floor for every version; otherwise each version bills its own. */
export function seatFloor(terms: CapsTerms, seats: number, special?: CapsSpecial): number | null {
  if (terms.minSeats === null) return null;
  return Math.max(seats, specialMinimum(special) ?? terms.minSeats);
}

/** One version's caps at these seats, before any extras. */
export function versionCaps(terms: CapsTerms, seats: number, special?: CapsSpecial): Caps {
  const floor = seatFloor(terms, seats, special) ?? 0;
  return {
    members: terms.memberCap ?? floor,
    storageBytes: terms.storageBytes * (terms.storagePerSeat ? floor : 1),
  };
}

export function largerCaps(a: Caps, b: Caps): Caps {
  return {
    members: Math.max(a.members, b.members),
    storageBytes: Math.max(a.storageBytes, b.storageBytes),
  };
}

/**
 * Per cap the largest under every version from the pinned one up to the current one, each at
 * its own seat floor, so a raise stays through a later cut and a lower minimum takes nothing.
 */
export function spanCaps(
  versions: readonly CapsTerms[],
  seats: number,
  special?: CapsSpecial,
): Caps {
  return versions
    .map((terms) => versionCaps(terms, seats, special))
    .reduce(largerCaps, { members: 0, storageBytes: 0 });
}

/** The caps billing writes: the span, never below Free, with the special extras on top. */
export function entitledCaps(
  versions: readonly CapsTerms[],
  seats: number,
  special?: CapsSpecial,
  free?: Caps | null,
): Caps {
  const span = spanCaps(versions, seats, special);
  const floored = free ? largerCaps(span, free) : span;
  return {
    members: floored.members + (special?.extraMembers ?? 0),
    storageBytes: floored.storageBytes + (special?.extraStorageGib ?? 0) * BYTES_PER_GIB,
  };
}

export interface CapsComparison {
  /** Some organization gets a larger cap at the same seats. */
  raised: boolean;
  /** Some organization gets a smaller cap at the same seats. */
  cut: boolean;
  /** Some cap grows more than tenfold, which is more often a typo than a decision. */
  tenfold: boolean;
}

/**
 * Caps are linear in seats between the two minimums, so comparing at them and at the seat
 * ceiling covers every seat count. Nobody held fewer seats than `before`'s minimum, so a lower
 * minimum or a higher maximum alone changes no cap.
 */
function comparisonSeats(before: CapsTerms, after: CapsTerms): number[] {
  if (before.minSeats === null) return [0];
  const lowest = before.minSeats;
  return [lowest, Math.max(after.minSeats ?? lowest, lowest), TERMS_CEILINGS.seats];
}

/**
 * An operator's seat range can hold an organization below the plan's minimum, billed at its own
 * seats. The server counts a larger cap there as a raise too, so the confirm must as well.
 */
function specialSeats(before: CapsTerms, after: CapsTerms): number[] {
  if (before.minSeats === null) return [];
  return [1, before.minSeats, after.minSeats ?? before.minSeats, TERMS_CEILINGS.seats];
}

export function compareCaps(before: CapsTerms, after: CapsTerms): CapsComparison {
  const result: CapsComparison = { raised: false, cut: false, tenfold: false };
  const compare = (old: Caps, next: Caps, countCuts: boolean) => {
    const pairs: [number, number][] = [
      [old.members, next.members],
      [old.storageBytes, next.storageBytes],
    ];
    for (const [was, now] of pairs) {
      if (now > was) result.raised = true;
      if (countCuts && now < was) result.cut = true;
      if (now > was * 10) result.tenfold = true;
    }
  };
  for (const seats of comparisonSeats(before, after)) {
    compare(versionCaps(before, seats), versionCaps(after, seats), true);
  }
  for (const seats of specialSeats(before, after)) {
    const special = { minSeats: seats, maxSeats: seats };
    compare(versionCaps(before, seats, special), versionCaps(after, seats, special), false);
  }
  return result;
}

/** A whole number with the locale's grouping, as the ceilings read in form errors. */
export function formatWhole(value: number): string {
  return new Intl.NumberFormat().format(value);
}
