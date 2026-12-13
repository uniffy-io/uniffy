import { timestampDate } from "@bufbuild/protobuf/wkt";
import type {
  PlatformBillingAccount,
  PlatformSpecialTerms,
} from "@uniffy/proto/superadmin/v1/platform_billing_pb";
import { optionalPlanFromProto, planFromProto } from "@/features/billing/store/billingConverters";
import {
  FREE_PLAN_ID,
  type BillingPlanId,
  type BillingPlanOfferInfo,
} from "@/features/billing/types/billing";
import {
  entitledCaps,
  offerCapsTerms,
  TERMS_CEILINGS,
  versionCaps,
  type Caps,
} from "@/features/billing/utils/caps";
import { extrasParts, findOffer, planName } from "@/features/billing/utils/subscription";
import { dayInZone, endOfDayInstant, untilError } from "@/features/platform/utils/billingAccounts";
import {
  parseBoundedWhole,
  SEAT_BOUNDS,
  type WholeBounds,
} from "@/features/platform/utils/planTerms";
import { formatMinorUnits } from "@/shared/utils/currencyFormatting";
import { formatDateFull, formatFileSize } from "@/shared/utils/dateFormatting";

export interface SpecialTermsDraft {
  extraMembers: string;
  extraStorageGib: string;
  minSeats: string;
  maxSeats: string;
  /** `YYYY-MM-DD` on the operator's calendar, or empty for no end date. */
  untilDay: string;
}

export type SpecialTermsField =
  | "extraMembers"
  | "extraStorageGib"
  | "minSeats"
  | "maxSeats"
  | "untilDay"
  | "terms";

export type SpecialTermsErrors = Partial<Record<SpecialTermsField, string>>;

/** Unset fields stay unset on the wire; the server replaces every special term at once. */
export interface SpecialTermsValues {
  extraMembers?: number;
  extraStorageGib?: number;
  minSeats?: number;
  maxSeats?: number;
  until?: Date;
}

export interface ParsedSpecialTerms {
  values: SpecialTermsValues | null;
  errors: SpecialTermsErrors;
}

/** Editing starts from the terms in force, since saving replaces all of them. */
export function specialTermsDraft(
  special: PlatformSpecialTerms | undefined,
  zone: string,
): SpecialTermsDraft {
  const text = (value: number | undefined) => (value === undefined ? "" : String(value));
  return {
    extraMembers: text(special?.extraMembers),
    extraStorageGib: text(special?.extraStorageGib),
    minSeats: text(special?.minSeats),
    maxSeats: text(special?.maxSeats),
    untilDay: special?.until ? dayInZone(timestampDate(special.until), zone) : "",
  };
}

/**
 * Mirrors the server: extras of 0 or more, both seat bounds or neither, something set, and
 * nothing past the ceilings.
 */
export function parseSpecialTermsDraft(
  draft: SpecialTermsDraft,
  zone: string,
  now: Date,
): ParsedSpecialTerms {
  const errors: SpecialTermsErrors = {};
  const optional = (field: SpecialTermsField, text: string, bounds: WholeBounds) => {
    if (!text.trim()) return undefined;
    const parsed = parseBoundedWhole(text, bounds);
    if (parsed.error) errors[field] = parsed.error;
    return parsed.value ?? undefined;
  };
  const extraMembers = optional("extraMembers", draft.extraMembers, {
    min: 0,
    max: TERMS_CEILINGS.extraMembers,
    low: "Enter a whole number, 0 or more.",
    unit: "extra members",
  });
  const extraStorageGib = optional("extraStorageGib", draft.extraStorageGib, {
    min: 0,
    max: TERMS_CEILINGS.extraStorageGib,
    low: "Enter whole GB, 0 or more.",
    unit: "GB",
  });
  const minSeats = optional("minSeats", draft.minSeats, SEAT_BOUNDS);
  const maxSeats = optional("maxSeats", draft.maxSeats, SEAT_BOUNDS);
  if (!errors.minSeats && !errors.maxSeats) {
    if ((minSeats === undefined) !== (maxSeats === undefined)) {
      errors[minSeats === undefined ? "minSeats" : "maxSeats"] = "Set both seat bounds or neither.";
    } else if (minSeats !== undefined && maxSeats !== undefined && maxSeats < minSeats) {
      errors.maxSeats = "The maximum cannot be below the minimum.";
    }
  }
  const untilProblem = untilError(draft.untilDay, zone, now);
  if (untilProblem) errors.untilDay = untilProblem;
  const fields = [draft.extraMembers, draft.extraStorageGib, draft.minSeats, draft.maxSeats];
  if (fields.every((field) => !field.trim())) {
    errors.terms = "Set extra members, extra storage or a seat range.";
  }
  if (Object.keys(errors).length > 0) return { values: null, errors };
  return {
    values: {
      extraMembers,
      extraStorageGib,
      minSeats,
      maxSeats,
      until: draft.untilDay ? endOfDayInstant(draft.untilDay, zone) : undefined,
    },
    errors,
  };
}

