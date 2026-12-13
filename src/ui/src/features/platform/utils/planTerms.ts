import type { MessageInitShape } from "@bufbuild/protobuf";
import { timestampDate } from "@bufbuild/protobuf/wkt";
import type {
  ListPlanTermsResponse,
  PlanTerms as ProtoTerms,
  PlanTermsSchema,
  PlanTermsSummary as ProtoSummary,
  PlanTermsVersion as ProtoVersion,
} from "@uniffy/proto/superadmin/v1/platform_billing_pb";
import { optionalPlanFromProto } from "@/features/billing/store/billingConverters";
import { FREE_PLAN_ID, type BillingPlanId } from "@/features/billing/types/billing";
import {
  compareCaps,
  formatWhole,
  TERMS_CEILINGS,
  versionCaps,
  type CapsComparison,
  type CapsTerms,
} from "@/features/billing/utils/caps";
import { countLabel } from "@/features/billing/utils/seats";
import { BYTES_PER_GIB } from "@/features/billing/utils/subscription";
import {
  formatMinorUnits,
  minorUnitsInput,
  parseMinorUnits,
} from "@/shared/utils/currencyFormatting";
import { formatDateFull, formatFileSize } from "@/shared/utils/dateFormatting";

/** One version of a plan's editable terms; a paid plan sets the price and seats, Free the member cap. */
export interface PlanTermsValues {
  /** Per seat per month in minor units. */
  unitAmount: number | null;
  minSeats: number | null;
  maxSeats: number | null;
  memberCap: number | null;
  storageGib: number;
  storagePerSeat: boolean;
}

export interface PlanTermsVersionInfo {
  version: number;
  terms: PlanTermsValues;
  /** Null on Free, and on a paid version until its Stripe price exists. */
  stripePriceId: string | null;
  note: string;
  createdBy: string | null;
  /** Null for the shipped default before it was stored. */
  createdAt: string | null;
}

export interface PlanTermsInfo {
  plan: BillingPlanId;
  name: string;
  selfServe: boolean;
  soldPerSeat: boolean;
  current: PlanTermsVersionInfo;
  /** Newest first, current included. */
  history: PlanTermsVersionInfo[];
  /** Organizations that hold an older version through a subscription, a comp or Free. */
  pinnedOlderCount: number;
  /** Live subscriptions on the plan that pay another price than their organization's price. */
  priceBehindCount: number;
}

export interface PlanTermsList {
  plans: PlanTermsInfo[];
  currency: string;
}

function termsFromProto(terms: ProtoTerms | undefined): PlanTermsValues {
  return {
    unitAmount: terms?.unitAmount === undefined ? null : Number(terms.unitAmount),
    minSeats: terms?.minSeats ?? null,
    maxSeats: terms?.maxSeats ?? null,
    memberCap: terms?.memberCap ?? null,
    storageGib: terms?.storageGib ?? 0,
    storagePerSeat: terms?.storagePerSeat ?? false,
  };
}

export function termsToProto(terms: PlanTermsValues): MessageInitShape<typeof PlanTermsSchema> {
  return {
    unitAmount: terms.unitAmount === null ? undefined : BigInt(terms.unitAmount),
    minSeats: terms.minSeats ?? undefined,
    maxSeats: terms.maxSeats ?? undefined,
    memberCap: terms.memberCap ?? undefined,
    storageGib: terms.storageGib,
    storagePerSeat: terms.storagePerSeat,
  };
}

function versionFromProto(version: ProtoVersion): PlanTermsVersionInfo {
  return {
    version: version.version,
    terms: termsFromProto(version.terms),
    stripePriceId: version.stripePriceId || null,
    note: version.note,
    createdBy: version.createdBy || null,
    createdAt: version.createdAt ? timestampDate(version.createdAt).toISOString() : null,
  };
}

/** Null for a plan this client does not know, so a newer server catalog never renders a blank card. */
export function planTermsFromProto(summary: ProtoSummary): PlanTermsInfo | null {
  const plan = optionalPlanFromProto(summary.plan);
  if (!plan || !summary.current) return null;
  return {
    plan,
    name: summary.name,
    selfServe: summary.selfServe,
    soldPerSeat: summary.soldPerSeat,
    current: versionFromProto(summary.current),
    history: summary.history.map(versionFromProto),
    pinnedOlderCount: summary.pinnedOlderCount,
    priceBehindCount: summary.priceBehindCount,
  };
}

