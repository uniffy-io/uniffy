import { formatInTimeZone, fromZonedTime } from "date-fns-tz";
import type {
  PlatformBillingAccount,
  PlatformSpecialTerms,
} from "@uniffy/proto/superadmin/v1/platform_billing_pb";
import { optionalPlanFromProto, planFromProto } from "@/features/billing/store/billingConverters";
import type { BillingPlanId, BillingPlanOfferInfo } from "@/features/billing/types/billing";
import { clampSeats, seatBounds } from "@/features/billing/utils/seats";

/**
 * A complimentary plan grants a plan sold per seat; a plan with a fixed member cap has no seats.
 * A special seat range replaces the plan's range for this organization, as on the server.
 */
export function compOffers(
  plans: readonly BillingPlanOfferInfo[],
  special?: PlatformSpecialTerms,
): BillingPlanOfferInfo[] {
  const range =
    special?.minSeats !== undefined && special.maxSeats !== undefined
      ? { minSeats: special.minSeats, maxSeats: special.maxSeats }
      : null;
  return plans
    .filter((offer) => offer.maxSeats > 0)
    .map((offer) => (range ? { ...offer, ...range } : offer));
}

export interface CompDraft {
  plan: BillingPlanId;
  seats: number;
}

/**
 * Starts from the complimentary plan in force, else the plan and seats the organization has,
 * else the smallest grant that still covers its active members.
 */
export function compDefaults(
  account: PlatformBillingAccount,
  offers: readonly BillingPlanOfferInfo[],
): CompDraft | null {
  const current = optionalPlanFromProto(account.compPlan) ?? planFromProto(account.effectivePlan);
  const offer = offers.find((candidate) => candidate.plan === current) ?? offers[0];
  if (!offer) return null;
  const preferred =
    offer.plan === current
      ? (account.compSeats ?? account.effectiveSeats ?? account.activeMembers)
      : account.activeMembers;
  // An operator may grant fewer seats than members, so only the plan's own range applies.
  return { plan: offer.plan, seats: clampSeats(preferred, seatBounds(offer)) };
}

/** Null when the typed seat count fits the plan, else the reason it does not. */
export function seatsError(value: string, offer: BillingPlanOfferInfo | undefined): string | null {
  if (!offer) return "Pick a plan.";
  const trimmed = value.trim();
  if (!trimmed) return "Enter a seat count.";
  const seats = Number(trimmed);
  if (!Number.isInteger(seats)) return "Seats must be a whole number.";
  const bounds = seatBounds(offer);
  if (seats < bounds.min || seats > bounds.max) {
    return `${offer.name} allows ${bounds.min} to ${bounds.max} seats.`;
  }
  return null;
}

/** The last second of a calendar day in the zone, so a grant holds through the day it names. */
export function endOfDayInstant(day: string, zone: string): Date {
  return fromZonedTime(`${day}T23:59:59`, zone);
}

export function dayInZone(instant: Date, zone: string): string {
  return formatInTimeZone(instant, zone, "yyyy-MM-dd");
}

/** A complimentary plan may not end before today on the operator's calendar. */
export function untilError(day: string, zone: string, now: Date): string | null {
  if (!day) return null;
  return day < dayInZone(now, zone) ? "Pick today or a later day." : null;
}

export function replaceAccount(
  rows: readonly PlatformBillingAccount[],
  updated: PlatformBillingAccount,
): PlatformBillingAccount[] {
  return rows.map((row) => (row.organizationId === updated.organizationId ? updated : row));
}

export interface FollowUpReload {
  /** Reloads now and once more after the delay; a newer trigger replaces the pending one. */
  trigger: () => void;
  cancel: () => void;
}

/**
 * For a change the server finishes in the background, such as caps a publish sweeps to every
 * organization: one reload now and one after `delayMs`, never a polling loop.
 */
export function followUpReload(reload: () => void, delayMs: number): FollowUpReload {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const cancel = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  return {
    trigger: () => {
      cancel();
      reload();
      timer = setTimeout(() => {
        timer = null;
        reload();
      }, delayMs);
    },
    cancel,
  };
}

/** What changed on the platform billing page, which decides what reloads. */
export type BillingPageChange =
  /** A comp, special terms, custom price or single move saved for one organization. */
  | "organization"
  /** A new version that raises no cap: the offers and the price behind flags still change. */
  | "published"
  /** A new version that raises a cap, which a background sweep takes to every organization. */
  | "published_raise"
  /** Moves queued as background jobs. */
  | "moved_all";

export interface PageRefresh {
  /** The Plans section counts and the Move all button. */
  plans: boolean;
  /** The loaded organization rows and the plans they are offered, refreshed in place. */
  accounts: boolean;
  /** Repeat both once the background jobs had time to run. */
  afterJobs: boolean;
}

const PAGE_REFRESH: Record<BillingPageChange, PageRefresh> = {
  organization: { plans: true, accounts: false, afterJobs: false },
  published: { plans: false, accounts: true, afterJobs: false },
  published_raise: { plans: true, accounts: true, afterJobs: true },
  moved_all: { plans: true, accounts: true, afterJobs: true },
};

export function refreshAfter(change: BillingPageChange): PageRefresh {
  return PAGE_REFRESH[change];
}

/** The largest page the server returns. */
export const MAX_ACCOUNTS_PAGE_SIZE = 200;

export interface AccountsPage {
  accounts: PlatformBillingAccount[];
  nextCursor?: string;
}

/**
 * Fresh values for at least the `loaded` rows already listed, page by page, so a background
 * refresh reaches every page the operator loaded. Answers the last page too, for its plans.
 */
export async function fetchLoadedAccounts<Page extends AccountsPage>(
  fetchPage: (pageSize: number, cursor: string | undefined) => Promise<Page>,
  loaded: number,
  pageSize: number,
): Promise<{ accounts: PlatformBillingAccount[]; last: Page }> {
  const accounts: PlatformBillingAccount[] = [];
  let cursor: string | undefined;
  let last: Page;
  do {
    const size = Math.min(Math.max(loaded - accounts.length, pageSize), MAX_ACCOUNTS_PAGE_SIZE);
    last = await fetchPage(size, cursor);
    accounts.push(...last.accounts);
    cursor = last.nextCursor;
  } while (cursor && accounts.length < loaded);
  return { accounts, last };
}

/** Fresh values for the rows already listed, keeping their order and every page loaded so far. */
export function refreshAccounts(
  rows: readonly PlatformBillingAccount[],
  fresh: readonly PlatformBillingAccount[],
): PlatformBillingAccount[] {
  const byId = new Map(fresh.map((row) => [row.organizationId, row]));
  return rows.map((row) => byId.get(row.organizationId) ?? row);
}

/** Appends a keyset page, skipping rows already listed if the order shifted between requests. */
export function appendAccounts(
  rows: readonly PlatformBillingAccount[],
  page: readonly PlatformBillingAccount[],
): PlatformBillingAccount[] {
  const seen = new Set(rows.map((row) => row.organizationId));
  return [...rows, ...page.filter((row) => !seen.has(row.organizationId))];
}
