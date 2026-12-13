import type { BillingStatusId } from "@/features/billing/types/billing";

export const ACTIVATION_TIMEOUT_MS = 60_000;

const CHECKOUT_PARAM = "checkout";
const SESSION_PARAM = "session_id";
const ORGANIZATION_PARAM = "org";
// Same shape the server accepts; an unsubstituted template or a stray value skips the confirm call.
const CHECKOUT_SESSION_ID = /^cs_[A-Za-z0-9_]{8,250}$/;

export type CheckoutReturn =
  | {
      kind: "success";
      sessionId: string | null;
      /** The organization that started the checkout; null on a return address without it. */
      organizationId: string | null;
    }
  | { kind: "cancel" }
  | null;

/** What Stripe put on the return address, or null on an ordinary visit. */
export function readCheckoutReturn(params: URLSearchParams): CheckoutReturn {
  const outcome = params.get(CHECKOUT_PARAM);
  if (outcome === "cancel") return { kind: "cancel" };
  if (outcome !== "success") return null;
  const sessionId = params.get(SESSION_PARAM) ?? "";
  return {
    kind: "success",
    sessionId: CHECKOUT_SESSION_ID.test(sessionId) ? sessionId : null,
    organizationId: params.get(ORGANIZATION_PARAM) || null,
  };
}

export function hasCheckoutParams(params: URLSearchParams): boolean {
  return params.has(CHECKOUT_PARAM) || params.has(SESSION_PARAM) || params.has(ORGANIZATION_PARAM);
}

export function withoutCheckoutParams(params: URLSearchParams): URLSearchParams {
  const next = new URLSearchParams(params);
  next.delete(CHECKOUT_PARAM);
  next.delete(SESSION_PARAM);
  next.delete(ORGANIZATION_PARAM);
  return next;
}

/**
 * idle: an ordinary visit or a canceled checkout.
 * other_organization: the payment was made for an organization this tab is not in.
 * confirming: the owner's ConfirmCheckout call is in flight.
 * waiting: polling GetBilling until the webhook or the confirm call lands.
 * active and timed_out end the activation; the page clears the return parameters.
 */
export type ActivationPhase =
  | "idle"
  | "other_organization"
  | "confirming"
  | "waiting"
  | "active"
  | "timed_out";

export type ActivationEvent =
  /** The confirm call answered; null status when it failed and only polling can tell. */
  | { type: "confirmed"; status: BillingStatusId | null }
  | { type: "polled"; status: BillingStatusId }
  | { type: "timed_out" };

/** No trial is sold, but a trialing subscription holds the plan the same way. */
export function isActivated(status: BillingStatusId | null): boolean {
  return status === "active" || status === "trialing";
}

/**
 * Only the owner may confirm; anyone else who lands here waits for the webhook. A return for
 * another organization is neither confirmed nor awaited here, since this organization's plan
 * would never change.
 */
export function initialActivation(
  checkoutReturn: CheckoutReturn,
  canConfirm: boolean,
  currentOrganizationId: string | null,
): ActivationPhase {
  if (checkoutReturn?.kind !== "success") return "idle";
  if (checkoutReturn.organizationId && checkoutReturn.organizationId !== currentOrganizationId) {
    return "other_organization";
  }
  return canConfirm && checkoutReturn.sessionId ? "confirming" : "waiting";
}

export function activationReducer(phase: ActivationPhase, event: ActivationEvent): ActivationPhase {
  if (phase !== "confirming" && phase !== "waiting") return phase;
  switch (event.type) {
    case "confirmed":
      if (phase !== "confirming") return phase;
      return isActivated(event.status) ? "active" : "waiting";
    case "polled":
      return isActivated(event.status) ? "active" : phase;
    case "timed_out":
      return "timed_out";
  }
}

export function isActivating(phase: ActivationPhase): boolean {
  return phase === "confirming" || phase === "waiting";
}