export function planTermsListFromProto(response: ListPlanTermsResponse): PlanTermsList {
  return {
    plans: response.plans
      .map(planTermsFromProto)
      .filter((plan): plan is PlanTermsInfo => plan !== null),
    currency: response.currency,
  };
}

export function replacePlanTerms(
  plans: readonly PlanTermsInfo[],
  updated: PlanTermsInfo,
): PlanTermsInfo[] {
  return plans.map((plan) => (plan.plan === updated.plan ? updated : plan));
}

export interface TermsLine {
  label: string;
  value: string;
}

/** The terms as label and value pairs, shared by the plan cards, the history and the change list. */
export function describeTerms(terms: PlanTermsValues, currency: string): TermsLine[] {
  const lines: TermsLine[] = [];
  if (terms.unitAmount !== null) {
    lines.push({
      label: "Price",
      value: `${formatMinorUnits(terms.unitAmount, currency, { trimWhole: true })} per seat per month`,
    });
  }
  if (terms.minSeats !== null && terms.maxSeats !== null) {
    lines.push({ label: "Seats", value: `${terms.minSeats} to ${terms.maxSeats}` });
  }
  if (terms.memberCap !== null) {
    lines.push({ label: "Members", value: `Up to ${terms.memberCap}` });
  }
  const storage = formatFileSize(terms.storageGib * BYTES_PER_GIB);
  lines.push({
    label: "Storage",
    value: terms.storagePerSeat ? `${storage} per seat, pooled` : `${storage} for the organization`,
  });
  return lines;
}

/** "Since Dec 12, 2026, published by Ana." Seeded versions carry no author. */
export function versionOrigin(version: PlanTermsVersionInfo): string {
  if (!version.createdAt) return "Shipped default.";
  const since = `Since ${formatDateFull(version.createdAt)}`;
  return version.createdBy ? `${since}, published by ${version.createdBy}.` : `${since}.`;
}

export interface TermsChange {
  label: string;
  before: string;
  after: string;
}

export function termsChanges(
  before: PlanTermsValues,
  after: PlanTermsValues,
  currency: string,
): TermsChange[] {
  const previous = new Map(describeTerms(before, currency).map((line) => [line.label, line.value]));
  return describeTerms(after, currency)
    .filter((line) => previous.get(line.label) !== line.value)
    .map((line) => ({
      label: line.label,
      before: previous.get(line.label) ?? "",
      after: line.value,
    }));
}

export function capsTermsOf(terms: PlanTermsValues): CapsTerms {
  return {
    minSeats: terms.memberCap === null ? (terms.minSeats ?? 0) : null,
    memberCap: terms.memberCap,
    storageBytes: terms.storageGib * BYTES_PER_GIB,
    storagePerSeat: terms.storagePerSeat,
  };
}

/**
 * How new terms change the caps at the same seats. A raise reaches every organization on the
 * plan; a cut reaches only new purchases, since each organization keeps the largest caps of every
 * version from its own one up to the current one. The price and the seat range move no cap.
 */
export function termsComparison(before: PlanTermsValues, after: PlanTermsValues): CapsComparison {
  return compareCaps(capsTermsOf(before), capsTermsOf(after));
}

export function termsCut(before: PlanTermsValues, after: PlanTermsValues): boolean {
  return termsComparison(before, after).cut;
}

export function termsRaise(before: PlanTermsValues, after: PlanTermsValues): boolean {
  return termsComparison(before, after).raised;
}

/** Organizations on the plan keep the seats they could buy; only new purchases get the new range. */
export function seatRangeNarrowed(before: PlanTermsValues, after: PlanTermsValues): boolean {
  if (before.minSeats === null || before.maxSeats === null) return false;
  if (after.minSeats === null || after.maxSeats === null) return false;
  return after.minSeats > before.minSeats || after.maxSeats < before.maxSeats;
}