export function hasExtras(special: PlatformSpecialTerms): boolean {
  return Boolean(special.extraMembers) || Boolean(special.extraStorageGib);
}

/** "20 extra members, 500 GB extra storage, 10 to 900 seats until Mar 1, 2027". */
export function specialTermsSummary(special: PlatformSpecialTerms): string {
  const parts = extrasParts(special.extraMembers, special.extraStorageGib);
  if (special.minSeats !== undefined && special.maxSeats !== undefined) {
    parts.push(`${special.minSeats} to ${special.maxSeats} seats`);
  }
  const summary = parts.join(", ") || "No extras";
  return special.until
    ? `${summary} until ${formatDateFull(timestampDate(special.until).toISOString())}`
    : summary;
}

/** "Set on Dec 12, 2026."; null when the server sent no date. */
export function specialTermsSetOn(special: PlatformSpecialTerms | undefined): string | null {
  if (!special?.setAt) return null;
  return `Set on ${formatDateFull(timestampDate(special.setAt).toISOString())}.`;
}

export interface CustomPriceInfo {
  plan: BillingPlanId;
  unitAmount: number;
  /** ISO string; null when the server sent no date. */
  createdAt: string | null;
}

/** Custom prices on plans this client knows, in the order the server sent them. */
export function customPricesOf(account: PlatformBillingAccount): CustomPriceInfo[] {
  return account.customPrices.flatMap((price) => {
    const plan = optionalPlanFromProto(price.plan);
    if (!plan) return [];
    const createdAt = price.createdAt ? timestampDate(price.createdAt).toISOString() : null;
    return [{ plan, unitAmount: Number(price.unitAmount), createdAt }];
  });
}

export function customPriceInfo(
  account: PlatformBillingAccount,
  plan: BillingPlanId,
): CustomPriceInfo | null {
  return customPricesOf(account).find((price) => price.plan === plan) ?? null;
}

export function customPriceFor(
  account: PlatformBillingAccount,
  plan: BillingPlanId,
): number | null {
  return customPriceInfo(account, plan)?.unitAmount ?? null;
}

/** Plans sold per seat, the only ones with a price to customize. */
export function pricedOffers(plans: readonly BillingPlanOfferInfo[]): BillingPlanOfferInfo[] {
  return plans.filter((offer) => offer.maxSeats > 0);
}

/** The dialog opens on the subscribed plan, else the first plan with a custom price, else the first. */
export function customPricePlan(
  account: PlatformBillingAccount,
  offers: readonly BillingPlanOfferInfo[],
): BillingPlanId | undefined {
  const sold = new Set(offers.map((offer) => offer.plan));
  const subscribed = subscriptionPlan(account);
  if (subscribed && sold.has(subscribed)) return subscribed;
  return customPricesOf(account).find((price) => sold.has(price.plan))?.plan ?? offers[0]?.plan;
}

/** "Custom €12 since Dec 12, 2026. List €15." */
export function customPriceOptionText(
  offer: BillingPlanOfferInfo,
  custom: CustomPriceInfo | null,
): string {
  const money = (amount: number) => formatMinorUnits(amount, offer.currency, { trimWhole: true });
  const list = offer.unitAmount === null ? null : money(offer.unitAmount);
  if (custom === null) return list ? `List ${list} per seat per month.` : "No list price yet.";
  const since = custom.createdAt ? ` since ${formatDateFull(custom.createdAt)}` : "";
  const text = `Custom ${money(custom.unitAmount)}${since}.`;
  return list ? `${text} List ${list}.` : text;
}

/** The plan the live subscription is on, which a comp in force hides from the effective plan. */
export function subscriptionPlan(account: PlatformBillingAccount): BillingPlanId | null {
  return optionalPlanFromProto(account.subscriptionPlan);
}

