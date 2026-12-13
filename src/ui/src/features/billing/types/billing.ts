export type BillingPlanId = "free" | "team" | "business";

/** The plan every organization starts on, and the server's plan label for it. */
export const FREE_PLAN_ID = "free" satisfies BillingPlanId;

/** Stripe subscription status; `none` means the organization never subscribed or the row is new. */
export type BillingStatusId =
  | "none"
  | "active"
  | "trialing"
  | "past_due"
  | "unpaid"
  | "canceled"
  | "incomplete"
  | "incomplete_expired"
  | "paused";

export type BillingInvoiceStatusId =
  | "draft"
  | "open"
  | "paid"
  | "uncollectible"
  | "void"
  | "unknown";

/** Dates are ISO strings and amounts plain numbers so the slice stays serializable. */
export interface BillingAccountInfo {
  /** The plan the caps follow: the higher of an active comp and a live subscription, else Free. */
  effectivePlan: BillingPlanId;
  effectiveSeats: number | null;
  /** Plan of the Stripe subscription; `free` without one. */
  plan: BillingPlanId;
  status: BillingStatusId;
  seats: number | null;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  /** Set only while a complimentary plan from the platform operator is in force. */
  compPlan: BillingPlanId | null;
  /** Null while a complimentary plan is in force means it has no end date. */
  compUntil: string | null;
  hasCustomer: boolean;
  /** Per seat per month in minor units that the live subscription pays; null without one. */
  unitAmount: number | null;
  /** Members and storage an operator added on top of the plan, already in the usage caps. */
  extraMembers: number | null;
  extraStorageGib: number | null;
  /** End of the operator's special terms; null while none are in force or they have no end. */
  specialUntil: string | null;
  /**
   * An increase that waits until its invoice is paid; plan, seats and caps above stay until then.
   * All four are null while no change waits.
   */
  pendingPlan: BillingPlanId | null;
  pendingSeats: number | null;
  /** Stripe drops the change at this time and voids its invoice. */
  pendingExpiresAt: string | null;
  /** The open invoice whose payment applies the change, as the invoice list carries it. */
  pendingInvoiceId: string | null;
}

/** Why a change waits for payment; `unknown` when Stripe did not say. */
export type PaymentIssueId = "authentication_required" | "declined" | "unknown";

/** An increase whose charge did not go through, with the hosted page that finishes it. */
export interface PaymentHoldInfo {
  issue: PaymentIssueId;
  /** Stripe hosted invoice page; null when the server could not read it. */
  url: string | null;
}

export interface SubscriptionUpdateResult {
  account: BillingAccountInfo;
  /** Null when the change applied at once. */
  payment: PaymentHoldInfo | null;
}

export interface BillingPlanOfferInfo {
  plan: BillingPlanId;
  name: string;
  selfServe: boolean;
  /** This organization's seat range on the plan; zero for a plan that is not sold per seat. */
  minSeats: number;
  maxSeats: number;
  memberCap: number | null;
  storageBytes: number;
  storagePerSeat: boolean;
  /** Price per seat per month in minor units: this organization's own price, else the list price. */
  unitAmount: number | null;
  currency: string;
  /** Self serve with a known price, so checkout can sell it now. */
  available: boolean;
  /** `unitAmount` is a price an operator set for this organization only. */
  customPrice: boolean;
}

export interface BillingUsageInfo {
  activeMembers: number;
  pendingInvitations: number;
  maxMembers: number | null;
  storageUsedBytes: number;
  storageQuotaBytes: number | null;
}

export interface BillingOverview {
  account: BillingAccountInfo;
  plans: BillingPlanOfferInfo[];
  usage: BillingUsageInfo;
  /** The caller is the org OWNER; admins read the page without changing anything. */
  canManage: boolean;
}

export interface BillingInvoiceInfo {
  id: string;
  number: string;
  status: BillingInvoiceStatusId;
  amountDue: number;
  currency: string;
  createdAt: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  hostedInvoiceUrl: string | null;
  invoicePdfUrl: string | null;
}

export interface SubscriptionPreviewInfo {
  plan: BillingPlanId;
  seats: number;
  /**
   * The monthly amount rises: Stripe charges `chargedNow` at once and refuses the change if that
   * payment fails. Otherwise `nextInvoiceCredit` comes off the next invoice.
   */
  increase: boolean;
  /** Charged at once for an increase, with tax, in minor units. */
  chargedNow: number;
  /** This change's prorated credit on the next invoice for a decrease, with tax, in minor units. */
  nextInvoiceCredit: number;
  /** Amount of the next regular invoice, in minor units. */
  nextAmount: number;
  currency: string;
  nextAt: string | null;
}

export interface SubscriptionChange {
  plan: BillingPlanId;
  seats: number;
}

/** The app page Stripe Checkout sends the owner back to. */
export type CheckoutReturnId = "billing" | "onboarding";

export interface CheckoutRequest extends SubscriptionChange {
  /** The billing page when unset. */
  returnTo?: CheckoutReturnId;
}