/** The limit terms that changed, before and after, for the confirm before a raise is published. */
export function limitChanges(
  before: PlanTermsValues,
  after: PlanTermsValues,
  currency: string,
): TermsChange[] {
  return termsChanges(before, after, currency).filter((change) => change.label !== "Price");
}

/**
 * Whether an older version gives more than the current one at some seats, so applying the
 * current limits with a price move lowers what the organizations holding it have.
 */
export function olderVersionGivesMore(plan: PlanTermsInfo): boolean {
  const current = capsTermsOf(plan.current.terms);
  return plan.history.some(
    (entry) =>
      entry.version < plan.current.version && compareCaps(current, capsTermsOf(entry.terms)).raised,
  );
}

/**
 * What a Move all confirm reports. A subscription whose move is still queued from an earlier
 * confirm is not queued again, so a repeat answers zero while those moves still run.
 */
export function moveAllOutcome(
  queued: number,
  planName: string,
  applyCurrentTerms: boolean,
): string {
  if (queued === 0) {
    return `No new moves on ${planName}. Moves queued earlier still run`;
  }
  const moves = `${countLabel(queued, "subscription")} on ${planName} will move at the next renewal`;
  return applyCurrentTerms ? `${moves}. The current limits apply as each move runs` : moves;
}

export interface TermsCaps {
  /** Null for a plan not sold per seat. */
  seats: number | null;
  members: number;
  storageBytes: number;
}

/** The caps a purchase at the plan's fewest seats gets, derived the way the server derives them. */
export function capsAtMinimum(terms: PlanTermsValues): TermsCaps {
  const capsTerms = capsTermsOf(terms);
  const seats = capsTerms.minSeats;
  return { seats, ...versionCaps(capsTerms, seats ?? 0) };
}

/** What a purchase at the minimum gets, so an operator sees the effect before publishing. */
export function minimumCapsLine(planName: string, terms: PlanTermsValues): string {
  const caps = capsAtMinimum(terms);
  const limits = `${countLabel(caps.members, "member")} and ${formatFileSize(caps.storageBytes)} of storage`;
  return caps.seats === null
    ? `Every ${planName} organization gets up to ${limits}.`
    : `At the minimum of ${countLabel(caps.seats, "seat")} an organization gets ${limits}.`;
}

/**
 * The paid plan that at its fewest seats would give less than Free once `terms` are the plan's
 * current terms; the server refuses such a publish so leaving Free never shrinks anyone.
 */
export function planBelowFree(
  plans: readonly PlanTermsInfo[],
  plan: BillingPlanId,
  terms: PlanTermsValues,
): PlanTermsInfo | null {
  const termsOf = (candidate: PlanTermsInfo) =>
    candidate.plan === plan ? terms : candidate.current.terms;
  const free = plans.find((candidate) => candidate.plan === FREE_PLAN_ID);
  if (!free) return null;
  const floor = capsAtMinimum(termsOf(free));
  return (
    plans.find((candidate) => {
      const candidateTerms = termsOf(candidate);
      if (candidateTerms.memberCap !== null) return false;
      const caps = capsAtMinimum(candidateTerms);
      return caps.members < floor.members || caps.storageBytes < floor.storageBytes;
    }) ?? null
  );
}

export interface ParsedField {
  value: number | null;
  error: string | null;
}

export interface WholeBounds {
  min: number;
  max: number;
  /** Said for empty, fractional or too small input. */
  low: string;
  /** "GB" or "seats", as in "Enter at most 100,000 seats." */
  unit: string;
}

/** A whole number from a form field within the bounds the server accepts. */
export function parseBoundedWhole(text: string, bounds: WholeBounds): ParsedField {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed) || Number(trimmed) < bounds.min) {
    return { value: null, error: bounds.low };
  }
  const value = Number(trimmed);
  if (value > bounds.max) {
    return { value: null, error: `Enter at most ${formatWhole(bounds.max)} ${bounds.unit}.` };
  }
  return { value, error: null };
}