/** "Team v4"; the name alone while the version is unknown. */
export function versionedPlanName(name: string, version: number | undefined): string {
  return version === undefined ? name : `${name} v${version}`;
}

/**
 * The terms version on the subscription side belongs to the live subscription's plan, else to
 * Free; the comp version to the comp plan.
 */
function versionOf(account: PlatformBillingAccount, plan: BillingPlanId): number | undefined {
  if (plan === (subscriptionPlan(account) ?? FREE_PLAN_ID)) return account.termsVersion;
  if (plan === optionalPlanFromProto(account.compPlan)) return account.compTermsVersion;
  return undefined;
}

/** The plan the caps follow with the version it holds, such as "Team v4". */
export function effectivePlanLabel(
  account: PlatformBillingAccount,
  plans: readonly BillingPlanOfferInfo[],
): string {
  const plan = planFromProto(account.effectivePlan);
  return versionedPlanName(planName(plan, plans), versionOf(account, plan));
}

/** "Team v3", the comp plan and the version current when it was granted; null without a comp. */
export function compPlanLabel(
  account: PlatformBillingAccount,
  plans: readonly BillingPlanOfferInfo[],
): string | null {
  const plan = optionalPlanFromProto(account.compPlan);
  if (!plan) return null;
  return versionedPlanName(planName(plan, plans), account.compTermsVersion);
}

/**
 * The live subscription's plan and version when the caps follow another plan, such as a lapsed
 * Team subscription on Free or a Team subscription under a Business comp; null otherwise.
 */
export function hiddenSubscriptionLabel(
  account: PlatformBillingAccount,
  plans: readonly BillingPlanOfferInfo[],
): string | null {
  const plan = subscriptionPlan(account);
  if (!plan || plan === planFromProto(account.effectivePlan)) return null;
  return versionedPlanName(planName(plan, plans), account.termsVersion);
}

export interface CapsChange {
  membersBefore: number;
  membersAfter: number;
  storageBytesBefore: number;
  storageBytesAfter: number;
}

/**
 * The caps the organization holds and those the plan's current terms leave once applied, derived
 * the way the server derives them. Null when the row cannot tell: a comp in force may set either
 * cap, a lapsed subscription holds Free, and an unenforced quota has no figure.
 */
export function currentTermsCaps(
  account: PlatformBillingAccount,
  plans: readonly BillingPlanOfferInfo[],
): CapsChange | null {
  const plan = subscriptionPlan(account);
  const offer = plan ? findOffer(plans, plan) : undefined;
  const seats = account.effectiveSeats;
  if (
    !offer ||
    account.compPlan !== undefined ||
    optionalPlanFromProto(account.effectivePlan) !== plan ||
    seats === undefined ||
    account.maxMembers === undefined ||
    account.storageQuotaBytes === undefined
  ) {
    return null;
  }
  // Applying the current terms pins the current version, so it alone sets the caps.
  const caps = entitledCaps([offerCapsTerms(offer)], seats, account.specialTerms, freeCaps(plans));
  const storageBefore = Number(account.storageQuotaBytes);
  return {
    membersBefore: account.maxMembers,
    membersAfter: caps.members,
    storageBytesBefore: storageBefore,
    // A quota the admin lowered stays, clamped to the new cap.
    storageBytesAfter: Math.min(storageBefore, caps.storageBytes),
  };
}

/** Free's current caps, the floor under every paid and complimentary plan. */
export function freeCaps(plans: readonly BillingPlanOfferInfo[]): Caps | null {
  const free = findOffer(plans, FREE_PLAN_ID);
  return free ? versionCaps(offerCapsTerms(free), 0) : null;
}

export interface CapsChangeLine {
  label: string;
  before: string;
  after: string;
}

/** "Members: 5 to 5" style lines for the move dialog. */
export function capsChangeLines(change: CapsChange): CapsChangeLine[] {
  return [
    {
      label: "Members",
      before: String(change.membersBefore),
      after: String(change.membersAfter),
    },
    {
      label: "Storage",
      before: formatFileSize(change.storageBytesBefore),
      after: formatFileSize(change.storageBytesAfter),
    },
  ];
}

/** The price a move takes the subscription to: its custom price, else the current list price. */
export function moveTargetAmount(
  account: PlatformBillingAccount,
  plans: readonly BillingPlanOfferInfo[],
): number | null {
  const plan = subscriptionPlan(account);
  if (!plan) return null;
  return customPriceFor(account, plan) ?? findOffer(plans, plan)?.unitAmount ?? null;
}
