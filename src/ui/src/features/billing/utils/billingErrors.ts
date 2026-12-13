import { decodeErrorReason } from "@/config/api";
import { FREE_ORG_LIMIT_REASON, MEMBER_LIMIT_REACHED_REASON } from "@/config/errorMessages";

/** Typed refusals `errorMessages.ts` words for people; any other reason keeps the server message. */
export const BILLING_ERROR_REASONS = new Set([
  "billing_disabled",
  "billing_plan_not_self_serve",
  "billing_seats_out_of_range",
  "billing_seats_below_members",
  "billing_seats_below_invitations",
  "billing_subscription_exists",
  "billing_no_subscription",
  "billing_checkout_pending",
  "billing_price_unavailable",
  "billing_provider_unavailable",
  "billing_actor_refused",
  "billing_caps_managed",
  "billing_storage_quota_locked",
  MEMBER_LIMIT_REACHED_REASON,
  "billing_payment_failed",
  FREE_ORG_LIMIT_REASON,
  "billing_terms_below_free",
]);

/**
 * The value a thunk rejects with: the typed reason when the server attached a known one, so the
 * global toast says it plainly, else the raw message the generic mappings already handle.
 */
export function billingRejection(error: unknown, fallback: string): string {
  const reason = decodeErrorReason(error);
  if (reason && BILLING_ERROR_REASONS.has(reason)) return reason;
  return error instanceof Error && error.message ? error.message : fallback;
}