/** A price per seat above zero and within the server's ceiling, in minor units. */
export function parsePrice(text: string, currency: string): ParsedField {
  const value = parseMinorUnits(text, currency);
  if (value === null || value <= 0) return { value: null, error: "Enter a price above zero." };
  if (value > TERMS_CEILINGS.unitAmount) {
    return {
      value: null,
      error: `Enter at most ${formatMinorUnits(TERMS_CEILINGS.unitAmount, currency)}.`,
    };
  }
  return { value, error: null };
}

export const SEAT_BOUNDS: WholeBounds = {
  min: 1,
  max: TERMS_CEILINGS.seats,
  low: "Enter at least 1 seat.",
  unit: "seats",
};

export interface TermsDraft {
  price: string;
  minSeats: string;
  maxSeats: string;
  memberCap: string;
  storageGib: string;
  storagePerSeat: boolean;
}

export type TermsField = "price" | "minSeats" | "maxSeats" | "memberCap" | "storageGib";

export type TermsErrors = Partial<Record<TermsField, string>>;

export function termsDraft(terms: PlanTermsValues, currency: string): TermsDraft {
  const text = (value: number | null) => (value === null ? "" : String(value));
  return {
    price: terms.unitAmount === null ? "" : minorUnitsInput(terms.unitAmount, currency),
    minSeats: text(terms.minSeats),
    maxSeats: text(terms.maxSeats),
    memberCap: text(terms.memberCap),
    storageGib: String(terms.storageGib),
    storagePerSeat: terms.storagePerSeat,
  };
}

export interface ParsedTerms {
  terms: PlanTermsValues | null;
  errors: TermsErrors;
}

/**
 * Mirrors the server's bounds and ceilings: a paid plan needs a price above zero and a seat range
 * from 1 up, minimum first.
 */
export function parseTermsDraft(
  draft: TermsDraft,
  soldPerSeat: boolean,
  currency: string,
): ParsedTerms {
  const errors: TermsErrors = {};
  const storage = parseBoundedWhole(draft.storageGib, {
    min: 0,
    max: TERMS_CEILINGS.storageGib,
    low: "Enter whole GB, 0 or more.",
    unit: "GB",
  });
  const storageGib = storage.value;
  if (storage.error) errors.storageGib = storage.error;

  if (!soldPerSeat) {
    const members = parseBoundedWhole(draft.memberCap, {
      min: 1,
      max: TERMS_CEILINGS.memberCap,
      low: "Enter at least 1 member.",
      unit: "members",
    });
    const memberCap = members.value;
    if (members.error) errors.memberCap = members.error;
    if (storageGib === null || memberCap === null) return { terms: null, errors };
    return {
      terms: {
        unitAmount: null,
        minSeats: null,
        maxSeats: null,
        memberCap,
        storageGib,
        storagePerSeat: false,
      },
      errors,
    };
  }

  const price = parsePrice(draft.price, currency);
  const unitAmount = price.value;
  if (price.error) errors.price = price.error;
  const min = parseBoundedWhole(draft.minSeats, SEAT_BOUNDS);
  const max = parseBoundedWhole(draft.maxSeats, SEAT_BOUNDS);
  const minSeats = min.value;
  const maxSeats = max.value;
  if (min.error) errors.minSeats = min.error;
  if (max.error) {
    errors.maxSeats = max.error;
  } else if (minSeats !== null && maxSeats !== null && maxSeats < minSeats) {
    errors.maxSeats = "The maximum cannot be below the minimum.";
  }
  if (
    storageGib === null ||
    unitAmount === null ||
    minSeats === null ||
    maxSeats === null ||
    Object.keys(errors).length > 0
  ) {
    return { terms: null, errors };
  }
  return {
    terms: {
      unitAmount,
      minSeats,
      maxSeats,
      memberCap: null,
      storageGib,
      storagePerSeat: draft.storagePerSeat,
    },
    errors,
  };
}

export function sameTerms(a: PlanTermsValues, b: PlanTermsValues): boolean {
  return (
    a.unitAmount === b.unitAmount &&
    a.minSeats === b.minSeats &&
    a.maxSeats === b.maxSeats &&
    a.memberCap === b.memberCap &&
    a.storageGib === b.storageGib &&
    a.storagePerSeat === b.storagePerSeat
  );
}
